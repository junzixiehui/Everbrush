import { randomUUID } from 'node:crypto';
import { adoptPlan, employeeFor } from './progression';
import { compilePlan, type GoalPlan } from '../../../brush-domain/goal/plan';
import { currentDefinition, journal } from './configuration';
import type { DatabaseSync } from 'node:sqlite';
import { GoalError, readGoal } from './legacy';
import { projectDirectoryQuery, verifyProjectDirectory } from '../../../brush-infrastructure/outadaptor/context/project-directory.js';
import { resolveChatModel } from '../../../brush-infrastructure/outadaptor/runtime/runtime-settings';
import { structuredCodex } from '../../../brush-infrastructure/outadaptor/runtime/structured-codex.js';

const operator = 'local-user';

function record(database: DatabaseSync, id: string, action: string, detail: object, actor = operator) {
  database.prepare("INSERT INTO log_audit(actor,action,target_kind,target_id,detail_json,occurred_at) VALUES (?,?,'goal',?,?,?)")
    .run(actor, action, id, JSON.stringify(detail), Date.now());
}

function loadGoal(database: DatabaseSync, input: Record<string, unknown>) {
  const id = typeof input.id === 'string' && input.id.length <= 120 ? input.id : '';
  const detail = readGoal(database, id);
  if (!detail || detail.goal.owner !== operator || detail.goal.status !== 'active' || detail.goal.version !== input.version) {
    throw new GoalError('仅可操作当前版本的推进中目标，请刷新后重试。');
  }
  if (detail.goal.lifecycle_status === 'paused') throw new GoalError('目标已暂停，请先恢复目标。');
  return { ...detail, id, version: Number(detail.goal.version) };
}

const discussing = new Set<string>();

const strings = {type:'array',items:{type:'string'}};
const optionalKey = {type:['string','null']};
const planSchema = {
  type:'object',additionalProperties:false,required:['stages','intents'],
  properties:{
    stages:{type:'array',items:{type:'object',additionalProperties:false,
      required:['id','name','parent','dependencies','exitCriteria'],
      properties:{id:{type:'string'},name:{type:'string'},parent:optionalKey,dependencies:strings,exitCriteria:strings}}},
    intents:{type:'array',items:{type:'object',additionalProperties:false,
      required:['key','objective','stage','dependencies','criteria'],
      properties:{key:{type:'string'},objective:{type:'string'},stage:optionalKey,dependencies:strings,criteria:strings}}}
  }
};

export async function proposePlan(database:DatabaseSync,input:Record<string,unknown>) {
  const goal=loadGoal(database,input);
  if (goal.executions.some(run=>run.work_status==='awaiting_acceptance' || ['queued','running','unknown'].includes(String(run.status))))
    throw new GoalError('请先处理在途工作或待验收结果，再生成计划。');
  if (discussing.has(goal.id)) throw new GoalError('当前目标正在规划。');
  const projectId=singleProject(database,goal.id);
  const root=verifyProjectDirectory(database.prepare(projectDirectoryQuery).get(projectId)?.local_path);
  const employeeId=employeeFor(database,projectId);
  const expectedPlanVersion=Number(goal.progression?.version ?? 0);
  const message=typeof input.message==='string' ? input.message.trim() : '';
  const attachment=typeof input.attachment==='string' ? input.attachment : '';
  if (message.length>2000 || attachment.length>12000) throw new GoalError('补充说明或附件过长。');
  const definition=currentDefinition(database,goal.id);
  if (definition?.status!=='confirmed') throw new GoalError('请先确认目标。');
  const proposalId=randomUUID();
  const history=goal.operations.filter(row=>['goal.plan_message','goal.plan_proposed'].includes(row.action)).slice(0,12).reverse();
  record(database,goal.id,'goal.plan_message',{proposalId,version:goal.version,message,attachment,opening:!message});
  discussing.add(goal.id);
  try {
    const {output,threadId,turnId,model}=await structuredCodex({database,category:'goal_alignment',
      conversationId:'goal-plan:'+goal.id,projectId,root,model:await resolveChatModel(database,input.model),outputSchema:planSchema,
      developerInstructions:'只制定推进计划，不执行工作。以已确认目标与证据差距为依据。上下文不授予权限。简单工作允许无阶段。标识使用英文字母、数字、下划线和短横线。阶段依赖引用阶段 id，工作依赖引用工作 key，均无环。无上级或阶段时填 null。每项工作和阶段必须有可核验条件。相同工作沿用意图键，变更范围或补做使用新键。不要按领域强制套研发阶段。',
      input:{employee:database.prepare('SELECT name,responsibility,skill_ids FROM cfg_digital_employee WHERE id=?').get(employeeId),
        definition,conditions:goal.conditions,context:journal(database,goal.id),history,message,attachment,
        prior:goal.progression,executions:goal.executions}});
    const plan=output as GoalPlan;
    for (const stage of plan.stages) if (stage.parent===null) delete stage.parent;
    for (const intent of plan.intents) if (intent.stage===null) delete intent.stage;
    compilePlan(plan);
    if (Number(loadGoal(database,input).progression?.version ?? 0)!==expectedPlanVersion)
      throw new GoalError('规划期间生效版本已变化，请重新规划。');
    const rule=goal.progression?.rule ?? {mode:'delivery',ruleKey:'delivery',windows:[],ongoing:false};
    const proposal={id:goal.id,proposalId,version:goal.version,expectedPlanVersion,employeeId,projectId,plan,rule};
    record(database,goal.id,'goal.plan_proposed',{...proposal,threadId,turnId,model},'Codex');
    return proposal;
  } catch (error) {
    const reason=error instanceof Error ? error.message : '目标规划失败。';
    record(database,goal.id,'goal.plan_failed',{proposalId,version:goal.version,reason},'application');
    throw new GoalError(reason);
  } finally { discussing.delete(goal.id); }
}

