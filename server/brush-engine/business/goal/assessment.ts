import { emit } from '../../../brush-infrastructure/events/record.js';
import { findSource } from '../../common/connector/index';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { currentDefinition, journal } from './configuration';
import { GoalError, readGoal } from './legacy';
import { resolveChatModel } from '../../../brush-infrastructure/outadaptor/runtime/runtime-settings';
import { structuredCodex } from '../../../brush-infrastructure/outadaptor/runtime/structured-codex.js';
import { transaction } from '../../../brush-infrastructure/persistence/sqlite/transaction';
import { localProfile } from '../../../../shared/navigation.js';
import { loadBuiltinSkill } from '../../../brush-infrastructure/skills/load';
import { acquireContext, projectMaterials, routeProjects, type ContextSource } from '../../common/context/index';

import { employeeFor } from './progression';

const modes=['一次性交付型','周期履约型','指标达成型','持续维护型','持续优化型','探索研究型'];

const text = {type:'string'};
const fields = ['objective','domain','achievementMode','facts','gap','constraints','acceptance','motivation','value','scope','delivery','risks','conclusion'] as const;
const gates=['intent','value','scope','delivery','success','decisions'];
const check={type:'object',additionalProperties:false,required:['met','evidence'],properties:{met:{type:'boolean'},evidence:text}};
const schema = {type:'object',additionalProperties:false,required:[...fields,'questions','checks','status','factGaps'],properties:{
  status:{type:'string',enum:['verify','clarify','review']},
  factGaps:{type:'array',maxItems:4,items:{type:'object',additionalProperties:false,
    required:['fact','source','reason'],properties:{fact:text,source:text,reason:text}}},
  checks:{type:'object',additionalProperties:false,required:gates,properties:Object.fromEntries(gates.map(k=>[k,check]))},
  ...Object.fromEntries(fields.map(name=>[name,text])),
  achievementMode:{type:'string',enum:modes},
  questions:{type:'array',minItems:0,maxItems:4,items:{type:'object',additionalProperties:false,
    required:['question','options','reason'],properties:{question:text,reason:text,options:{type:'array',minItems:2,maxItems:4,items:text}}}}
}};
type Question = {question:string;options:string[];reason:string};
type Assessment = Record<typeof fields[number],string> & {
  factGaps:{fact:string;source:string;reason:string}[];
  questions:Question[];status:string;checks:Record<string,{met:boolean;evidence:string}>
};
const inFlight = new Set<string>();
const nonempty = (value:unknown) => typeof value==='string' && !!value.trim();
function validate(output:Assessment) {
  if (!fields.every(key=>nonempty(output?.[key])) || !Array.isArray(output.questions) ||
      !modes.includes(output.achievementMode) || output.questions.length>4 ||
      gates.some(k=>!nonempty(output.checks?.[k]?.evidence) || typeof output.checks[k].met!=='boolean') ||
      !Array.isArray(output.factGaps) || output.factGaps.length>4 ||
      output.factGaps.some(gap=>!nonempty(gap?.fact)||!nonempty(gap.source)||!nonempty(gap.reason)) ||
      output.status!==(output.factGaps.length?'verify':gates.every(k=>output.checks[k].met)?'review':'clarify') ||
      (output.status==='clarify')!==(output.questions.length>0) ||
      output.questions.some(q=>!nonempty(q?.question) || !nonempty(q.reason) || !Array.isArray(q.options) ||
        q.options.length<2 || q.options.length>4 || !q.options.every(nonempty) ||
        new Set(q.options.map(x=>x.trim())).size!==q.options.length) ||
      new Set(output.questions.map(q=>q.question.trim())).size!==output.questions.length)
    throw new GoalError('研判结果或选项不完整，请重试。');
}

function load(db:DatabaseSync,request:Record<string,unknown>) {
  const id=String(request.id);
  const detail=readGoal(db,id);
  const definition=currentDefinition(db,id);
  if (!detail || detail.goal.owner!==localProfile.mis || detail.goal.status!=='active' ||
      detail.goal.lifecycle_status || detail.goal.version!==request.version || definition?.status!=='confirmed')
    throw new GoalError('仅可研判当前已确认且未暂停的目标，请刷新后重试。');
  return {id,detail,definition};
}

