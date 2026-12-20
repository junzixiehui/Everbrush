import { sourceOptions } from '../../../brush-engine/common/connector/index';
import type { DatabaseSync } from 'node:sqlite';
import type { GoalNode, GoalPanorama } from '../../../brush-api/goal/panorama';
import type { GoalPlan } from '../../../brush-domain/goal/plan';
import type { AchievementRule } from '../../../brush-domain/goal/achievement';
import { localProfile } from '../../../../shared/navigation.js';
import { currentDefinition } from '../../../brush-engine/business/goal/configuration';
import { readGoal } from '../../../brush-engine/business/goal/legacy';
import { priorChoice } from '../../../brush-engine/business/goal/progression';

type Detail = NonNullable<ReturnType<typeof readGoal>>;

function addNode(graph: GoalPanorama, node: GoalNode, parent = 'goal', dependencies: string[] = []) {
  graph.nodes.push(node);
  graph.edges.push({ from: parent, to: node.id, kind: 'contains' });
  for (const from of dependencies) graph.edges.push({ from, to: node.id, kind: 'depends' });
}

function planning(graph: GoalPanorama, detail: Detail, project: boolean) {
  const { assessment, outline, stageDraft } = detail;
  const answered = Boolean(assessment?.answers);
  const clarify = assessment?.result.status === 'clarify';
  const status = !assessment ? 'not_started' : assessment.result.status === 'verify' ? 'verify' : clarify ? (answered ? 'answered' : 'clarify')
    : answered ? 'confirmed' : 'review';
  graph.assessmentId = assessment?.assessmentId;
  graph.achievementMode = assessment?.result.achievementMode;
  const node: GoalNode = {
    id: 'assessment', kind: 'assessment', title: '目标研判', status,
    description: assessment?.result.conclusion, questions: assessment?.result.questions,
    factGaps: assessment?.result.factGaps,
    actions: !assessment || status === 'answered' || status === 'verify' ? ['assess'] :
      !answered && assessment.promptVersion === 4 ? ['answer-assessment'] : []
  };
  if (!outline && !answered && assessment?.promptVersion===4 && (status==='verify' || status==='review')) {
    node.actions?.push('acquire-context');
    node.sources=sourceOptions;
  }
  addNode(graph, node);
  graph.currentNodeIds = [node.id];
  graph.status = status;
  if (status !== 'confirmed' && !outline) return;

  const plan: GoalNode = {
    id: 'outline', kind: 'outline', title: '目标规划',
    status: !outline ? 'not_started' : outline.confirmed ? 'confirmed' : 'review',
    employeeName: outline?.employeeName,employeeId:outline?.employeeId,
    description: !project ? '请先将目标关联到一个执行项目。' : undefined,
    actions: !project ? [] : !outline ? ['plan-outline'] :
      !outline.confirmed ? ['confirm-outline'] : stageDraft ? [] : ['plan-stage']
  };
  addNode(graph, plan);
  graph.edges.push({ from: node.id, to: plan.id, kind: 'sequence' });
  graph.outlineId = outline?.id;
  graph.preview = Boolean(outline?.preview);
  graph.status = !outline ? 'awaiting_plan' : stageDraft ? 'work_preview' :
    outline.confirmed ? 'outline_confirmed' : 'outline_review';
  graph.currentNodeIds = [stageDraft ? 'preview:1' : plan.id];
  if (clarify) graph.currentNodeIds.unshift(node.id);
  if (!outline) return;
  if (stageDraft) {
    graph.draftId=stageDraft.threadId;
    const missing=stageDraft.items.filter((item:{method:string})=>item.method==='缺少能力')
      .map((item:{name:string;reason:string})=>item.name+'：'+item.reason).join('\n');
    const available=stageDraft.items.some((item:{method:string;dependencies:number[]})=>item.method!=='缺少能力' && !item.dependencies.length);
    const ready=!graph.preview && status==='confirmed' && available && Boolean(stageDraft.materialsHash);
    plan.actions=ready?['start-plan','plan-stage']:['plan-stage'];
    plan.status=ready?'awaiting_start':'preview';
    plan.description=graph.preview?'请先回到目标研判，回答尚未确认的问题。':
      missing?missing+'\n'+(ready?'可先启动不受影响的工作。':'请补齐能力后重新拆解。'):!ready?'请重新拆解工作，核对最新材料。':'确认启动后才会派工。';
    graph.currentNodeIds=[graph.preview?'assessment':plan.id];
  }
  // A preview never represents a dispatch, even if its outline was confirmed.
  for (const [index, stage] of outline.result.stages.entries()) {
    const id = 'preview:' + (index + 1);
    addNode(graph, { id, kind: 'stage', title: stage.name, description: stage.description,
      criteria: [stage.completion], status: 'preview' }, plan.id);
    if (index) graph.edges.push({ from: 'preview:' + index, to: id, kind: 'sequence' });
  }
  for (const item of stageDraft?.items ?? []) {
    addNode(graph, { id: 'draft:' + item.number, kind: 'work', title: item.name, status: item.method==='缺少能力'?'blocked':'preview',
      contextSource:item.method==='文档只读检索'?'document':item.method==='公开资料检索'?'research':undefined,
      description: [item.description,item.method,item.instruction,item.output].filter(Boolean).join('\n'), criteria: [item.acceptance], questions: item.questions },
    'preview:' + stageDraft.stage, item.dependencies.map((key: number) => 'draft:' + key));
  }
}

