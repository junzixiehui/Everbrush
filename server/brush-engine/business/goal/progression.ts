import { boundSkill } from '../../common/skill/index';
import type { EventSubscriber } from '../../../brush-infrastructure/events/subscriber';
import { matchEmployees } from '../../common/employee-matching/index';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { canonicalize } from 'json-canonicalize';
import { compilePlan, InvalidGoalPlan, verifiedOutput, type GoalPlan, type Intent } from '../../../brush-domain/goal/plan';
import { assessWindows, extendDaily, validateRule, type AchievementRule, type Obligation } from '../../../brush-domain/goal/achievement';
import { GoalError, goalLifecycleStatus } from './legacy';
import { currentDefinition, journal } from './configuration';
import { projectDelegationWorkflow, queueProjectDelegation } from '../../execution/runtime/project-delegation.js';
import { transaction } from '../../../brush-infrastructure/persistence/sqlite/transaction';
import { majorStages } from '../../../../shared/work-stage';
import { exitCriteria, evaluateGate } from '../../execution/acceptance/stage-gate';

const template = {
  stages: majorStages.map((name,index) => ({ id:'step'+index, name,
    dependencies:index ? ['step'+(index-1)] : [], exitCriteria:exitCriteria[name] })),
  intents: majorStages.map((name,index) => ({ key:'deliver'+index, objective:name,
    stage:'step'+index, dependencies:[], criteria:exitCriteria[name] }))
};
type ActivePlan = {
  id:string; goal_id:string; goal_version:number; version:number; project_id:string;
  plan_json:string; rule_json:string; employee_id:string; owner:string; title:string;
  status:string; progress:string; current_version:number; goal_status:string; template_id:string|null; policy_id:string;
};

export function employeeFor(db: DatabaseSync, project: string, requested?:string) {
  const [row] = matchEmployees(db,{projectId:project,requested,fallbackWorkflow:projectDelegationWorkflow});
  if (!row) throw new GoalError('项目或执行员工不可用，请检查员工绑定。');
  return String(row.id);
}

function executor(db:DatabaseSync,project:string,primary:string,intent:Intent) {
  const id=intent.employeeId && intent.employeeId!==primary ? employeeFor(db,project,intent.employeeId) : primary;
  const employee=db.prepare('SELECT id,name,responsibility,skill_ids,workflow_version_ids FROM cfg_digital_employee WHERE id=? AND enabled=1 AND retired_at IS NULL').get(id);
  if(!employee) throw new GoalError('执行员工已不可用。');
  if(intent.workflowId && (intent.workflowId!==projectDelegationWorkflow ||
      !JSON.parse(String(employee.workflow_version_ids)).includes(intent.workflowId)))
    throw new GoalError('该工作流未绑定或超出当前只读委派范围，不能启动。');
  const skill=intent.skillId ? db.prepare('SELECT id,name,version,sha256 FROM cfg_skill WHERE id=? AND enabled=1 AND path IS NOT NULL AND id IN (SELECT value FROM json_each(?))').get(intent.skillId,employee.skill_ids) : undefined;
  if(intent.skillId && !skill) throw new GoalError('执行员工缺少所需技能：'+intent.skillId);
  const reviewSkill=intent.reviewSkillId ? db.prepare('SELECT id,name,version,sha256 FROM cfg_skill WHERE id=? AND enabled=1 AND path IS NOT NULL AND id IN (SELECT value FROM json_each(?))').get(intent.reviewSkillId,employee.skill_ids) : undefined;
  if(intent.reviewSkillId && !reviewSkill) throw new GoalError('执行员工缺少复核技能：'+intent.reviewSkillId);
  try {
    for (const required of [skill,reviewSkill]) if (required) boundSkill(db,id,String(required.id));
  } catch(error) {
    throw new GoalError(error instanceof Error ? error.message : '员工技能复核未通过。');
  }
  return {id,name:employee.name,responsibility:employee.responsibility,skill,reviewSkill};
}