// Keep the model's factual context local and bounded. Document links are never fetched.
export function linkedMaterials(db:DatabaseSync,{definition,detail}:ReturnType<typeof load>) {
  const references=new Set(definition.contributingProjectRefs);
  if (definition.subjectType==='project' && definition.subjectId) references.add(definition.subjectId);
  for (const ref of detail.context) if (ref.kind==='project') references.add(String(ref.reference));
  const requirement=definition.subjectType==='requirement' && definition.subjectId
    ? db.prepare('SELECT project_id,requirement_id,title FROM biz_requirement WHERE requirement_id=?').get(definition.subjectId)
    : null;
  if (requirement) references.add(String(requirement.project_id));
  const materials=projectMaterials(db,references,definition.title);
  const requirementId=requirement?.requirement_id;
  const ids=JSON.stringify(materials.projects.map(p=>p.id));
  const documents=requirementId ? db.prepare(`SELECT d.id,d.title,substr(d.content,1,3000) AS excerpt
    FROM biz_requirement_document d JOIN biz_requirement r ON r.requirement_id=d.requirement_id
    WHERE d.requirement_id=? AND r.project_id IN (SELECT value FROM json_each(?))
    ORDER BY d.created_at DESC,d.id LIMIT 6`).all(requirementId,ids) : [];
  return {...materials,documents,
    routingHints:routeProjects(db,definition.title)};
}

function append(db:DatabaseSync,id:string,version:number,kind:string,content:string,source:string,extension:object) {
  db.prepare(`INSERT INTO biz_goal_context(id,goal_id,goal_version,kind,content,source,created_at,extensions_json)
    VALUES(?,?,?,?,?,?,?,?)`).run(randomUUID(),id,version,kind,content,source,Date.now(),JSON.stringify(extension));
}

export function refreshContext(db:DatabaseSync,request:Record<string,unknown>) {
  const previous=load(db,request).detail.assessment;
  const prior=previous?.acquisition;
  if (!prior || request.previous!==previous.assessmentId || !prior.request)
    throw new GoalError('当前研判没有可续用的检索范围，请先确认材料来源。');
  const allowed:unknown[]=prior.executions?.map((run:{skill:{id:string}})=>run.skill.id) ?? [prior.skill.id];
  const sources=allowed.map(findSource).filter((s):s is ContextSource=>!!s && 'search' in s);
  if (!sources.length || sources.length!==allowed.length || sources.some((source,i)=>{
    const saved=prior.executions?.[i];
    return (saved?.scope && saved.scope!==source.scope) || (saved?.skill?.sha256 && saved.skill.sha256!==
      db.prepare('SELECT sha256 FROM cfg_skill WHERE id=? AND enabled=1').get(source.skill)?.sha256);
  }))
    throw new GoalError('原来源不可自动续用，请重新确认材料范围。');
  return assessWithContext(db,{...request,refreshContext:false,feedback:prior.request},sources);
}

// One bounded follow-up within the same request. Each round commits independently.
export async function assessWithContext(db:DatabaseSync,request:Record<string,unknown>,source:ContextSource|ContextSource[]) {
  const prior=load(db,request).detail.assessment;
  const first=await assessGoal(db,request,source);
  if ('research' in source || prior?.acquisition || first.assessment?.result.status!=='verify' || !first.assessment.acquisition) return first;
  return assessGoal(db,{...request,previous:first.assessment.assessmentId},source);
}

