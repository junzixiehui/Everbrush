import { randomUUID } from 'node:crypto';
import { recommendEmployees } from '../../common/employee-matching/index';
import { findSource } from '../../common/connector/index';
import { dailyWindows } from '../../../brush-domain/goal/achievement';
import { publicTopic } from '../../../brush-infrastructure/outadaptor/context/public-research';
import type { DatabaseSync } from 'node:sqlite';
import { GoalError } from './legacy';
import { resolveChatModel } from '../../../brush-infrastructure/outadaptor/runtime/runtime-settings';
import { structuredCodex } from '../../../brush-infrastructure/outadaptor/runtime/structured-codex.js';
import { transaction } from '../../../brush-infrastructure/persistence/sqlite/transaction';
import { loadBuiltinSkill } from '../../../brush-infrastructure/skills/load';
import { projectDelegationWorkflow } from '../../execution/runtime/project-delegation.js';
import { snapshot } from './outline';
import { readGoal } from './legacy';
import { confirmPlan } from './lifecycle';
import { canonicalize } from 'json-canonicalize';
import { hashText } from '../../../brush-infrastructure/observability/events.js';
import type { AchievementMode, Window } from '../../../brush-domain/goal/achievement';
import type { GoalPlan } from '../../../brush-domain/goal/plan';
import { localProfile } from '../../../../shared/navigation.js';

const text={type:'string',minLength:1};
const ref={type:['string','null']};
const object=(properties:Record<string,unknown>)=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const methods=['直接分析','技能','工作流','人工确认','缺少能力','文档只读检索','公开资料检索'];
const schema=object({items:{type:'array',minItems:1,maxItems:24,items:object({
  number:{type:'integer'},name:text,description:text,dependencies:{type:'array',items:{type:'integer'}},
  method:{type:'string',enum:methods},skillId:ref,workflowId:ref,reason:text,output:text,acceptance:text,
  instruction:text,questions:{type:'array',items:object({question:text,options:{type:'array',minItems:2,maxItems:4,items:text},reason:text})},
  documents:{type:'array',items:text}
})}});
type Item={number:number;name:string;description:string;dependencies:number[];method:string;
  instruction:string;questions:{question:string;options:string[];reason:string}[];
  skillId:string|null;workflowId:string|null;reason:string;output:string;acceptance:string;documents:string[]};
const pending=new Set<string>();