export function priorChoice(db:DatabaseSync,goal:string,period:string,intent:Intent) {
  if (!intent.priorChoiceWorkId || intent.decision!=='choose' || !period) return;
  return db.prepare(`SELECT d.work_id AS workId,a.reason AS decision FROM biz_goal_dispatch d
    JOIN biz_work_item w ON w.id=d.work_id AND w.status='completed'
    JOIN biz_acceptance a ON a.work_item_id=w.id AND a.subject_version=w.version AND a.verdict='accepted' AND a.decided_by=w.owner
    JOIN biz_submission s ON s.id=a.delivery_snapshot_id
    WHERE d.goal_id=? AND d.period_key=? AND d.work_id=? AND d.intent_key=?
    AND json_extract(d.contract_json,'$.intent.decision')='choose'
    AND a.reason IN (SELECT value FROM json_each(s.manifest_json,'$.result.choices'))`)
    .get(goal,period,intent.priorChoiceWorkId,intent.key);
}

function feedback(db:DatabaseSync,workId:string) {
  return db.prepare(`SELECT reason,decided_at FROM biz_acceptance WHERE work_item_id=? AND verdict<>'accepted'
    ORDER BY decided_at,id`).all(workId);
}

function current(db: DatabaseSync, goalId: string) {
  return db.prepare(`SELECT p.*,a.employee_id,g.owner,g.title,g.status AS goal_status,g.version AS current_version
    FROM biz_goal_plan p JOIN biz_goal_assignment a ON a.id=p.assignment_id AND a.ended_at IS NULL
    JOIN biz_goal g ON g.id=p.goal_id WHERE p.goal_id=? AND p.status='active'`).get(goalId) as ActivePlan|undefined;
}

export function adoptPlan(db: DatabaseSync, goalId:string, project:string, input:Record<string,unknown>) {
  const prior = current(db,goalId);
  const version = Number(input.version);
  if (input.expectedPlanVersion !== (prior?.version ?? 0) || input.confirmed !== true ||
      typeof input.reason !== 'string' || !input.reason.trim()) throw new GoalError('请确认采用理由并核对计划版本。');
  const definition = currentDefinition(db,goalId);
  if (definition?.status !== 'confirmed') throw new GoalError('仅已确认的 V2 目标可采用计划。');
  const employee = employeeFor(db,project);
  if (input.employeeId !== employee) throw new GoalError('请核对当前可执行项目委派的员工：'+employee);
  if (input.template && input.template !== 'development') throw new GoalError('未知模板。');
  if (input.template && input.plan) throw new GoalError('模板与自定义计划只能指定一种。');
  const plan = input.template ? template : input.plan as GoalPlan;
  const rule = input.rule as AchievementRule;
  try {
    compilePlan(plan);
    validateRule(rule);
  } catch (error) {
    if (error instanceof InvalidGoalPlan) throw new GoalError(error.message);
    throw error;
  }
  if (prior && prior.goal_version === definition.version && canonicalize(rule) !== canonicalize(JSON.parse(prior.rule_json)))
    throw new GoalError('变更达成规则需要先调整目标版本。');
  const now = Date.now(), id = randomUUID(), assignment = randomUUID(), policy = randomUUID();
  const compiled = compilePlan(plan);
  for (const intent of plan.intents) {
    executor(db,project,employee,intent);
    const previous = db.prepare(`SELECT contract_json FROM biz_goal_dispatch
      WHERE goal_id=? AND rule_key=? AND intent_key=? LIMIT 1`).get(goalId,rule.ruleKey,intent.key);
    if (previous && previous.contract_json !== canonicalize({goalVersion:definition.version,project,
        intent,checks:compiled.criteria.get(intent.key)})) {
      throw new GoalError('工作内容或验收标准已变化，请使用新的意图键：'+intent.key);
    }
  }
  if (prior) {
    db.prepare("UPDATE biz_goal_plan SET status='superseded' WHERE id=?").run(prior.id);
    db.prepare('UPDATE biz_goal_assignment SET ended_at=? WHERE goal_id=? AND ended_at IS NULL').run(now,goalId);
  }
  if (input.template) db.prepare("INSERT OR IGNORE INTO cfg_goal_plan_template VALUES('development',1,?)").run(JSON.stringify(template));
  db.prepare('INSERT INTO biz_goal_assignment VALUES(?,?,?,?,NULL,?)').run(assignment,goalId,employee,now,input.reason);
  db.prepare("INSERT INTO biz_goal_context(id,goal_id,goal_version,kind,content,source,created_at) VALUES(?,?,?,'policy',?,?,?)")
    .run(policy,goalId,definition.version,JSON.stringify({ mode:'auto', workflow:projectDelegationWorkflow }),id,now);
  const next = (prior?.version ?? 0)+1;
  db.prepare(`INSERT INTO biz_goal_plan VALUES(?,?,?,?,?,?,?,?,?,?,?,'active','ready',?,?)`)
    .run(id,goalId,definition.version,next,project,assignment,policy,input.template ? 'development' : null,
      input.template ? 1 : null,JSON.stringify(plan),JSON.stringify(rule),input.reason,now);
  for (const stage of plan.stages) db.prepare("INSERT INTO biz_goal_plan_stage VALUES(?,?,?,'pending')")
    .run(id,stage.id,JSON.stringify(stage));
  db.prepare("INSERT INTO log_audit(actor,action,target_kind,target_id,detail_json,occurred_at) VALUES(?, 'goal.plan_adopted','goal',?,?,?)")
    .run(definition.ownerRef.id,goalId,JSON.stringify({id,version,planVersion:next,employee,reason:input.reason}),now);
  return { id:goalId, planId:id, planVersion:next };
}