export async function assessGoal(db:DatabaseSync,request:Record<string,unknown>,source?:ContextSource|ContextSource[]) {
  const {id,detail,definition}=load(db,request);
  if (detail.progression) return {id,progression:detail.progression};
  const previous=detail.assessment;
  const feedback=typeof request.feedback==='string'?request.feedback.trim():'';
  if (feedback.length>2000) throw new GoalError('修订意见最多 2000 字。');
  if (request.previous && request.previous!==previous?.assessmentId)
    throw new GoalError('本轮研判已变化，请刷新。');
  const firstLookup=!previous && request.action==='assess' && Array.isArray(request.sources) && request.sources.length>0;
  if (source && (!feedback || detail.outline || (!firstLookup && (!previous || request.previous!==previous.assessmentId ||
      !['verify','review'].includes(previous.result.status) || previous.answers))))
    throw new GoalError('请从当前待核实或待确认的研判打开材料检索。');
  const verify=previous?.result.status==='verify';
  const next=previous?.promptVersion===4 && request.previous===previous.assessmentId &&
    (verify || (previous.result.status==='clarify' && previous.answers) || (previous.result.status==='review' && feedback && !previous.answers));
  if (previous && !next && request.replaceAssessmentId!==previous.assessmentId)
    return {id,assessment:detail.assessment};
  if (inFlight.has(id)) throw new GoalError('Brush 正在研判，请稍候。');
  const assessmentId=randomUUID();
  const records=journal(db,id);
  const {content:instructions,skill}=loadBuiltinSkill('goal-assessment');
  const round=next?previous.round+1:1;
  const history=next?[...previous.history,...(previous.answers??[]),...(feedback && feedback!==previous.acquisition?.request?[{question:'修订意见',answer:feedback}]:[])]:[];
  const originalOnly=!source && (next?!verify && previous.originalOnly===true:request.originalOnly===true);
  const original=originalOnly?JSON.parse(String(db.prepare(`SELECT json_extract(snapshot_json,'$.snapshot_json') AS body
    FROM sys_object_version WHERE object_type='goal' AND object_id=? ORDER BY version LIMIT 1`).get(id)?.body)):null;
  const materials=originalOnly?null:linkedMaterials(db,{id,detail,definition});
  const projects=detail.context.filter(ref=>ref.kind==='project' && ref.project_name);
  let employee;
  if (!originalOnly && projects.length===1) {
    try {
      const primary=employeeFor(db,String(projects[0].reference));
      employee=db.prepare('SELECT id,name,responsibility,skill_ids,workflow_version_ids FROM cfg_digital_employee WHERE id=?').get(primary);
    } catch (error) {
      if (!(error instanceof GoalError)) throw error;
    }
  }
  const input=originalOnly?{
    goal:{title:original.title,objective:original.objective,scope:original.scopeRef,
      constraints:original.constraintRefs,deliverables:original.deliverableSpecRefs,
      acceptance:original.acceptanceCriteria,deadline:original.dueAt},
    ...(next?{round,history,previousConclusion:previous.result.conclusion}:{})
  }:{
    round,history,previousConclusion:next?previous.result.conclusion:null,
    goal:{id,title:definition.title,version:definition.version,objective:definition.objective,
      scope:definition.scopeRef,constraints:definition.constraintRefs,deliverables:definition.deliverableSpecRefs,
      acceptance:definition.acceptanceCriteria,deadline:definition.dueAt},
    employee,...materials,
    context:records.context.filter(r=>!['goal.assessment','goal.outline'].includes(JSON.parse(String(r.extensions_json ?? '{}'))?.type))
      .map((r,i)=>({ref:'C'+(i+1),kind:r.kind,source:r.source,time:r.created_at,content:r.content})),
    progress:records.progress.map((r,i)=>({ref:'P'+(i+1),time:r.occurred_at,scenario:r.scenario,result:r.result,output:r.output})),
    pending:detail.executions.filter(r=>r.work_status==='awaiting_acceptance').map(r=>({id:r.id,stage:r.stage_json})),
    ordering:'上下文和进展各自按时间倒序排列，C1 和 P1 最新。仅有摘要，没有执行报告全文。'
  };
  const projectId=definition.subjectType==='project' ? definition.subjectId : undefined;
  const conversationId='goal-assessment:'+assessmentId;
  const model=await resolveChatModel(db,request.model);
  inFlight.add(id);
  try {
    const guard=()=>{
      const current=load(db,request);
      if (current.detail.progression || current.detail.outline || current.definition.revision!==definition.revision ||
          current.detail.assessment?.assessmentId!==previous?.assessmentId || JSON.stringify(journal(db,id))!==JSON.stringify(records))
        throw new GoalError('检索期间目标已变化，请刷新。');
    };
    const found=source ? await acquireContext(db,source,feedback,{goal:input.goal,history},guard,previous?.result.factGaps??[],{correlation:assessmentId,projectId:projectId??undefined}) : null;
    const evidence=found?.documents.map(({title,content,url},i)=>({ref:'D'+(i+1),title,content,url}));
    const seen=new Set(found?.documents.map(doc=>doc.url));
    const retained=found && 'context' in input ? input.context.filter(c=>{
      if (!/^https?:\/\//.test(String(c.source))) return true;
      const key=String(c.source);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }) : [];
    const modelInput=found ? {...input,evidence,coverage:found.receipt,
      priorGaps:previous?.result.factGaps,priorFacts:previous?.result.facts,
      context:retained} : input;
    const receipt=await structuredCodex({database:db,category:'goal_assessment',conversationId,projectId,
      root:process.cwd(),model,developerInstructions:instructions,input:modelInput,outputSchema:schema,timeoutMs:180000});
    const output=receipt.output as Assessment;
    validate(output);
    const assessment={type:'goal.assessment',schemaVersion:1,promptVersion:4,originalOnly,skill,round,history,assessmentId,model,threadId:receipt.threadId,
      turnId:receipt.turnId,result:output,...(found?{acquisition:{...found.receipt,sources:[...(evidence??[]).map(({ref,title,url})=>({ref,title,url})),...retained.filter(c=>/^https:\/\//.test(String(c.source))).map(c=>({ref:c.ref,title:String(c.content).split('\n')[0].slice(0,110),url:c.source}))]}}:{})};
    transaction(db,()=>{
      const current=load(db,request);
      if (current.detail.progression || current.definition.revision!==definition.revision || current.detail.assessment?.assessmentId!==detail.assessment?.assessmentId ||
          (materials && JSON.stringify(linkedMaterials(db,current))!==JSON.stringify(materials)) ||
          JSON.stringify(journal(db,id))!==JSON.stringify(records)) throw new GoalError('研判期间目标材料已变化，请重新打开。');
      if (found) {
        found.check();
        emit(db,'context.acquired',id,assessmentId,{revision:definition.version,receipt:assessmentId,
          read:found.documents.length,executions:found.receipt.executions});
        for (const [index,doc] of found.documents.entries()) {
          const existing=db.prepare(`SELECT id,content FROM biz_goal_context WHERE goal_id=? AND goal_version=?
            AND source=? AND json_extract(extensions_json,'$.hash')=?`).get(id,definition.version,doc.url,doc.hash);
          if (!existing) append(db,id,definition.version,'document',doc.title+'\n'+doc.content,doc.url,
            {type:'context.document',hash:doc.hash,sourceId:doc.id,updated:doc.updated,acquiredFor:assessmentId,ref:'D'+(index+1)});
        }
      }
      append(db,id,definition.version,'discussion',[feedback,output.objective,output.conclusion,...output.questions.map(q=>q.question)].filter(Boolean).join('\n'),
        'codex://threads/'+receipt.threadId,assessment);
      emit(db,'goal.assessed',id,assessmentId,{revision:definition.version,receipt:assessmentId,round,status:output.status});
    });
    return {id,assessment,trace:{model,conversationId,projectId,cwd:process.cwd(),developerInstructions:instructions,
      input:modelInput,outputSchema:schema,rawOutput:receipt.rawOutput,resumed:receipt.resumed,tools:receipt.commandReceipts.length}};
  } catch (error) {
    if (error instanceof GoalError) throw error;
    if (error instanceof Error && /access token could not be refreshed/i.test(error.message))
      throw new GoalError('小刷子的 Codex 登录已失效，请重新登录后再研判。没有生成报告或派工。');
    throw new GoalError('Brush 目标研判失败：'+(error instanceof Error ? error.message : '模型未返回结果'));
  } finally { inFlight.delete(id); }
}

export function answerAssessment(db:DatabaseSync,request:Record<string,unknown>) {
  const {id,detail,definition}=load(db,request);
  if (detail.progression) throw new GoalError('目标已启动，请查看推进全景。');
  const current=detail.assessment;
  if (!current || current.assessmentId!==request.assessmentId) throw new GoalError('研判已变化，请刷新。');
  if (current.result.status==='verify') throw new GoalError('请先核实缺少的事实，补充材料后重新研判。');
  const answers=request.answers;
  if (current.promptVersion!==4) throw new GoalError('请使用新版研判。');
  const confirm=current.result.status==='review';
  if (confirm!==(request.confirm===true)) throw new GoalError('请核对当前研判状态。');
  const questions:Question[]=current.result.questions;
  if (!Array.isArray(answers) || answers.length!==questions.length) throw new GoalError('请回答全部问题。');
  const entries=confirm?current.history:questions.map((q,index)=>{
    const a=answers[index];
    const custom=a?.choice===null;
    if (custom ? !nonempty(a.text) || a.text.length>2000 :
      !Number.isInteger(a?.choice) || a.choice<0 || a.choice>=q.options.length) throw new GoalError('请核对第 '+(index+1)+' 题。');
    return {...q,choice:a.choice,answer:custom ? a.text.trim() : q.options[a.choice]};
  });
  if (current.answers) {
    if (JSON.stringify(current.answers)!==JSON.stringify(entries)) throw new GoalError('本轮已回答，请刷新。');
    return {id};
  }
  emit(db,'goal.assessment.answered',id,current.assessmentId,{revision:definition.version,receipt:current.assessmentId,confirm});
  append(db,id,definition.version,'decision',confirm?'已确认目标研判报告：'+current.result.objective:
    entries.map((e:{question:string;answer:string})=>e.question+'\n答：'+e.answer).join('\n\n'),
    'Brush 目标研判',{type:'goal.answers',schemaVersion:1,assessmentId:current.assessmentId,actor:localProfile.mis,entries,confirm});
  return {id};
}
