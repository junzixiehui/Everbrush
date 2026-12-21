import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { currentDefinition, journal } from './configuration';
import { GoalError, readGoal } from './legacy';
import { projectDirectoryQuery, verifyProjectDirectory } from '../../../brush-infrastructure/outadaptor/context/project-directory.js';
import { resolveChatModel } from '../../../brush-infrastructure/outadaptor/runtime/runtime-settings';
import { structuredCodex } from '../../../brush-infrastructure/outadaptor/runtime/structured-codex.js';
import { transaction } from '../../../brush-infrastructure/persistence/sqlite/transaction';
import { localProfile } from '../../../../shared/navigation.js';
import { employeeFor } from './progression';
import { loadBuiltinSkill } from '../../../brush-infrastructure/skills/load';

const string={type:'string',minLength:1};
const object=(properties:Record<string,unknown>)=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const optionalId={type:['string','null']};
const stage=object({name:string,description:string,completion:string,employeeId:optionalId,skillId:optionalId,
  output:{type:'string',enum:['document','process']},reviewSkillId:optionalId,
  references:{type:'array',maxItems:8,items:string},
  decision:{enum:[null,'choose','approve'],type:['string','null']}});
const schema=object({stages:{type:'array',minItems:1,maxItems:16,items:stage}});
type Result={stages:{name:string;description:string;completion:string;employeeId:string|null;skillId:string|null;
  output:'document'|'process';reviewSkillId:string|null;references:string[];decision:null|'choose'|'approve'}[]};
const running=new Set<string>();

export function snapshot(db:DatabaseSync,request:Record<string,unknown>) {
  const id=String(request.id),detail=readGoal(db,id),definition=currentDefinition(db,id);
  const preview=request.preview===true && detail?.assessment?.result.status==='clarify' &&
    !detail.assessment.answers && detail.assessment.history?.length>0;
  if (!detail || detail.goal.owner!==localProfile.mis || detail.goal.status!=='active' || detail.goal.lifecycle_status ||
    detail.goal.version!==request.version || detail.progression || definition?.status!=='confirmed' ||
    !detail.assessment || (!preview && (!detail.assessment.answers || detail.assessment.result.status!=='review')) ||
    detail.assessment.assessmentId!==request.assessmentId)
    throw new GoalError('请先完成当前目标研判，已暂停或已执行的计划不能重新开启。');
  const projects=detail.context.filter(ref=>ref.kind==='project' && ref.project_name);
  const projectId=projects.length===1 ? String(projects[0].reference) : null;
  if (!projectId || (definition.subjectType==='project' && definition.subjectId!==projectId) ||
      !db.prepare('SELECT 1 FROM biz_project WHERE id=? AND owner=? AND archived_at IS NULL').get(projectId,localProfile.mis))
    throw new GoalError('请在目标上下文关联一个可用的执行项目。');
  const employeeId=employeeFor(db,projectId);
  const employee=db.prepare('SELECT id,name,responsibility,skill_ids,workflow_version_ids FROM cfg_digital_employee WHERE id=?').get(employeeId)!;
  const root=verifyProjectDirectory(db.prepare(projectDirectoryQuery).get(projectId)?.local_path);
  const records=journal(db,id);
  const team=db.prepare(`SELECT e.id,e.name,e.responsibility,e.skill_ids FROM cfg_digital_employee e
    JOIN biz_project p ON p.id=? WHERE e.enabled=1 AND e.retired_at IS NULL
    AND (e.id=? OR e.id IN (SELECT value FROM json_each(p.employee_ids))) ORDER BY e.id`).all(projectId,employeeId).map(e=>({
      id:e.id,name:e.name,responsibility:e.responsibility,
      skills:db.prepare('SELECT id,name,description FROM cfg_skill WHERE enabled=1 AND path IS NOT NULL AND id IN (SELECT value FROM json_each(?)) ORDER BY id').all(e.skill_ids)
    }));
  const referenceFiles=detail.assessment.originalOnly?[]:detail.context.filter(ref=>ref.kind==='document')
    .map(ref=>String(ref.reference)).filter(path=>path.endsWith('.md') && !path.includes(':') &&
      path.split('/').every(part=>part && !part.startsWith('.')));
  const input={definition,projectId,team,referenceFiles,employee:{id:employeeId,name:employee.name,responsibility:employee.responsibility,
      skills:JSON.parse(String(employee.skill_ids)),workflows:JSON.parse(String(employee.workflow_version_ids))},
    assessment:detail.assessment.result,answers:preview?detail.assessment.history:detail.assessment.answers,
    ...(preview?{preview:'仅 answers 是用户已答内容，未答问题留给相关步骤解决。'}:{}),
    context:detail.assessment.originalOnly?[]:records.context.filter(r=>{
      const ext=JSON.parse(String(r.extensions_json??'{}'));
      return !['goal.assessment','goal.outline','goal.stageDraft'].includes(ext?.type) && ext?.assessmentId!==request.assessmentId;
    }).map(({id,kind,content,source,created_at})=>({id,kind,content,source,created_at})),
    progress:detail.assessment.originalOnly?[]:records.progress,conditions:detail.assessment.originalOnly?[]:detail.conditions,
    pending:detail.assessment.originalOnly?[]:detail.executions.filter(r=>r.work_status==='awaiting_acceptance').map(r=>({id:r.id,stage:r.stage_json})),
    prior:request.regenerate?undefined:detail.outline?.result,feedback:typeof request.feedback==='string'?request.feedback.trim():''};
  return {id,projectId,root,employeeId,input,outline:detail.outline};
}