function dispatch(db:DatabaseSync, active:ActivePlan, plan:GoalPlan, rule:AchievementRule, period:string,
    intent:Intent, checks:string[], contract:string, previous:unknown[]) {
  const workId = randomUUID(), goalId = active.goal_id;
  const stage = plan.stages.find(row => row.id === intent.stage);
  const description = '仅在已授权范围内完成工作：'+intent.objective+'。逐条核验：'+JSON.stringify(checks)
    +(period?'。本期起止时间（毫秒）：'+JSON.stringify(rule.windows.find(window=>window.key===period)):'')
    +'。报告引用 goal-version 和 delegation-input。缺少决定时说明需用户选择的问题。';
  const assignee=executor(db,active.project_id,active.employee_id,intent);
  const snapshot = { id:goalId, version:active.current_version, title:active.title,
    definition:currentDefinition(db,goalId), journal:journal(db,goalId),
    stage:{ planId:active.id, major:stage?.name ?? '目标推进', minor:intent.objective, next:[] },
    progression:{ planId:active.id, version:active.version, employee:active.employee_id,assignee,
      template:active.template_id, period, intent, checks, previous } };
  db.prepare(`INSERT INTO biz_work_item(id,project_id,title,purpose,scope,owner,status,created_at)
    VALUES(?,?,?,?,'goal-execution',?,'pending',?)`).run(workId,active.project_id,active.title+' · '+intent.objective.split('\n')[0],
      description,active.owner,Date.now());
  queueProjectDelegation(db,workId,active.project_id,description,active.owner,projectDelegationWorkflow,
    {goalId,goalExecution:snapshot});
  db.prepare(`UPDATE biz_work_item SET criterion_ids=(SELECT json_group_array(c.id) FROM biz_criterion c
    WHERE c.goal_id=? AND c.revision=(SELECT max(r.revision) FROM biz_criterion r
      WHERE r.goal_id=c.goal_id AND r.criterion_key=c.criterion_key)) WHERE id=?`).run(goalId,workId);
  if (!db.prepare('SELECT 1 FROM biz_assignment WHERE work_item_id=? AND employee_id=?').get(workId,assignee.id))
    throw new GoalError('实际执行员工与委派不符。');
  db.prepare('INSERT INTO biz_goal_dispatch VALUES(?,?,?,?,?,?,?,?)')
    .run(goalId,active.id,intent.key,rule.ruleKey,period,intent.stage ?? null,workId,contract);
}