function execution(db: DatabaseSync, graph: GoalPanorama, detail: Detail) {
  const planRow = db.prepare(`SELECT p.*,a.employee_id,e.name FROM biz_goal_plan p JOIN biz_goal_assignment a ON a.id=p.assignment_id
    LEFT JOIN cfg_digital_employee e ON e.id=a.employee_id WHERE p.goal_id=? AND p.status IN ('active','closed')
    ORDER BY p.version DESC LIMIT 1`).get(graph.id);
  if (!planRow) return;
  const plan: GoalPlan = JSON.parse(String(planRow.plan_json));
  const rule: AchievementRule = JSON.parse(String(planRow.rule_json));
  if (planRow.goal_version !== graph.definitionVersion) {
    graph.status = 'replan';
    return;
  }
  graph.planId = String(planRow.id);
  graph.planVersion = Number(planRow.version);
  graph.status = String(planRow.progress);
  graph.nodes[0].employeeId = String(planRow.employee_id);
  graph.nodes[0].employeeName=String(planRow.name??planRow.employee_id);
  const statuses = new Map(db.prepare('SELECT stage_key,status FROM biz_goal_plan_stage WHERE plan_id=?')
    .all(planRow.id).map(row => [row.stage_key, String(row.status)]));
  for (const stage of plan.stages) {
    addNode(graph, { id: 'stage:' + stage.id, kind: 'stage', title: stage.name,
      status: statuses.get(stage.id) ?? 'pending', criteria: stage.exitCriteria },
    stage.parent ? 'stage:' + stage.parent : 'goal', stage.dependencies.map(key => 'stage:' + key));
  }

  const records = db.prepare(`SELECT d.intent_key,d.period_key,w.id,w.status,w.hold_reason,
    c.run_id,c.id AS case_id,c.status AS execution_status,c.error,t.id AS attention_id,
    json_extract(c.result_json,'$.reviewHistory') AS reviews,
    json_extract(c.result_json,'$.choices') AS choices, json_extract(c.result_json,'$.recommendation') AS report
    FROM biz_goal_dispatch d JOIN biz_work_item w ON w.id=d.work_id
    LEFT JOIN run_diagnosis c ON c.work_item_id=w.id
    LEFT JOIN biz_attention t ON t.work_item_id=w.id AND t.subject_version=w.version
      AND t.status='Pending' AND t.superseded_at IS NULL AND t.assignee_id=?
    WHERE d.goal_id=? AND d.rule_key=? AND json_extract(d.contract_json,'$.goalVersion')=?
    ORDER BY w.created_at,w.id`).all(localProfile.mis, graph.id, rule.ruleKey, graph.definitionVersion);
  const now = Date.now();
  const periods=db.prepare('SELECT period_key,status FROM biz_goal_occurrence WHERE goal_id=? AND rule_key=?').all(graph.id,rule.ruleKey);
  graph.periods=rule.windows.map(w=>({...w,status:String(periods.find(p=>p.period_key===w.key)?.status??'pending')}));
  graph.nextCheck=rule.windows.find(w=>w.start>now)?.start;
  const period = rule.windows.length ? rule.windows.filter(w=>w.start<=now).at(-1)?.key : '';
  const current = records.filter(row => row.period_key === period);
  const focus: string[] = [];
  const previousRuns=db.prepare(`SELECT d.intent_key,d.period_key,r.id,r.work_item_id,r.status,
       json_extract(s.manifest_json,'$.deliveryRetry.reason') AS reason
    FROM biz_goal_dispatch d JOIN run_execution r ON r.work_item_id=d.work_id
    JOIN run_diagnosis c ON c.work_item_id=d.work_id AND c.run_id<>r.id
    LEFT JOIN run_context_snapshot s ON s.work_item_id=d.work_id AND json_extract(s.manifest_json,'$.deliveryRetry.previousRunId')=r.id
    WHERE d.goal_id=? AND d.rule_key=? AND json_extract(d.contract_json,'$.goalVersion')=?
    AND r.parent_run_id IS NULL ORDER BY r.created_at,r.id`).all(graph.id,rule.ruleKey,graph.definitionVersion);
  for (const intent of plan.intents) {
    const record = current.find(row => row.intent_key === intent.key);
    const choice = !record && priorChoice(db,graph.id,period??'',intent);
    const employeeId = intent.employeeId ?? String(planRow.employee_id);
    const employeeName = String(db.prepare('SELECT name FROM cfg_digital_employee WHERE id=?').get(employeeId)?.name ?? employeeId);
    const worker = {employeeId,employeeName,skillId:intent.skillId,decision:intent.decision};
    const work: GoalNode = {
      id: 'work:' + intent.key, kind: 'work', title: intent.objective.split('\n')[0],
      status: record ? String(record.status) : choice?'completed':intent.blockedReason?'blocked':'pending', criteria: intent.criteria,
      workId: record ? String(record.id) : undefined, ...worker,
      description: choice ? '沿用本人已确认的选择：'+choice.decision : record?.hold_reason ? String(record.hold_reason) : intent.blockedReason ?? intent.objective.split('\n').slice(1).join('\n'),
      attentionIds: record?.attention_id ? [String(record.attention_id)] : [],
      evidenceIds: detail.candidates.filter(c => c.work_id === record?.id).map(c => String(c.artifact_id))
    };
    addNode(graph, work, intent.stage ? 'stage:' + intent.stage : 'goal', intent.dependencies.map(key => 'work:' + key));
    for (const row of previousRuns.filter(r=>r.intent_key===intent.key)) {
      addNode(graph,{id:'run:'+row.id,kind:'execution',title:'历史执行 · '+work.title,runId:String(row.id),
        status:String(row.status),workId:String(row.work_item_id),period:String(row.period_key),
        description:row.reason?'已重新安排。原因：'+row.reason:'已由新的执行接续。'},work.id);
    }
    if (record && record.status !== 'completed') focus.push(record.run_id?'run:'+record.run_id:work.id);
    for (const row of records.filter(r => r.intent_key === intent.key && r.case_id)) {
      const actionable=row===record && (!rule.windows.length || rule.windows.some(w=>w.key===period && now<w.end));
      const review=actionable && row.attention_id && row.status==='awaiting_acceptance';
      const reviewHistory=row.reviews?JSON.parse(String(row.reviews)):undefined;
      const needsRevision=intent.reviewSkillId && reviewHistory?.at(-1)?.verdict!=='pass';
      addNode(graph, { id: 'run:' + row.run_id, kind: 'execution', title: work.title,
        status: review?'awaiting_acceptance':String(row.execution_status), runId: String(row.run_id), workId: String(row.id),
        ...worker, reviewHistory,
        choices: review && row.choices ? JSON.parse(String(row.choices)) : undefined,
        caseId: String(row.case_id), period: String(row.period_key),
        attentionIds:review?[String(row.attention_id)]:[],criteria:intent.criteria,
        actions:review?(needsRevision?['return-delivery']:['accept','return-delivery']):actionable && row.execution_status==='failed'?['retry-execution']:[],
        description: /access token could not be refreshed/i.test(String(row.error))?
          '小刷子的 Codex 登录已失效，请重新登录后重试。':String(row.error || row.report || '') }, work.id);
    }
  }
  if (focus.length) graph.currentNodeIds = focus;
  if (graph.status === 'review') {
    addNode(graph, { id: 'review', kind: 'review', title: '目标验收', status: 'ready' });
    graph.currentNodeIds = ['review'];
  }
}