export async function planOutline(db:DatabaseSync,request:Record<string,unknown>) {
  const state=snapshot(db,request);
  const {id,projectId,root,employeeId,input,outline}=state;
  if (outline && !input.feedback && !request.regenerate) return {id,outline};
  if (input.feedback.length>2000 || (outline?.id??null)!==(request.previous??null))
    throw new GoalError('请刷新规划并核对调整意见。');
  if (running.has(id)) throw new GoalError('员工正在规划，请稍候刷新。');
  const proposalId=randomUUID(),model=await resolveChatModel(db,request.model),conversationId='goal-outline:'+employeeId+':'+proposalId;
  const {content,skill}=loadBuiltinSkill('goal-planning');
  const developerInstructions=content+'\n以主责员工身份规划。周期履约型只规划一个周期内可重复的步骤，不按日期重复拆阶段。标明需要用户决定的节点、前置条件及退回后的处理。';
  running.add(id);
  try {
    const receipt=await structuredCodex({database:db,category:'goal_planning',conversationId,projectId,root,model,
      developerInstructions,input,outputSchema:schema,timeoutMs:240000});
    const result=receipt.output as Result;
    for (const stage of result.stages ?? []) {
      const worker=input.team.find(e=>e.id===(stage.employeeId ?? employeeId));
      if (!worker || (stage.skillId!==null && !worker.skills.some(s=>s.id===stage.skillId)) ||
          (stage.reviewSkillId!==null && (stage.output!=='document' || !worker.skills.some(s=>s.id===stage.reviewSkillId))))
        throw new GoalError('规划包含未绑定的员工或技能，请重新规划。');
      if (stage.references.some(path=>!input.referenceFiles.includes(path)))
        throw new GoalError('只能采用本人明确关联的项目资料，请核对路径。');
    }
    if (!Array.isArray(result.stages) || !result.stages.length || result.stages.length>16 ||
        result.stages.some(s=>![s.name,s.description,s.completion].every(v=>typeof v==='string' && v.trim())) ||
        new Set(result.stages.map(s=>s.name.trim())).size!==result.stages.length)
      throw new GoalError('步骤缺失或重复，请重新规划。');
    const draft={type:'goal.outline',schemaVersion:1,skill,preview:!!input.preview,id:proposalId,assessmentId:request.assessmentId,employeeId,
      employeeName:input.employee.name,projectId,model,threadId:receipt.threadId,turnId:receipt.turnId,feedback:input.feedback,result};
    transaction(db,()=>{
      if (JSON.stringify(snapshot(db,request))!==JSON.stringify(state)) throw new GoalError('规划期间材料已变化，请刷新。');
      db.prepare(`INSERT INTO log_audit(actor,action,target_kind,target_id,detail_json,occurred_at)
        VALUES(?, 'goal.outline_preview','goal',?,?,?)`).run(localProfile.mis,id,JSON.stringify(draft),Date.now());
    });
    return {id,outline:draft,trace:{developerInstructions,input,outputSchema:schema,model,conversationId,root,
      rawOutput:receipt.rawOutput,tools:receipt.commandReceipts.length}};
  } catch (error) {
    throw new GoalError(error instanceof Error?error.message:'规划失败，请重试。');
  } finally {running.delete(id);}
}

export function confirmOutline(db:DatabaseSync, request:Record<string,unknown>) {
  const {id,outline,input,employeeId,projectId}=snapshot(db,request);
  if (!outline?.result.stages || request.previous!==outline.id || running.has(id) ||
      employeeId!==outline.employeeId || projectId!==outline.projectId)
    throw new GoalError('规划已变化，请刷新后再确认。');
  if (outline.confirmed) return {id};
  const content=(outline.result as Result).stages.map((s,i)=>`第${i+1}步 · ${s.name}`).join('\n');
  db.prepare(`INSERT INTO biz_goal_context(id,goal_id,goal_version,kind,content,source,created_at,extensions_json)
    VALUES(?,?,?,'decision',?,?,?,?)`).run(outline.id,id,input.definition.version,content,
    'codex://threads/'+outline.threadId,Date.now(),JSON.stringify({...outline,confirmed:true,actor:localProfile.mis}));
  return {id};
}
