import { requestReview, resolveReview, supersedeReviews } from '../../common/attention/index';
import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {checkSnapshot} from '../../common/authorization-evidence/index';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { goalContextKinds } from '../../../../shared/goal-context';
import { currentDefinition } from './configuration';

const operator = 'local-user';
export class GoalError extends Error {}

const lifecycleStatus = `(SELECT CASE a.action WHEN 'goal.pause' THEN 'paused' WHEN 'goal.terminate' THEN 'terminated' END
  FROM log_audit a WHERE a.target_kind='goal' AND a.target_id=g.id
    AND a.action IN ('goal.pause','goal.resume','goal.terminate') ORDER BY a.sequence DESC LIMIT 1)`;

export function goalLifecycleStatus(database: DatabaseSync, id: string) {
  return database.prepare(`SELECT ${lifecycleStatus} AS lifecycle_status FROM biz_goal g WHERE g.id=?`).get(id)?.lifecycle_status;
}

const availableEvidence = `
 SELECT DISTINCT l.criterion_id,w.id AS work_id,w.title AS work_title,p.id AS artifact_id,
   p.kind,p.content_hash,a.delivery_snapshot_id AS source_snapshot,d.id AS case_id
 FROM (SELECT j.value AS criterion_id,o.id AS work_item_id FROM biz_work_item o,json_each(o.criterion_ids) j WHERE 1) l JOIN biz_criterion q ON q.id=l.criterion_id
 JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=l.work_item_id AND w.status='completed'
 JOIN biz_acceptance a ON a.work_item_id=w.id AND a.subject_version=w.version AND a.verdict='accepted'
 JOIN (SELECT o.id AS acceptance_id,j.value AS evidence_link_id FROM biz_acceptance o,json_each(o.evidence_ids) j WHERE 1) ae ON ae.acceptance_id=a.id
 JOIN biz_evidence source ON source.id=ae.evidence_link_id AND source.verdict='supports'
 JOIN biz_artifact p ON p.id=source.artifact_id
 LEFT JOIN run_diagnosis d ON d.work_item_id=w.id
 WHERE q.goal_id=?`;

const currentConditions = `SELECT c.* FROM biz_criterion c WHERE c.goal_id=? AND c.revision=(
 SELECT max(previous.revision) FROM biz_criterion previous WHERE previous.goal_id=c.goal_id AND previous.criterion_key=c.criterion_key)
 ORDER BY c.rowid`;

export function readGoals(database: DatabaseSync) {
  return {
    projects: database.prepare("SELECT id,name FROM biz_project ORDER BY name").all(),
    goals: database.prepare(`SELECT g.*, ${lifecycleStatus} AS lifecycle_status,
      max(coalesce((SELECT max(created_at) FROM biz_goal_context WHERE goal_id=g.id),0),
          coalesce((SELECT max(created_at) FROM biz_goal_progress WHERE goal_id=g.id),0),
          coalesce((SELECT max(occurred_at) FROM log_audit WHERE target_kind='goal' AND target_id=g.id),0),
          coalesce((SELECT max(coalesce(r.finished_at,r.created_at)) FROM biz_goal_dispatch d
            JOIN run_diagnosis r ON r.work_item_id=d.work_id WHERE d.goal_id=g.id),0),
          coalesce((SELECT max(created_at) FROM sys_object_version WHERE object_type='goal' AND object_id=g.id),0)
      ) AS execution_updated_at, (SELECT count(*) FROM biz_criterion c WHERE c.goal_id=g.id
      AND c.required=1 AND c.revision=(SELECT max(x.revision) FROM biz_criterion x WHERE x.goal_id=g.id AND x.criterion_key=c.criterion_key)) required
      FROM biz_goal g ORDER BY execution_updated_at DESC,g.rowid DESC`).all(),
    work: database.prepare(`SELECT w.id,w.title,w.status,w.project_id,p.name AS project_name
      FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w JOIN biz_project p ON p.id=w.project_id ORDER BY w.created_at DESC`).all(),
  };
}

