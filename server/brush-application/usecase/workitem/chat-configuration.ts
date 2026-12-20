import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {freezeWorkflow} from '../../../brush-engine/execution/workflow/freeze.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { hashText } from '../../../brush-infrastructure/observability/events.js';
import { writeSignal } from '../../../brush-engine/signal/ingress/legacy.js';
import { createStudioEntry, StudioError } from '../../../brush-adaptor/api/studio';
import { configurationReviewWorkflow, queueProjectDelegation } from '../../../brush-engine/execution/runtime/project-delegation.js';

const workflowId = 'chat-configuration-v1';
const configurationCaseId = '29879ef1-dfef-421e-885d-80f4e399a705';
const reviewEmployeeId = 'self-evolution';

function readWorkflowConfiguration(database: DatabaseSync, id: string) {
  const row = database.prepare(`SELECT name,revision,definition_json FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') WHERE id=?`).get(id);
  if (!row) throw new StudioError('工作流配置回读失败。');
  const { output, steps } = JSON.parse(String(row.definition_json));
  return { id, name: row.name, revision: row.revision, output, steps: steps.map((step: { label: string; agentVersionId?: string }) => ({
    label: step.label, agentVersionId: step.agentVersionId ?? null,
    agent: step.agentVersionId ? database.prepare(`SELECT display_name,revision FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') WHERE id=?`).get(step.agentVersionId) : null,
  })) };
}

function saveConfigurationReadback(database: DatabaseSync, runId: string, configuration: ReturnType<typeof readWorkflowConfiguration>) {
  const stepId = randomUUID();
  const now = Date.now();
  database.prepare(`INSERT OR IGNORE INTO run_workflow_step(id,run_id,step_key,status,executor_kind,executor_ref) VALUES (?,?,'read-configuration','succeeded','system','studio.read')`)
    .run(stepId, runId);
  if (database.prepare("SELECT 1 FROM run_workflow_step WHERE id=?").get(stepId)) {
    database.prepare(`INSERT INTO run_attempt(channel,id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at) VALUES('step',?,?,1,NULL,?,'system','studio.read',?,?)`)
      .run(randomUUID(), stepId, JSON.stringify(configuration), now, now);
  }
}

export function runConfigurationReviewPilot(database: DatabaseSync) {
  const original = database.prepare(`SELECT r.id, json_extract(a.result_json,'$.id') AS configurationId FROM run_diagnosis c
    JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id JOIN run_workflow_step s ON s.run_id=r.id JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') a ON a.step_id=s.id
    WHERE c.id=? AND r.workflow_version_id=? AND s.step_key='register-configuration'`).get(configurationCaseId, workflowId);
  if (original?.configurationId !== configurationReviewWorkflow) throw new StudioError('试点原始配置回执不匹配。');
  const config = readWorkflowConfiguration(database, configurationReviewWorkflow);
  if (config.steps.length !== 1 || !config.steps[0].agent) throw new StudioError('试点需要一条已登记 Agent 版本的步骤。');
  saveConfigurationReadback(database, String(original.id), config);
  const prior = database.prepare(`SELECT c.id AS caseId FROM run_diagnosis c JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id WHERE r.workflow_version_id=?`).get(configurationReviewWorkflow);
  if (prior) return { ...prior, reused: true };
  if (!database.prepare(`SELECT 1 FROM (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) WHERE project_id='ai-work-os' AND employee_id=?`).get(reviewEmployeeId)) {
    throw new StudioError('自进化员工未关联项目。');
  }
  database.prepare(`WITH input_row(employee_id,workflow_version_id) AS (VALUES (?,?))
UPDATE cfg_digital_employee SET workflow_version_ids=json_insert(workflow_version_ids,'$[#]',(SELECT workflow_version_id FROM input_row)) WHERE id=(SELECT employee_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) WHERE employee_id IS (SELECT employee_id FROM input_row) AND workflow_version_id IS (SELECT workflow_version_id FROM input_row))`).run(reviewEmployeeId, configurationReviewWorkflow);
  database.prepare("UPDATE cfg_digital_employee SET enabled=1 WHERE id=?").run(reviewEmployeeId);
  const caseId = randomUUID();
  const title = '试跑 · ' + config.name;
  const description = '只读核对以下从项目配置库回读的名称、版本、预期交付和关联 Agent。输出每项核对结果与所用证据：' + JSON.stringify(config);
  database.prepare(`INSERT INTO biz_work_item(id,project_id,title,purpose,scope,owner,status,created_at) VALUES (?,'ai-work-os',?,?,'configuration-review','local-user','pending',?)`)
    .run(caseId, title, description, Date.now());
  return queueProjectDelegation(database, caseId, 'ai-work-os', description, 'local-user', configurationReviewWorkflow, { configurationCaseId, configuration: config });
}