export function readGoalPanorama(db: DatabaseSync, id: string): GoalPanorama | null {
  const definition = currentDefinition(db, id);
  if (!definition || definition.ownerRef.id !== localProfile.mis) return null;
  const graph: GoalPanorama = {
    id, owner: definition.ownerRef.id, definitionVersion: definition.version,
    version: null, planVersion: null, status: definition.status, currentNodeIds: ['goal'],
    nodes: [{ id: 'goal', kind: 'goal', title: definition.title, status: definition.status,
      description: definition.objective, criteria: definition.acceptanceCriteria.map(c => c.requirement) }],
    edges: []
  };
  if (definition.status === 'draft') return graph;
  const detail = readGoal(db, id);
  if (!detail) return null;
  graph.version = Number(detail.goal.version);
  const lifecycle = String(detail.goal.lifecycle_status ?? detail.goal.status);
  graph.nodes[0].status = lifecycle;
  graph.nodes[0].evidenceIds = detail.evidence.filter(row => detail.conditions.some(c => c.id === row.criterion_id))
    .map(row => String(row.artifact_id));
  if (detail.progression || ['completed','terminated','cancelled'].includes(lifecycle)) execution(db, graph, detail);
  else if (lifecycle === 'active' || lifecycle === 'paused') planning(graph, detail,
    detail.context.filter(row=>row.kind==='project' && row.project_name).length===1);
  if (lifecycle !== 'active') {
    graph.status = lifecycle;
    for (const node of graph.nodes) node.actions = [];
    if (lifecycle === 'paused') graph.nodes[0].actions = ['resume'];
    graph.currentNodeIds = ['goal'];
    if (lifecycle === 'awaiting_acceptance' || lifecycle === 'completed') {
      const pending = db.prepare(`SELECT id FROM biz_attention WHERE goal_id=? AND subject_version=?
        AND status='Pending' AND superseded_at IS NULL AND assignee_id=?`).all(id, graph.version, graph.owner);
      if (!graph.nodes.some(node => node.id === 'review')) {
        addNode(graph, { id: 'review', kind: 'review', title: '目标验收', status: lifecycle });
      }
      const review = graph.nodes.find(node => node.id === 'review')!;
      review.status = lifecycle;
      review.attentionIds = pending.map(row => String(row.id));
      graph.currentNodeIds = [review.id];
    }
  }
  return graph;
}