function goalInputs(database: DatabaseSync, id: string) {
  const conditions = database.prepare(currentConditions).all(id);
  const links = database.prepare(`SELECT l.criterion_id,w.id AS work_id,w.title,w.project_id,w.status,p.name AS project_name,d.id AS case_id
    FROM (SELECT j.value AS criterion_id,o.id AS work_item_id FROM biz_work_item o,json_each(o.criterion_ids) j WHERE 1) l JOIN biz_criterion c ON c.id=l.criterion_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=l.work_item_id
    JOIN biz_project p ON p.id=w.project_id LEFT JOIN run_diagnosis d ON d.work_item_id=w.id
    WHERE c.goal_id=? ORDER BY w.created_at,w.id`).all(id);
  const candidates = database.prepare(availableEvidence).all(id);
  const evidence = database.prepare("SELECT e.* FROM biz_evidence e JOIN biz_criterion c ON c.id=e.criterion_id WHERE c.goal_id=? ORDER BY e.id").all(id);
  return { conditions, links, candidates, evidence };
}

export function readGoal(database: DatabaseSync, id: string) {
  const goal = database.prepare(`SELECT g.*, ${lifecycleStatus} AS lifecycle_status FROM biz_goal g WHERE id=?`).get(id);
  if (!goal) return null;
  const inputs = goalInputs(database, id);
  // Keep the work receipt separate from evidence for the whole goal.
  const versions = database.prepare(`SELECT d.work_id,d.period_key,a.decided_at,p.version AS plan_version,
      (p.status IN ('active','closed') AND p.goal_version=?) AS is_current
    FROM biz_goal_dispatch d JOIN biz_goal_plan p ON p.id=d.plan_id AND p.goal_id=d.goal_id
    JOIN biz_work_item w ON w.id=d.work_id AND w.status='completed'
    JOIN biz_acceptance a ON a.work_item_id=w.id AND a.subject_version=w.version AND a.verdict='accepted'
    WHERE d.goal_id=?
      AND (json_extract(d.contract_json,'$.intent.output')='document' OR
        (json_type(d.contract_json,'$.intent.output') IS NULL AND json_extract(d.contract_json,'$.intent.decision')='approve'))
    ORDER BY a.decided_at DESC,d.work_id`).all(currentDefinition(database,id)?.version ?? goal.version,id);
  const deliveries=versions.filter(row=>row.is_current);
  const previousDeliveries=versions.filter(row=>!row.is_current);
  const pendingDocuments=database.prepare(`SELECT d.period_key,c.run_id,json_extract(c.result_json,'$.recommendation') AS body,
      json_extract(c.result_json,'$.reviewHistory[#-1].verdict') AS verdict
    FROM biz_goal_dispatch d JOIN biz_goal_plan p ON p.id=d.plan_id AND p.goal_id=d.goal_id
    JOIN biz_work_item w ON w.id=d.work_id AND w.status='awaiting_acceptance'
    JOIN run_diagnosis c ON c.work_item_id=w.id AND c.status='completed'
    WHERE d.goal_id=? AND p.status='active' AND p.goal_version=? AND json_extract(d.contract_json,'$.intent.output')='document'
    ORDER BY c.finished_at DESC`).all(id,currentDefinition(database,id)?.version ?? goal.version);
  const history = database.prepare(`SELECT d.id,d.subject_version,d.created_at,d.manifest_json,a.verdict,a.decided_at,a.decided_by,a.reason,
    t.id AS attention_id,t.superseded_at FROM (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') d
    LEFT JOIN biz_acceptance a ON a.delivery_snapshot_id=d.id LEFT JOIN biz_attention t ON t.delivery_snapshot_id=d.id
    WHERE d.goal_id=? ORDER BY d.subject_version DESC`).all(id);
  const context = database.prepare(`SELECT r.kind,r.reference,r.label,p.name AS project_name
    FROM (SELECT o.id AS goal_id,json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.reference') AS reference,json_extract(j.value,'$.label') AS label FROM biz_goal o,json_each(o.contexts_json) j WHERE 1 AND json_extract(j.value,'$._type')='reference') r LEFT JOIN biz_project p ON r.kind='project' AND p.id=r.reference
    WHERE r.goal_id=? ORDER BY r.kind,r.reference`).all(id);
  const operations = database.prepare(`SELECT sequence,actor,action,detail_json,occurred_at FROM log_audit
    WHERE target_kind='goal' AND target_id=? ORDER BY sequence DESC`).all(id)
    .map(({ detail_json, ...row }) => ({ ...row, action: String(row.action), detail: JSON.parse(String(detail_json)) }));
  const executions = database.prepare(`SELECT c.id,c.signal_id,c.status,c.error,c.created_at,c.finished_at,w.status AS work_status,
    (SELECT name FROM biz_project WHERE id=w.project_id) AS project_name,
    (SELECT json_extract(snapshot_json,'$.name') FROM sys_object_version WHERE object_type='workflow' AND json_extract(snapshot_json,'$.id')=r.workflow_version_id) AS workflow_name,
    (SELECT agent_version_id FROM run_workflow_step WHERE run_id=r.id AND step_key='specialist' ORDER BY rowid DESC LIMIT 1) AS specialist_version,
    json_extract(c.result_json,'$.recommendation') IS NOT NULL AS has_report,
    coalesce(json_extract(c.result_json,'$.stage'),json_extract(s.manifest_json,'$.goalExecution.stage')) AS stage_json,
    CASE WHEN w.status='awaiting_acceptance' THEN
      (SELECT json_extract(detail_json,'$.proposal.stage') FROM log_audit WHERE target_kind='goal' AND action='goal.proposed'
        AND json_extract(detail_json,'$.caseId')=c.id ORDER BY sequence DESC LIMIT 1) END AS proposed_stage_json,
    (SELECT employee.name FROM biz_assignment assignment JOIN cfg_digital_employee employee
      ON employee.id=assignment.employee_id WHERE assignment.id=r.assignment_id) AS employee_name,
    json_extract(s.manifest_json,'$.goalExecution.version') AS version,
    json_type(s.manifest_json,'$.goalExecution.continuation')='object' AS continuation,
    EXISTS(SELECT 1 FROM log_audit l WHERE l.target_kind='goal' AND l.action='goal.clarification_reopened'
      AND l.target_id=json_extract(s.manifest_json,'$.goalExecution.id') AND json_extract(l.detail_json,'$.parent')=c.id) AS reopened,
    CASE WHEN json_type(s.manifest_json,'$.goalExecution.continuation')='object'
      THEN w.status='awaiting_acceptance' ELSE json_extract(s.manifest_json,'$.goalExecution.review') END AS review,
    json_extract(s.manifest_json,'$.goalExecution.fieldCheck') AS field_check
    FROM run_diagnosis c JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=c.work_item_id JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id
    JOIN run_context_snapshot s ON s.id=r.context_snapshot_id
    WHERE w.scope='goal-execution' AND json_extract(s.manifest_json,'$.goalExecution.id')=? ORDER BY c.created_at DESC`).all(id);
  const documents = database.prepare("SELECT source,content FROM biz_goal_context WHERE goal_id=? AND kind='document' ORDER BY created_at DESC").all(id);
  const active = database.prepare(`SELECT p.*,a.employee_id FROM biz_goal_plan p
    JOIN biz_goal_assignment a ON a.id=p.assignment_id WHERE p.goal_id=? AND p.status='active'`).get(id);
  const progression = active ? { ...active, version:Number(active.version), plan:JSON.parse(String(active.plan_json)), rule:JSON.parse(String(active.rule_json)),
    stages:database.prepare('SELECT stage_key,status FROM biz_goal_plan_stage WHERE plan_id=?').all(active.id),
    periods:database.prepare('SELECT * FROM biz_goal_occurrence WHERE goal_id=? ORDER BY starts_at DESC').all(id),
    work:database.prepare('SELECT * FROM biz_goal_dispatch WHERE goal_id=?').all(id) } : null;
  const row=database.prepare(`SELECT a.extensions_json AS assessment,b.extensions_json AS answers
    FROM biz_goal_context a LEFT JOIN biz_goal_context b ON b.goal_id=a.goal_id AND b.goal_version=a.goal_version
      AND json_extract(b.extensions_json,'$.type')='goal.answers'
      AND json_extract(b.extensions_json,'$.assessmentId')=json_extract(a.extensions_json,'$.assessmentId')
    WHERE a.goal_id=? AND json_extract(a.extensions_json,'$.type')='goal.assessment'
      AND a.goal_version=(SELECT json_extract(json_extract(snapshot_json,'$.snapshot_json'),'$.version')
       FROM sys_object_version WHERE object_type='goal' AND object_id=? ORDER BY version DESC LIMIT 1)
    ORDER BY a.created_at DESC,a.rowid DESC LIMIT 1`).get(id,id);
  const saved=row?.answers ? JSON.parse(String(row.answers)) : null;
  const assessment=row ? {...JSON.parse(String(row.assessment)),answers:saved?.entries ?? null,match:saved?.match} : null;
  if (assessment?.acquisition && !assessment.acquisition.sources) {
    assessment.acquisition.sources=database.prepare(`SELECT json_extract(extensions_json,'$.ref') AS ref,
      substr(content,1,instr(content,char(10))-1) AS title,source AS url FROM biz_goal_context
      WHERE goal_id=? AND json_extract(extensions_json,'$.acquiredFor')=? ORDER BY rowid`).all(id,assessment.assessmentId);
  }
  const draft=assessment && database.prepare(`SELECT extensions_json FROM biz_goal_context WHERE goal_id=?
    AND json_extract(extensions_json,'$.type')='goal.outline' AND json_extract(extensions_json,'$.assessmentId')=?
    ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(id,assessment.assessmentId);
  const candidate=assessment && database.prepare(`SELECT detail_json FROM log_audit WHERE target_kind='goal'
    AND target_id=? AND action='goal.outline_preview' AND json_extract(detail_json,'$.assessmentId')=?
    ORDER BY sequence DESC LIMIT 1`).get(id,assessment.assessmentId);
  const pending=candidate && JSON.parse(String(candidate.detail_json));
  const confirmed=draft && JSON.parse(String(draft.extensions_json));
  const outline=pending && pending.id!==confirmed?.id ? pending : confirmed ?? null;
  const draftRow=outline?.confirmed && database.prepare(`SELECT extensions_json FROM biz_goal_context
    WHERE goal_id=? AND json_extract(extensions_json,'$.type')='goal.stageDraft'
    AND json_extract(extensions_json,'$.outlineId')=? ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(id,outline.id);
  const stageDraft=draftRow?JSON.parse(String(draftRow.extensions_json)):null;
  return { goal, ...inputs, deliveries, previousDeliveries, pendingDocuments, history, context, operations, executions, documents, progression, assessment, outline,stageDraft };
}


function optionalText(input: Record<string, unknown>, key: string, max: number) {
  if (input[key] === undefined || input[key] === '') return null;
  return text(input, key, max);
}

export function readGoalArtifact(database: DatabaseSync, goalId: string, artifactId: string) {
  const available = database.prepare(availableEvidence).all(goalId).some(row => row.artifact_id === artifactId);
  const submitted = database.prepare(`SELECT 1 FROM (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') d,json_each(d.manifest_json,'$.evidence') item
    WHERE d.goal_id=? AND json_extract(item.value,'$.artifact_id')=? LIMIT 1`).get(goalId, artifactId);
  if (!available && !submitted) return null;
  return database.prepare(`SELECT a.id,a.kind,a.content_hash,p.content FROM biz_artifact a
    JOIN log_payload p ON a.storage_key='sqlite:log_payloads/'||p.id WHERE a.id=?`).get(artifactId) ?? null;
}

function text(input: Record<string, unknown>, key: string, max: number) {
  const value = input[key];
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new GoalError('请检查表单中的必填内容和长度。');
  return value.trim();
}

function updateGoalContext(database: DatabaseSync, id: string, action: string, input: Record<string, unknown>) {
  const kind = text(input, 'kind', 20);
  const reference = text(input, 'reference', 1000);
  if (!Object.hasOwn(goalContextKinds, kind)) throw new GoalError('请选择有效的来源类型。');
  if (action === 'context-remove') {
    database.prepare(`UPDATE biz_goal SET contexts_json=(SELECT json_group_array(json(value)) FROM json_each(contexts_json)
      WHERE NOT (json_extract(value,'$._type') IS 'reference' AND json_extract(value,'$.kind') IS ? AND json_extract(value,'$.reference') IS ?)) WHERE id=?`)
      .run(kind,reference,id);
    return { id };
  }
  const valid = {
    project: () => Boolean(database.prepare("SELECT 1 FROM biz_project WHERE id=?").get(reference)),
    issueTracker: () => /^\d+\/\d+$/.test(reference),
    group: () => /^\d+$/.test(reference),
    branch: () => /^[^\s#]+#[^\s#]+$/.test(reference),
    document: () => /^https?:\/\/\S+$/i.test(reference) && URL.canParse(reference),
  };
  if (!valid[kind as keyof typeof valid]()) throw new GoalError('来源内容不符合所选类型的格式。');
  const label = optionalText(input, 'label', 120);
  if (['issueTracker', 'group', 'document'].includes(kind) && !label) throw new GoalError('请填写来源名称。');
  if (database.prepare(`SELECT 1 FROM (SELECT o.id AS goal_id,json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.reference') AS reference,json_extract(j.value,'$.label') AS label FROM biz_goal o,json_each(o.contexts_json) j WHERE 1 AND json_extract(j.value,'$._type')='reference') WHERE goal_id=? AND kind=? AND reference=?`).get(id,kind,reference)) {
    database.prepare(`UPDATE biz_goal SET contexts_json=json_set(contexts_json,'$['||(SELECT key FROM json_each(contexts_json)
      WHERE json_extract(value,'$._type')='reference' AND json_extract(value,'$.kind')=? AND json_extract(value,'$.reference')=? LIMIT 1)||'].label',?) WHERE id=?`)
      .run(kind,reference,label,id);
  } else database.prepare(`WITH input_row(goal_id,kind,reference,label) AS (VALUES (?,?,?,?))
UPDATE biz_goal SET contexts_json=json_insert(contexts_json,'$[#]',json_object('_type','reference','kind',(SELECT kind FROM input_row),'reference',(SELECT reference FROM input_row),'label',(SELECT label FROM input_row))) WHERE id=(SELECT goal_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS goal_id,json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.reference') AS reference,json_extract(j.value,'$.label') AS label FROM biz_goal o,json_each(o.contexts_json) j WHERE 1 AND json_extract(j.value,'$._type')='reference') WHERE goal_id IS (SELECT goal_id FROM input_row) AND kind IS (SELECT kind FROM input_row) AND reference IS (SELECT reference FROM input_row))`).run(id,kind,reference,label);
  return { id };
}

function reopen(database: DatabaseSync, id: string) {
  supersedeReviews(database,{goalId:id});
  database.prepare("UPDATE biz_goal SET version=version+1,status='active' WHERE id=?").run(id);
}

function saveGoal(database: DatabaseSync, input: Record<string, unknown>, id: string | null) {
  const title = text(input, 'title', 60);
  const date = input.deadline;
  const deadline = date === '' || date === undefined ? null :
    typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date + 'T00:00:00+08:00') : NaN;
  if (deadline !== null && (!Number.isFinite(deadline) ||
      new Date(deadline + 8 * 3600000).toISOString().slice(0, 10) !== date)) throw new GoalError('请填写有效的目标期限。');
  if (id) {
    database.prepare("UPDATE biz_goal SET title=?,deadline=? WHERE id=?").run(title, deadline, id);
    reopen(database, id);
    return { id };
  }
  const newId = randomUUID();
  database.prepare("INSERT INTO biz_goal(id,title,owner,deadline,version,status) VALUES (?,?,?,?,1,'active')").run(newId, title, operator, deadline);
  return { id: newId };
}

function saveGoalDetails(database: DatabaseSync, id: string, input: Record<string, unknown>) {
  database.prepare("UPDATE biz_goal SET business_owner=?,product_owner=?,upstream_dependencies=? WHERE id=?").run(
    optionalText(input, 'businessOwner', 120), optionalText(input, 'productOwner', 120),
    optionalText(input, 'upstreamDependencies', 2000), id);
  return { id };
}

function updateCondition(database: DatabaseSync, id: string, input: Record<string, unknown>) {
  const previousId = input.criterionId;
  const previous = database.prepare(currentConditions).all(id).find(row => row.id === previousId);
  if (previousId && !previous) throw new GoalError('完成条件已更新。');
  const conditionId = randomUUID();
  database.prepare("INSERT INTO biz_criterion VALUES (?,?,NULL,?,?,?,?,?)").run(conditionId, id, previous?.criterion_key ?? conditionId,
    Number(previous?.revision ?? 0) + 1, text(input, 'requirement', 500), text(input, 'verification', 500), input.required === false ? 0 : 1);
  if (previous) database.prepare(`UPDATE biz_work_item SET criterion_ids=json_insert(criterion_ids,'$[#]',?)
    WHERE EXISTS(SELECT 1 FROM json_each(criterion_ids) WHERE value=?)
    AND NOT EXISTS(SELECT 1 FROM json_each(criterion_ids) WHERE value=?)`).run(conditionId, previous.id, conditionId);
}

function manifest(database: DatabaseSync, id: string) {
  const { conditions, evidence, candidates, links } = goalInputs(database, id);
  const valid = evidence.flatMap(record => {
    if (!conditions.some(condition => condition.id === record.criterion_id)) return [];
    const source = candidates.find(item => item.criterion_id === record.criterion_id && item.artifact_id === record.artifact_id);
    return source ? [{ ...record, ...source }] : [];
  });
  if (!conditions.some(condition => condition.required) || conditions.some(condition => condition.required && (
    !valid.some(item => item.criterion_id === condition.id && item.verdict === 'supports') ||
     valid.some(item => item.criterion_id === condition.id && item.verdict === 'contradicts')))) {
    throw new GoalError('先为所有必需条件关联有效支持证据，并处理相互冲突的证据。');
  }
  const goal = database.prepare("SELECT id,title,owner,deadline FROM biz_goal WHERE id=?").get(id);
  return { goal, conditions, evidence: valid, links: links.filter(link => conditions.some(condition => condition.id === link.criterion_id)) };
}

// Only promote a single unambiguous content delivery. The goal remains a separate human decision.
export function submitAcceptedContent(database: DatabaseSync, runId: string) {
  const source = database.prepare(`SELECT g.id,g.version,w.id AS workId FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r
    JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=r.work_item_id JOIN biz_assignment a ON a.id=r.assignment_id
    JOIN run_context_snapshot s ON s.id=r.context_snapshot_id
    JOIN biz_goal g ON g.id=json_extract(s.manifest_json,'$.goalId')
    JOIN (SELECT o.id AS goal_id,json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.reference') AS reference,json_extract(j.value,'$.label') AS label FROM biz_goal o,json_each(o.contexts_json) j WHERE 1 AND json_extract(j.value,'$._type')='reference') p ON p.goal_id=g.id AND p.kind='project' AND p.reference=w.project_id
    WHERE r.id=? AND EXISTS (SELECT 1 FROM biz_project WHERE id=w.project_id AND json_extract(rules_json,'$.defaultEmployeeId')=a.employee_id) AND w.status='completed'
    AND NOT EXISTS(SELECT 1 FROM biz_goal_plan p WHERE p.goal_id=g.id)
    AND json_extract(s.manifest_json,'$.project.contentOwner.id')=a.employee_id
    AND g.owner=w.owner AND g.status='active'
    AND NOT EXISTS(SELECT 1 FROM log_audit e WHERE e.target_kind='goal' AND e.target_id=g.id
      AND e.occurred_at>r.created_at AND e.action NOT IN ('goal.link'))`).get(runId);
  if (!source || goalLifecycleStatus(database,String(source.id)) === 'paused') return;
  const id = String(source.id);
  const {conditions,links,candidates,evidence} = goalInputs(database,id);
  if (conditions.length !== 1 || !conditions[0].required) return;
  const current = conditions[0].id;
  const related = links.filter(link => link.criterion_id === current);
  const files = candidates.filter(item => item.criterion_id === current && item.work_id === source.workId);
  if (related.length !== 1 || related[0].work_id !== source.workId || files.length !== 1 ||
      evidence.some(entry => entry.criterion_id === current)) return;
  recordEvidence(database,id,String(current),{artifactId:files[0].artifact_id,verdict:'supports',
    explanation:'项目交付已验收，自动关联该次交付凭证。目标结果仍需单独确认。'});
  submitGoal(database,id,Number(source.version)+1);
  database.prepare(`INSERT INTO log_audit(actor,action,target_kind,target_id,detail_json,occurred_at)
    VALUES ('application','goal.content_submitted','goal',?,?,?)`).run(id,JSON.stringify({runId,workId:source.workId,artifactId:files[0].artifact_id}),Date.now());
}

function submitGoal(database: DatabaseSync, id: string, version: number) {
  if (database.prepare("SELECT 1 FROM biz_goal_plan WHERE goal_id=? AND status='active' AND progress<>'review'").get(id)) {
    throw new GoalError('推进计划尚未满足整体送验条件。');
  }
  const delivery = JSON.stringify(manifest(database, id));
  const prior = database.prepare(`SELECT d.id,d.manifest_json,t.id AS attention_id FROM biz_attention t
    JOIN (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') d ON d.id=t.delivery_snapshot_id
    WHERE t.goal_id=? AND t.subject_version=? AND t.status='Pending' AND t.superseded_at IS NULL`).get(id, version);
  if (prior?.manifest_json === delivery) return { id };
  reopen(database, id);
  const snapshotId = randomUUID(), attentionId = randomUUID(), now = Date.now();
  database.prepare(`INSERT INTO biz_submission(channel,id,work_item_id,goal_id,subject_version,manifest_json,created_at) VALUES('snapshot',?,NULL,?,?,?,?)`).run(snapshotId, id, version + 1, delivery, now);
  requestReview(database,{id:attentionId,goalId:id,version:version+1,assignee:operator,now,snapshotId});
  database.prepare("UPDATE biz_goal SET status='awaiting_acceptance' WHERE id=?").run(id);
  return { id };
}

function confirmGoal(database: DatabaseSync, id: string, version: number, input: Record<string, unknown>) {
  if (typeof input.accepted !== 'boolean') throw new GoalError('请选择确认或退回。');
  const snapshotId = text(input, 'snapshotId', 120);
  const pending = database.prepare(`SELECT d.manifest_json,t.id,t.status,t.response_acceptance_id FROM biz_attention t
    JOIN (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') d ON d.id=t.delivery_snapshot_id WHERE t.goal_id=? AND t.subject_version=?
    AND t.delivery_snapshot_id=? AND t.assignee_id=? AND t.superseded_at IS NULL`).get(id, version, snapshotId, operator);
  if (!pending) throw new GoalError('目标交付已更新，请重新查看。');
  if (pending.status === 'Resolved') return { id };
  const delivery = manifest(database, id);
  if (pending.manifest_json !== JSON.stringify(delivery)) throw new GoalError('证据或关联事项已变化，请重新提交目标。');
  const acceptanceId = randomUUID(), now = Date.now(), accepted = input.accepted === true;
  const reason = accepted ? '确认目标交付快照' : text(input, 'reason', 500);
  writeRows(database, database.prepare(`INSERT INTO biz_acceptance(id,goal_id,subject_version,verdict,decided_by,reason,decided_at,delivery_snapshot_id)
    VALUES (?,?,?,?,?,?,?,?) RETURNING *`), [acceptanceId, id, version, accepted ? 'accepted' : 'rejected', operator, reason, now, snapshotId], checkSnapshot);
  const link = database.prepare(`WITH input_row(acceptance_id,evidence_link_id) AS (VALUES (?,?))
UPDATE biz_acceptance SET evidence_ids=json_insert(evidence_ids,'$[#]',(SELECT evidence_link_id FROM input_row)) WHERE id=(SELECT acceptance_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS acceptance_id,j.value AS evidence_link_id FROM biz_acceptance o,json_each(o.evidence_ids) j WHERE 1) WHERE acceptance_id IS (SELECT acceptance_id FROM input_row) AND evidence_link_id IS (SELECT evidence_link_id FROM input_row))`);
  for (const evidence of delivery.evidence) link.run(acceptanceId, evidence.id);
  resolveReview(database,String(pending.id),acceptanceId,now);
  if (accepted) {
    database.prepare("UPDATE biz_goal SET status='completed' WHERE id=?").run(id);
    closePlan(database,id);
  } else {
    reopen(database, id);
    database.prepare("UPDATE biz_goal_plan SET progress='returned' WHERE goal_id=? AND status='active'").run(id);
  }
  return { id };
}

function linkWork(database: DatabaseSync, id: string, conditionId: string, input: Record<string, unknown>) {
  const workId = text(input, 'workId', 120);
  if (!database.prepare(`SELECT 1 FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) WHERE id=?`).get(workId)) throw new GoalError('关联事项不存在。');
  database.prepare(`WITH input_row(criterion_id,work_item_id) AS (VALUES (?,?))
UPDATE biz_work_item SET criterion_ids=json_insert(criterion_ids,'$[#]',(SELECT criterion_id FROM input_row)) WHERE id=(SELECT work_item_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT j.value AS criterion_id,o.id AS work_item_id FROM biz_work_item o,json_each(o.criterion_ids) j WHERE 1) WHERE criterion_id IS (SELECT criterion_id FROM input_row) AND work_item_id IS (SELECT work_item_id FROM input_row))`).run(conditionId, workId);
  reopen(database, id);
}

function recordEvidence(database: DatabaseSync, id: string, conditionId: string, input: Record<string, unknown>) {
  const artifactId = text(input, 'artifactId', 120);
  const verdict = text(input, 'verdict', 20);
  if (!['supports', 'contradicts', 'insufficient'].includes(verdict)) throw new GoalError('请选择证据结论。');
  if (!database.prepare(availableEvidence).all(id).some(row => row.criterion_id === conditionId && row.artifact_id === artifactId)) {
    throw new GoalError('证据须来自对应条件已关联事项的当前验收版本。');
  }
  database.prepare(`INSERT INTO biz_evidence VALUES (?,?,?,?,?,?)
    ON CONFLICT(criterion_id,artifact_id) DO UPDATE SET explanation=excluded.explanation,verdict=excluded.verdict,created_at=excluded.created_at`)
    .run(randomUUID(), conditionId, artifactId, text(input, 'explanation', 500), verdict, Date.now());
  reopen(database, id);
}

function closePlan(database:DatabaseSync,id:string) {
  database.prepare("UPDATE biz_goal_plan SET status='closed' WHERE goal_id=? AND status='active'").run(id);
  database.prepare("UPDATE biz_goal_assignment SET ended_at=? WHERE goal_id=? AND ended_at IS NULL").run(Date.now(),id);
}

export function applyGoalCommand(database: DatabaseSync, input: Record<string, unknown>): {
  id: string; operation?: { version: number; reason?: string };
} {
  const action = text(input, 'action', 30);
  if (action === 'create') return saveGoal(database, input, null);
  const id = text(input, 'id', 120);
  const goal = database.prepare("SELECT id,owner,version,status FROM biz_goal WHERE id=?").get(id);
  if (!goal || goal.owner !== operator) throw new GoalError('目标不存在或当前用户无法维护。');
  const version = Number(goal.version);
  if (input.version !== version || goal.status === 'cancelled') throw new GoalError('目标状态已更新，请刷新后重试。');
  const paused = goalLifecycleStatus(database, id) === 'paused';
  if (action === 'pause' || action === 'resume' || action === 'terminate') {
    if (action === 'terminate') {
      if (!['active', 'awaiting_acceptance'].includes(String(goal.status))) throw new GoalError('当前状态无法终止。');
      const reason = text(input, 'reason', 500);
      database.prepare("UPDATE biz_goal SET status='cancelled',version=version+1 WHERE id=?").run(id);
      closePlan(database,id);
      supersedeReviews(database,{goalId:id});
      return { id, operation: { version: version + 1, reason } };
    }
    if (goal.status !== 'active' || (action === 'pause' ? paused : !paused)) throw new GoalError('目标状态已更新，请刷新后重试。');
    return { id, operation: { version } };
  }
  if (paused) throw new GoalError('目标已暂停，请在恢复后继续。');
  if ((action === 'edit' || action === 'condition') &&
      database.prepare("SELECT 1 FROM sys_object_version WHERE object_type='goal' AND object_id=?").get(id)) {
    throw new GoalError('请通过调整目标统一更新目标和验收标准。');
  }
  if (action === 'edit') return saveGoal(database, input, id);
  if (action === 'details') return saveGoalDetails(database, id, input);
  if (action === 'context-add' || action === 'context-remove') return updateGoalContext(database, id, action, input);
  if (action === 'submit' && goal.status !== 'completed') return submitGoal(database, id, version);
  if (action === 'confirm') return confirmGoal(database, id, version, input);
  if (action === 'condition') {
    updateCondition(database, id, input);
    reopen(database, id);
    return { id };
  }
  const conditionId = text(input, 'criterionId', 120);
  if (!database.prepare(currentConditions).all(id).some(row => row.id === conditionId)) throw new GoalError('完成条件不存在或已更新。');
  if (action === 'link') linkWork(database, id, conditionId, input);
  else if (action === 'evidence') recordEvidence(database, id, conditionId, input);
  else throw new GoalError('目标操作无效。');
  return { id };
}