// The queue can outlive the authorisation that produced it. Check again under the worker's write lock.
export function dispatchIsCurrent(db:DatabaseSync, workId:string, now=Date.now()) {
  const dispatch=db.prepare('SELECT goal_id,plan_id,period_key,intent_key FROM biz_goal_dispatch WHERE work_id=?').get(workId);
  if (!dispatch) return true;
  const goal=String(dispatch.goal_id);
  const plan=current(db,goal);
  if (!plan || plan.id!==dispatch.plan_id || plan.goal_status!=='active' || goalLifecycleStatus(db,goal) ||
      plan.goal_version!==currentDefinition(db,goal)?.version || plan.progress==='returned') return false;
  const policy=db.prepare("SELECT id FROM biz_goal_context WHERE goal_id=? AND kind='policy' ORDER BY created_at DESC,rowid DESC LIMIT 1").get(goal);
  if (policy?.id!==plan.policy_id || !db.prepare(`SELECT 1 FROM biz_goal g,json_each(g.contexts_json) j
    JOIN biz_project p ON p.id=json_extract(j.value,'$.reference') WHERE g.id=? AND p.id=? AND p.owner=g.owner
    AND json_extract(j.value,'$.kind')='project' AND p.archived_at IS NULL`).get(goal,plan.project_id)) return false;
  try {
    if (employeeFor(db,plan.project_id)!==plan.employee_id) return false;
    const intent=(JSON.parse(plan.plan_json) as GoalPlan).intents.find(i=>i.key===dispatch.intent_key);
    if(!intent) return false;
    const worker=executor(db,plan.project_id,plan.employee_id,intent);
    if(!db.prepare('SELECT 1 FROM biz_assignment WHERE work_item_id=? AND employee_id=?').get(workId,worker.id)) return false;
  } catch (error) {
    if (error instanceof GoalError) return false;
    throw error;
  }
  const rule:AchievementRule=JSON.parse(plan.rule_json);
  return rule.windows.length===0 || rule.windows.some(w=>w.key===dispatch.period_key && w.start<=now && now<w.end);
}