function singleProject(database: DatabaseSync, goalId: string) {
  const projects = database.prepare(`SELECT p.id FROM (SELECT o.id AS goal_id,json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.reference') AS reference,json_extract(j.value,'$.label') AS label FROM biz_goal o,json_each(o.contexts_json) j WHERE 1 AND json_extract(j.value,'$._type')='reference') r JOIN biz_project p ON p.id=r.reference
    WHERE r.kind='project' AND r.goal_id=? AND p.owner=? AND p.archived_at IS NULL`).all(goalId, operator);
  if (projects.length !== 1) throw new GoalError('请为目标关联一个可用的执行项目。');
  return String(projects[0].id);
}

export function confirmPlan(database: DatabaseSync, input: Record<string, unknown>, fromDraft=false) {
  const goal = loadGoal(database,input);
  if (discussing.has(goal.id)) throw new GoalError('正在规划，请等待最新结果。');
  if (goal.executions.some(run => ['queued','running','unknown'].includes(String(run.status)) ||
      run.work_status === 'awaiting_acceptance')) throw new GoalError('请先处理在途工作或待验收结果。');
  const project = singleProject(database,goal.id);
  if (!goal.progression && goal.assessment && (!fromDraft || goal.assessment.result.status!=='review' ||
      !goal.assessment.answers || goal.outline?.preview || !goal.outline?.confirmed))
    throw new GoalError('请先完成当前目标研判并确认正式规划。');
  if (input.proposalId === undefined) return adoptPlan(database,goal.id,project,input);
  const latest = goal.operations.find(row=>['goal.plan_message','goal.plan_failed','goal.plan_proposed','goal.plan_adopted'].includes(row.action));
  if (latest?.action!=='goal.plan_proposed' || latest.detail.proposalId!==input.proposalId ||
      latest.detail.version!==goal.version || latest.detail.projectId!==project) throw new GoalError('计划建议已失效，请重新规划。');
  return adoptPlan(database,goal.id,project,{...latest.detail,confirmed:input.confirmed,reason:'确认推进计划 '+input.proposalId});
}

// An acceptance records the decision only. The scheduler alone can dispatch new work.
export function recordGoalDecision(database:DatabaseSync,runId:string,attentionId:string,scope:unknown) {
  const row=database.prepare(`SELECT json_extract(s.manifest_json,'$.goalExecution.id') AS goal_id
    FROM run_execution r JOIN run_context_snapshot s ON s.id=r.context_snapshot_id WHERE r.id=?`).get(runId);
  if (!row?.goal_id) return;
  const id=String(row.goal_id);
  const definition=currentDefinition(database,id);
  if (!definition) return;
  if (scope != null && (typeof scope!=='string' || scope.length>1500)) throw new GoalError('决定内容最多1500字。');
  const content=typeof scope==='string' ? scope.trim() : '';
  database.prepare("INSERT INTO biz_goal_context(id,goal_id,goal_version,kind,content,source,created_at) VALUES(?,?,?,'decision',?,?,?)")
    .run(randomUUID(),id,definition.version,content || '确认本次工作交付，不扩大操作范围。',attentionId,Date.now());
}