function materials(db:DatabaseSync,request:Record<string,unknown>) {
  const {id,outline,input,employeeId,projectId,root}=snapshot(db,request);
  if (!outline?.confirmed || outline.id!==request.outlineId || outline.employeeId!==employeeId ||
      outline.projectId!==projectId || request.stage!==1 || !outline.result.stages?.length)
    throw new GoalError('请核对已确认规划及第一阶段。');
  const first=outline.result.stages[0];
  const worker=input.team.find(member=>member.id===(first.employeeId ?? employeeId));
  if (!worker) throw new GoalError('首阶段执行员工已不可用，请核对人员安排。');
  const skills=db.prepare(`SELECT id,name,version,description FROM cfg_skill WHERE enabled=1
    AND id IN (SELECT value FROM json_each(?)) ORDER BY id`).all(JSON.stringify(worker.skills.map(skill=>skill.id)));
  const workflows=db.prepare(`SELECT json_extract(v.snapshot_json,'$.id') id,
    json_extract(v.snapshot_json,'$.name') name,w.objective,w.description
    FROM sys_object_version v JOIN cfg_workflow w ON w.id=v.object_id
    WHERE v.object_type='workflow' AND w.enabled=1 AND json_extract(v.snapshot_json,'$.id')
    IN (SELECT value FROM json_each(?)) ORDER BY 1`).all(JSON.stringify(input.employee.workflows));
  const source=findSource('document');
  const scope=input.definition.subjectType==='project'?projectId:undefined;
  const readers=source && !readGoal(db,id)?.assessment?.originalOnly
    ? recommendEmployees(db,{projectId:scope,requiredSkills:[source.skill]},first.description)
      .map(r=>({id:r.employee.id,skill:r.skills[0].id,version:r.skills[0].version})).sort((a,b)=>String(a.id).localeCompare(String(b.id))) : [];
  const publicLookup=!!findSource('research') && !readGoal(db,id)?.assessment?.originalOnly &&
    recommendEmployees(db,{projectId:scope,requiredSkills:['research']},first.description).length>0;
  const data={...(publicLookup?{publicLookup}:{}),contextLookup:readers.length?{scope:source?.scope,readers}:null,definition:input.definition,projectId,team:input.team,employee:{...worker,skills,
      workflows:workflows.filter(w=>worker.id===employeeId && w.id===projectDelegationWorkflow)},
    answers:input.answers,unanswered:input.preview?input.assessment.questions.map((q:{question:string})=>q.question):[],
    context:input.context,progress:input.progress,plan:outline.result.stages,stage:1,current:outline.result.stages[0]};
  const latest=db.prepare(`SELECT id FROM biz_goal_context WHERE goal_id=?
    AND json_extract(extensions_json,'$.type')='goal.stageDraft'
    AND json_extract(extensions_json,'$.outlineId')=? ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(id,outline.id);
  return {id,projectId,root,employeeId,data,previousDraft:latest?.id};
}

function materialsHash({id,projectId,root,employeeId,data}:ReturnType<typeof materials>) {
  return hashText(canonicalize({id,projectId,root,employeeId,data}));
}

export async function planStage(db:DatabaseSync,request:Record<string,unknown>) {
  const state=materials(db,request);
  const {id,projectId,root,employeeId,data}=state;
  const existing=db.prepare(`SELECT extensions_json FROM biz_goal_context WHERE goal_id=?
    AND json_extract(extensions_json,'$.type')='goal.stageDraft'
    AND json_extract(extensions_json,'$.outlineId')=? AND json_extract(extensions_json,'$.stage')=1
    ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(id,String(request.outlineId));
  const prior=existing && JSON.parse(String(existing.extensions_json));
  if(prior && request.replaceThreadId!==prior.threadId) return {id,draft:prior};
  if(pending.has(id)) throw new GoalError('正在拆解第一阶段，请稍候。');
  const {content,skill}=loadBuiltinSkill('stage-planning');
  const developerInstructions=content+'\n当前阶段指定的 skillId 要用于对应工作。decision 指产出之后由本人选择或验收，不能提前提问或代为决定。需要本人决定时将本阶段汇总成唯一末项工作交付。';
  const model=await resolveChatModel(db,request.model),key=randomUUID(),conversationId='stage-planning:'+employeeId+':'+key;
  pending.add(id);
  try {
    const receipt=await structuredCodex({database:db,category:'stage_planning',conversationId,projectId,root,model,
      developerInstructions,input:data,outputSchema:schema,timeoutMs:240000});
    const items=(receipt.output as {items:Item[]}).items;
    if (!Array.isArray(items) || !items.length || items.length>24) throw new GoalError('工作项数量无效。');
    const names=new Set<string>();
    for(const [index,w] of items.entries()) {
      if (w.number!==index+1 || !methods.includes(w.method) || names.has(w.name) ||
          !Array.isArray(w.dependencies) || w.dependencies.some(n=>!Number.isInteger(n)||n<1||n>=w.number) ||
          new Set(w.dependencies).size!==w.dependencies.length || !Array.isArray(w.documents) ||
          !Array.isArray(w.questions) || (w.method==='人工确认')!==(w.questions.length>0) ||
          w.questions.some(q=>!q.question.trim() || !q.reason.trim() || !q.options.every(s=>s.trim()) ||
            q.options.length<2 || q.options.length>4 || new Set(q.options).size!==q.options.length) ||
          ![w.name,w.description,w.reason,w.output,w.acceptance,w.instruction,...w.documents].every(s=>typeof s==='string'&&s.trim()) ||
          (w.method==='文档只读检索' && !data.contextLookup) ||
          (w.method==='公开资料检索' && !data.publicLookup) ||
          (w.method==='技能'?!data.employee.skills.some(s=>s.id===w.skillId):w.skillId!==null) ||
          (w.method==='工作流'?!data.employee.workflows.some(s=>s.id===w.workflowId):w.workflowId!==null))
        throw new GoalError('工作项依赖、交付条件或所选能力无效，请重新规划。');
      names.add(w.name);
    }
    const draft={type:'goal.stageDraft',schemaVersion:2,outlineId:request.outlineId,stage:1,title:data.current.name,
      employeeId,skill,model,threadId:receipt.threadId,turnId:receipt.turnId,items,materialsHash:materialsHash(state)};
    transaction(db,()=>{
      if(JSON.stringify(materials(db,request))!==JSON.stringify(state)) throw new GoalError('规划期间材料已变化。');
      db.prepare(`INSERT INTO biz_goal_context(id,goal_id,goal_version,kind,content,source,created_at,extensions_json)
        VALUES(?,?,?,'discussion',?,?,?,?)`).run(key,id,data.definition.version,
          '第一阶段工作项草案（未派发）\n'+items.map(w=>w.number+'. '+w.name).join('\n'),
          'codex://threads/'+receipt.threadId,Date.now(),JSON.stringify(draft));
    });
    return {id,draft,trace:{conversationId,root,developerInstructions,input:data,outputSchema:schema,rawOutput:receipt.rawOutput,tools:receipt.commandReceipts.length}};
  } catch(error) {
    throw new GoalError(error instanceof Error?error.message:'阶段规划失败。');
  } finally {pending.delete(id);}
}

const achievementModes:Record<string,AchievementMode>={
  一次性交付型:'delivery',周期履约型:'recurring',指标达成型:'metric',
  持续维护型:'maintenance',持续优化型:'improvement',探索研究型:'research'
};

type PlannedStage={name:string;description:string;completion:string;employeeId?:string|null;skillId?:string|null;
  output?:'document'|'process';reviewSkillId?:string|null;references?:string[];decision?:'choose'|'approve'|null};
function deliveryOptions(stage:PlannedStage) {
  return {...(stage.output?{output:stage.output}:{}),...(stage.reviewSkillId?{reviewSkillId:stage.reviewSkillId}:{}),
    ...(stage.decision?{decision:stage.decision}:{})};
}
export function executionPlan(stages:PlannedStage[],items:Item[],answers:unknown):GoalPlan {
  if (!Array.isArray(answers) || answers.length!==items.reduce((sum,item)=>sum+item.questions.length,0) ||
      answers.some(answer=>typeof answer!=='string'||!answer.trim()||answer.length>1000))
    throw new GoalError('请逐项确认工作中的问题，每项最多 1000 字。');
  const first=stages[0];
  if (!items.some(item=>item.method!=='缺少能力' && !item.dependencies.length))
    throw new GoalError('请先补齐能力并重新拆解工作。');
  const ends=items.filter(i=>!items.some(other=>other.dependencies.includes(i.number)));
  if ((first.decision || first.output==='document') && ends.length!==1) throw new GoalError('需要本人决定或交付文档的阶段须汇总成一项交付，请重新拆解。');
  if (first.skillId && !items.some(item=>item.skillId===first.skillId)) throw new GoalError('工作草案遗漏指定技能，请重新拆解。');
  let index=0;
  const intents:GoalPlan['intents']=items.map(item=>{
    const decisions=item.questions.map(q=>q.question+'：'+answers[index++].trim());
    const objective=[item.name,item.description,item.instruction,item.method,
      ...decisions,'交付：'+item.output].filter(Boolean).join('\n');
    return {...(first.employeeId?{employeeId:first.employeeId}:{}),...(item.skillId?{skillId:item.skillId}:{}),...(item.workflowId?{workflowId:item.workflowId}:{}),
      ...(ends.includes(item)?deliveryOptions(first):{}),...(first.references?.length?{references:first.references}:{}),
      ...(item.method==='缺少能力'?{blockedReason:item.reason}:{}),
      ...(item.method==='文档只读检索'?{contextSource:'document' as const}:{}),
      ...(item.method==='公开资料检索'?{contextSource:'research' as const}:{}),
      stage:'step1',key:'work'+item.number,objective,dependencies:item.dependencies.map(n=>'work'+n),criteria:[item.acceptance]};
  });
  // Later stages retain the scope the user saw. Stage dependencies gate their release.
  stages.slice(1).forEach((stage,i)=>intents.push({stage:'step'+(i+2),key:'deliver'+(i+2),
    ...(stage.employeeId?{employeeId:stage.employeeId}:{}),...(stage.skillId?{skillId:stage.skillId}:{}),
    ...deliveryOptions(stage),...(stage.references?.length?{references:stage.references}:{}),
    objective:stage.name+'\n'+stage.description,dependencies:[],criteria:[stage.completion]}));
  return {intents,stages:stages.map((stage,i)=>({id:'step'+(i+1),name:stage.name,
    dependencies:i?['step'+i]:[],exitCriteria:[stage.completion]}))};
}

// Invoked inside the command transaction. The durable receipt and plan commit together.
export function startPlan(db:DatabaseSync,request:Record<string,unknown>) {
  const id=String(request.id),draftId=request.draftId;
  const detail=readGoal(db,id);
  if (!detail || detail.goal.owner!==localProfile.mis || typeof draftId!=='string' || !draftId ||
      request.confirmed!==true || request.expectedPlanVersion!==0 || request.preview===true)
    throw new GoalError('请先核对工作草案并单独确认启动。');
  const signature=hashText(canonicalize(request));
  const prior=db.prepare(`SELECT detail_json FROM log_audit WHERE target_kind='goal' AND target_id=?
    AND action='goal.started' AND json_extract(detail_json,'$.draftId')=? ORDER BY sequence DESC LIMIT 1`).get(id,draftId);
  if (prior) {
    const saved=JSON.parse(String(prior.detail_json));
    if (saved.signature!==signature) throw new GoalError('这份草案已经启动，不能重复修改启动条件。');
    return saved.receipt;
  }
  const draft=detail.stageDraft;
  if (!draft || draft.threadId!==draftId || pending.has(id) || detail.outline?.preview || !detail.outline?.confirmed ||
      detail.assessment?.result.status!=='review' || !detail.assessment.answers || detail.assessment.result.factGaps?.length)
    throw new GoalError('请先完成研判、确认正式规划并生成工作草案。');
  const state=materials(db,{...request,stage:1});
  if (request.employeeId!==state.employeeId || draft.employeeId!==state.employeeId ||
      draft.materialsHash!==materialsHash(state)) throw new GoalError('材料或员工能力已变化，请重新拆解工作。');
  const mode=achievementModes[detail.assessment.result.achievementMode];
  const dailyAt=typeof request.dailyAt==='string'?request.dailyAt:undefined;
  if (dailyAt!==undefined && (mode!=='recurring' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(dailyAt))) {
    throw new GoalError('每日计划请填写有效的北京时间。');
  }
  const windows=dailyAt?dailyWindows(dailyAt,Date.now(),request.trial===true):request.windows as Window[];
  if (!mode || !Array.isArray(windows) || windows.length>366 ||
      (['recurring','maintenance','improvement'].includes(mode) && !windows.length) ||
      windows.some(w=>!Number.isSafeInteger(w?.end)||w.end<=Date.now()))
    throw new GoalError('请确认有效的跟进时段，持续目标须指定复查时间。');
  const plan=executionPlan(state.data.plan,draft.items,request.answers);
  for (const intent of plan.intents) {
    if (intent.contextSource!=='research') continue;
    if (!state.data.publicLookup || typeof request.publicTopic!=='string') throw new GoalError('请确认允许公开检索的主题。');
    try { intent.publicTopic=publicTopic(request.publicTopic); }
    catch { throw new GoalError('请填写简短的公开主题，不含链接、账号、内部资料或凭据。'); }
  }
  if (plan.intents.some(item=>item.contextSource==='document') &&
      (!state.data.contextLookup || request.contextSource!=='document')) {
    throw new GoalError('请核对本次文档只读检索范围后确认启动。');
  }
  const receipt=confirmPlan(db,{id,version:request.version,employeeId:state.employeeId,confirmed:true,
    expectedPlanVersion:0,reason:'确认工作草案并在项目授权范围内启动只读委派',plan,
    rule:{mode,ruleKey:'goal-'+state.data.definition.version,windows,ongoing:!!dailyAt,...(dailyAt?{dailyAt}:{})}},true);
  db.prepare(`INSERT INTO log_audit(actor,action,target_kind,target_id,detail_json,occurred_at)
    VALUES(?,'goal.started','goal',?,?,?)`).run(localProfile.mis,id,JSON.stringify({draftId,signature,receipt}),Date.now());
  return receipt;
}