function reconcile(db:DatabaseSync, active:ActivePlan, now:number) {
  const goal = active.goal_id;
  if (active.goal_status !== 'active' || goalLifecycleStatus(db,goal) || active.progress==='returned') return active.progress;
  if (active.goal_version !== currentDefinition(db,goal)?.version) return 'replan';
  const policy = db.prepare("SELECT id FROM biz_goal_context WHERE goal_id=? AND kind='policy' ORDER BY created_at DESC,rowid DESC LIMIT 1").get(goal);
  if (policy?.id !== active.policy_id) return 'policy_changed';
  if (!db.prepare(`SELECT 1 FROM biz_goal g,json_each(g.contexts_json) j WHERE g.id=?
    AND json_extract(j.value,'$.kind')='project' AND json_extract(j.value,'$.reference')=?`)
    .get(goal,active.project_id)) return 'replan';
  try {
    if (employeeFor(db,active.project_id) !== active.employee_id) return 'assignment_required';
    for (const item of (JSON.parse(active.plan_json) as GoalPlan).intents) executor(db,active.project_id,active.employee_id,item);
  } catch(error) {
    if (error instanceof GoalError) return 'assignment_required';
    throw error;
  }
  const plan:GoalPlan = JSON.parse(active.plan_json), rule:AchievementRule = JSON.parse(active.rule_json);
  let period = '';
  if (rule.windows.length) {
    if (extendDaily(rule,now)) {
      db.prepare('UPDATE biz_goal_plan SET rule_json=? WHERE id=?').run(JSON.stringify(rule),active.id);
    }
    const records = db.prepare(`SELECT period_key AS key,starts_at AS start,ends_at AS end,status
      FROM biz_goal_occurrence WHERE goal_id=? AND rule_key=?`).all(goal,rule.ruleKey) as Obligation[];
    const assessment = assessWindows(rule,records,now);
    for (const window of assessment.due) {
      if (window.status==='met') continue; // Existing evidence and completion timestamp are immutable.
      db.prepare(`INSERT INTO biz_goal_occurrence VALUES(?,?,?,?,?,?,?,NULL)
        ON CONFLICT(goal_id,rule_key,period_key) DO UPDATE SET status=excluded.status
        WHERE status<>excluded.status`).run(goal,active.goal_version,rule.ruleKey,window.key,window.start,window.end,window.status);
    }
    if (!assessment.current) return assessment.eligibleForReview ? 'review' :
      assessment.due.some(row => row.status==='unknown' || row.status==='missed') ? 'verify_period' :
      rule.ongoing && now>=rule.windows.at(-1)!.end ? 'replan' : 'waiting';
    period = assessment.current.key;
  }
  const compiled = compilePlan(plan);
  const receipts = db.prepare(`SELECT d.intent_key,d.contract_json,d.work_id,w.status,a.decided_at,a.decided_by,a.reason,
    (SELECT c.status FROM run_diagnosis c WHERE c.work_item_id=w.id ORDER BY c.created_at DESC LIMIT 1) AS execution_status,
    (SELECT c.result_json FROM run_diagnosis c WHERE c.work_item_id=w.id AND c.status='completed'
      ORDER BY c.created_at DESC LIMIT 1) AS report
    FROM biz_goal_dispatch d JOIN biz_work_item w ON w.id=d.work_id
    LEFT JOIN biz_acceptance a ON a.work_item_id=w.id AND a.subject_version=w.version AND a.verdict='accepted'
    WHERE d.goal_id=? AND d.rule_key=? AND d.period_key=?`).all(goal,rule.ruleKey,period);
  const contract = (intent:Intent) => canonicalize({goalVersion:active.goal_version,project:active.project_id,
    intent,checks:compiled.criteria.get(intent.key)});
  const accepted = new Set<string>();
  const decisions:Record<string,unknown>[]=[];
  for (const intent of plan.intents) {
    const receipt = receipts.find(row => row.intent_key===intent.key);
    const choice=priorChoice(db,goal,period,intent);
    if (!receipt && choice && plan.intents.length>1) {
      accepted.add(intent.key);
      decisions.push({...choice,intent:intent.key,feedback:feedback(db,String(choice.workId))});
      continue;
    }
    if (!receipt) continue;
    if (receipt.contract_json !== contract(intent)) return 'intent_conflict';
    if (receipt.status==='completed' && receipt.decided_at && receipt.report) {
      const result = JSON.parse(String(receipt.report));
      const valid = active.template_id==='development'
        ? evaluateGate(result.stage.major,{...result,requiresHumanAcceptance:false}).passed
        : verifiedOutput(compiled.criteria.get(intent.key)!,result);
      if (intent.decision && receipt.decided_by!==active.owner) return 'replan';
      if (intent.decision==='choose' && (!Array.isArray(result.choices) || !result.choices.includes(receipt.reason))) return 'replan';
      if (!valid && (active.template_id || receipt.decided_by!==active.owner || !result.recommendation?.trim())) return 'replan';
      accepted.add(intent.key);
    }
  }
  const state = compiled.evaluate(accepted);
  for (const intent of state.ready) {
    if (receipts.some(row => row.intent_key===intent.key)) continue;
    dispatch(db,active,plan,rule,period,intent,compiled.criteria.get(intent.key)!,contract(intent),
      [...decisions,...receipts.filter(row => accepted.has(String(row.intent_key))).map(row => ({
        workId:row.work_id,intent:row.intent_key,report:row.report,decision:row.reason,feedback:feedback(db,String(row.work_id))
      }))]);
  }
  const activeStages = new Set<string>();
  for (const intent of state.ready) {
    let key = intent.stage;
    while (key) {
      activeStages.add(key);
      key = plan.stages.find(row=>row.id===key)?.parent;
    }
  }
  for (const stage of plan.stages) {
    const status = state.complete.has('stage:'+stage.id) ? 'completed' :
      activeStages.has(stage.id) ? 'active' : 'pending';
    db.prepare('UPDATE biz_goal_plan_stage SET status=? WHERE plan_id=? AND stage_key=? AND status<>?')
      .run(status,active.id,stage.id,status);
  }
  if (period) {
    db.prepare(`UPDATE biz_goal_occurrence SET status=?,completed_at=?
      WHERE goal_id=? AND rule_key=? AND period_key=? AND status='due'`)
      .run('open',null,goal,rule.ruleKey,period);
    if (state.satisfied) {
      db.prepare("UPDATE biz_goal_occurrence SET status='met',completed_at=? WHERE goal_id=? AND rule_key=? AND period_key=?")
        .run(receipts.length ? Math.max(...receipts.map(row => Number(row.decided_at))) : now,goal,rule.ruleKey,period);
      return 'waiting';
    }
  }
  if (state.satisfied) return rule.ongoing ? 'replan' : 'review';
  if (!state.ready.length && plan.intents.some(item=>item.blockedReason)) return 'blocked';
  if (receipts.some(row => row.status==='awaiting_acceptance')) return 'attention';
  if (receipts.some(row => ['unknown','failed','cancelled'].includes(String(row.execution_status)))) return 'blocked';
  return 'executing';
}