export function executeChatConfiguration(database: DatabaseSync, input: Record<string, unknown>) {
  const { requestId, projectId, kind, name } = input;
  if (input.confirmed !== true || typeof requestId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId)
    || typeof projectId !== 'string' || typeof name !== 'string' || !name.trim() || name.length > 120
    || (kind !== 'employee' && kind !== 'workflow' && kind !== 'agent') || input.id !== undefined) {
    throw new StudioError('请确认配置对象及所属项目后再创建。');
  }
  const snapshot = JSON.stringify({ kind, name, projectId, responsibility: input.responsibility, workflows: input.workflows,
    role: input.role, instructions: input.instructions, skills: input.skills, steps: input.steps, output: input.output });
  const previous = database.prepare(`SELECT context.manifest_json AS snapshot,attempt.result_json AS receipt FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) run
    JOIN run_context_snapshot context ON context.id=run.context_snapshot_id JOIN run_workflow_step step ON step.run_id=run.id
    JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') attempt ON attempt.step_id=step.id WHERE run.work_item_id=? AND run.workflow_version_id=?`).get(requestId, workflowId);
  if (previous) {
    if (previous.snapshot !== snapshot) throw new StudioError('该请求已确认其他配置。');
    return JSON.parse(String(previous.receipt));
  }
  if (!database.prepare("SELECT 1 FROM biz_project WHERE id=? AND owner='local-user' AND archived_at IS NULL").get(projectId)) {
    throw new StudioError('请选择可用项目。');
  }
  const employee = database.prepare(`SELECT e.id,e.name FROM cfg_digital_employee e JOIN (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) f ON f.employee_id=e.id
    WHERE e.id='work-manager' AND e.enabled=1 AND f.workflow_version_id=?`).get(workflowId);
  if (!employee) throw new StudioError('小刷子配置工作流不可用。');
  const existing = kind === 'employee' && input.workflows === undefined && typeof input.responsibility === 'string'
    ? database.prepare(`SELECT e.id FROM cfg_digital_employee e JOIN (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) p ON p.employee_id=e.id
      WHERE p.project_id=? AND e.name=? AND e.responsibility=? AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) f WHERE f.employee_id=e.id)
      AND (SELECT count(*) FROM (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) links WHERE links.employee_id=e.id)=1`).all(projectId, name.trim(), input.responsibility.trim()) : [];
  if (existing.length > 1) throw new StudioError('存在多个相同员工，请先核对配置。');
  const entry = existing.length ? { id: existing[0].id, kind } : createStudioEntry(database, {
    ...JSON.parse(snapshot), ...(kind === 'employee' ? { projects: [projectId] } : {}),
  });
  const table = kind === 'employee' ? 'cfg_digital_employee' : kind === 'workflow' ? '(SELECT workflow_id AS id FROM sys_object_version)' : '(SELECT agent_id AS id FROM sys_object_version)';
  if (!database.prepare(`SELECT 1 FROM ${table} WHERE id=?`).get(entry.id)) throw new StudioError('配置回读失败。');
  return recordConfiguration(database, { requestId, projectId, title: name.trim(), snapshot, employeeId: String(employee.id),
    receipt: { ...entry, reused: existing.length === 1, employee: employee.name } });
}

function recordConfiguration(database: DatabaseSync, input: {
  requestId: string; projectId: string; title: string; snapshot: string; employeeId: string;
  receipt: { id: unknown; kind: string; reused: boolean; employee: unknown };
}) {
  const { requestId, projectId, title, snapshot, employeeId } = input;
  const now = Date.now(), assignmentId = randomUUID(), contextId = randomUUID(), runId = randomUUID(), stepId = randomUUID();
  const receipt = { ...input.receipt, caseId: requestId, runId };
  const signalId = writeSignal(database, { sourceId: 'manual-delegation', messageId: requestId, sender: 'local-user', content: snapshot }).signalId;
  const description = (receipt.reused ? '回读已有配置' : '创建并回读配置') + ' · ' + title;
  database.prepare(`INSERT INTO biz_work_item(id,project_id,title,purpose,scope,owner,status,created_at) VALUES (?,?,?,?,?,'local-user','completed',?)`)
    .run(requestId, projectId, description, title, 'chat-configuration', now);
  database.prepare("INSERT INTO biz_assignment(id,work_item_id,employee_id,assigned_at) VALUES (?,?,?,?)").run(assignmentId, requestId, employeeId, now);
  database.prepare("INSERT INTO run_context_snapshot VALUES (?,?,?,?,?,?,?)").run(contextId, requestId, requestId, 1, snapshot, hashText(snapshot), now);
  writeRows(database, database.prepare(`INSERT INTO run_execution(id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,status,created_at) VALUES (?,?,?,?,?,'succeeded',?) RETURNING *`), [runId, requestId, workflowId, contextId, assignmentId, now], freezeWorkflow);
  database.prepare(`INSERT INTO run_workflow_step(id,run_id,step_key,status,executor_kind,executor_ref) VALUES (?,?,'register-configuration','succeeded','system','studio.register')`)
    .run(stepId, runId);
  database.prepare(`INSERT INTO run_attempt(channel,id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at) VALUES('step',?,?,1,NULL,?,'system','studio.register',?,?)`)
    .run(randomUUID(), stepId, JSON.stringify(receipt), now, Date.now());
  database.prepare(`INSERT INTO run_diagnosis (id,signal_id,work_item_id,run_id,evidence_json,status,result_json,error,created_at,finished_at) VALUES (?,?,?,?,'[]','completed',?,NULL,?,?)`)
    .run(requestId, signalId, requestId, runId, JSON.stringify({ summary: description, recommendation: '配置 ID：' + receipt.id + '。' }), now, Date.now());
  database.prepare(`WITH input_row(signal_id,work_item_id,reason,linked_by) AS (VALUES (?,?,?,?))
UPDATE biz_work_item SET signal_links_json=json_insert(signal_links_json,'$[#]',json_object('signal_id',(SELECT signal_id FROM input_row),'reason',(SELECT reason FROM input_row),'linked_by',(SELECT linked_by FROM input_row))) WHERE id=(SELECT work_item_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT json_extract(j.value,'$.signal_id') AS signal_id,o.id AS work_item_id,json_extract(j.value,'$.reason') AS reason,json_extract(j.value,'$.linked_by') AS linked_by FROM biz_work_item o,json_each(o.signal_links_json) j WHERE 1) WHERE signal_id IS (SELECT signal_id FROM input_row) AND work_item_id IS (SELECT work_item_id FROM input_row))`).run(signalId, requestId, description, 'local-user');
  database.prepare("UPDATE run_signal SET status='linked' WHERE id=?").run(signalId);
  if (receipt.kind === 'workflow') saveConfigurationReadback(database, runId, readWorkflowConfiguration(database, String(receipt.id)));
  return receipt;
}