function advancePlan(db:DatabaseSync,plan:ActivePlan) {
  const id=plan.goal_id;
  const status = reconcile(db,plan,Date.now());
  if (plan.progress !== status) {
    db.prepare('UPDATE biz_goal_plan SET progress=? WHERE id=?').run(status,plan.id);
    db.prepare("INSERT INTO log_audit(actor,action,target_kind,target_id,detail_json,occurred_at) VALUES('automation','goal.plan_progress','goal',?,?,?)")
      .run(id,JSON.stringify({planId:plan.id,from:plan.progress,status}),Date.now());
  }
}

// 验收和计划推进分事务。只有仍绑定在当前计划上的交付才可以触发复判。
export const goalReviewSubscriber:EventSubscriber = {
  id:'goal-review@1', types:['review.resolved'],
  consume(db,event) {
    const {receipt,revision,workItemId}=JSON.parse(event.payload_json);
    if (!workItemId) return;
    const row=db.prepare(`SELECT d.goal_id,d.plan_id FROM biz_goal_dispatch d
      JOIN biz_attention a ON a.work_item_id=d.work_id JOIN biz_work_item w ON w.id=d.work_id
      WHERE a.id=? AND a.response_acceptance_id=? AND a.delivery_snapshot_id=? AND a.status='Resolved'
      AND a.subject_version=? AND w.version=a.subject_version AND d.work_id=?`)
      .get(event.correlation_id,receipt,event.subject_id,revision,workItemId);
    if (!row) return;
    const plan=current(db,String(row.goal_id));
    if (plan && plan.id===row.plan_id) advancePlan(db,plan);
  }
};

export function tickPlans(db:DatabaseSync) {
  for (const row of db.prepare("SELECT goal_id FROM biz_goal_plan WHERE status='active'").all()) {
    const id = String(row.goal_id);
    let attemptedPlanId:string|undefined;
    try {
      transaction(db,()=>{
        const plan = current(db,id);
        if (!plan) return;
        attemptedPlanId=plan.id;
        advancePlan(db,plan);
      });
    } catch (error) {
      if (attemptedPlanId) db.prepare("UPDATE biz_goal_plan SET progress='blocked' WHERE id=? AND status='active' AND progress<>'blocked'").run(attemptedPlanId);
      console.error('目标计划推进失败',id,error instanceof Error ? error.name : 'unknown');
    }
  }
}
