import { matchEmployees } from '../../common/employee-matching/index';
import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {freezeWorkflow} from '../workflow/freeze.js';
import { randomUUID } from 'node:crypto';
import { hashText } from '../../../brush-infrastructure/observability/events.js';
import { writeSignal } from '../../signal/ingress/legacy.js';
import { projectDirectoryQuery, verifyProjectDirectory } from '../../../brush-infrastructure/outadaptor/context/project-directory.js';
export const projectDelegationWorkflow = 'project-delegation-v1';
export const inboxTodoWorkflow = 'inbox-todo-v2';
export const meetingWorkflow = 'meeting-v2';
export const meetingReviewWorkflow = 'meeting-review-v1';
export const requirementDocumentWorkflow = 'delivery-document-v1';
export const configurationReviewWorkflow = '7dc8f079-18b5-4868-9a65-8ae20fbd4f11-v1';
export const isW10ReplyWorkflow = workflow => workflow === 'support-reply-v1';
export const isReadOnlyDelegation = workflow => isW10ReplyWorkflow(workflow)
  || [projectDelegationWorkflow, inboxTodoWorkflow, meetingWorkflow, meetingReviewWorkflow, requirementDocumentWorkflow,
    configurationReviewWorkflow].includes(workflow);

/** @param {string | null} [scheduledSignalId] */
export function queueProjectDelegation(database, workId, projectId, description, owner, workflow = projectDelegationWorkflow, inputs = {}, webhookOrigin = null, scheduledSignalId = null) {
  const project = database.prepare("SELECT name,purpose FROM biz_project WHERE id=?").get(projectId);
  const resource = database.prepare(projectDirectoryQuery).get(projectId);
  const projectDirectory = verifyProjectDirectory(resource?.local_path);
  const defaultEmployeeId = workflow === projectDelegationWorkflow && !webhookOrigin && !scheduledSignalId &&
    database.prepare("SELECT json_extract(rules_json,'$.defaultEmployeeId') AS employee FROM biz_project WHERE id=?").get(projectId)?.employee;
  const improvement = workflow === projectDelegationWorkflow && projectId === 'ai-work-os' && !webhookOrigin && !scheduledSignalId
    ? inputs.evolutionTask : undefined;
  const assigned = inputs.goalExecution?.progression?.assignee;
  if (assigned && (typeof assigned.id !== 'string' || !assigned.id.trim())) throw Error('指定员工无效。');
  const employee = assigned ? matchEmployees(database,{requested:assigned.id})[0]
    : improvement ? database.prepare(`SELECT e.id FROM (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) p JOIN cfg_digital_employee e ON e.id=p.employee_id AND e.retired_at IS NULL
    WHERE p.project_id=? AND e.id=? AND e.enabled=1 AND e.id IN ('self-evolution','product-evolution')`).get(projectId,improvement.employee.id)
    : defaultEmployeeId ? database.prepare(`SELECT e.id,e.name,e.responsibility FROM (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) p
    JOIN cfg_digital_employee e ON e.id=p.employee_id WHERE p.project_id=? AND e.id=? AND e.enabled=1 AND e.retired_at IS NULL`).get(projectId,defaultEmployeeId)
    : matchEmployees(database,{workflow})[0];
  if (!employee) throw new Error(defaultEmployeeId ? '项目默认员工已停用或未绑定该项目，请恢复后重试。' : '工作流的执行员工未启用');
  if (defaultEmployeeId && !assigned) project.contentOwner = employee;
  const signalId = scheduledSignalId ?? webhookOrigin?.signalId ?? writeSignal(database, { sourceId: 'manual-delegation', messageId: workId, sender: owner, content: description }).signalId;
  const now = Date.now(), assignmentId = webhookOrigin?.assignmentId ?? randomUUID(), runId = randomUUID(), contextId = randomUUID();
  const context = JSON.stringify({ projectId, project, description, projectDirectory, resourceId: resource.id, ...inputs,
    ...(webhookOrigin ? { origin: workflow === inboxTodoWorkflow ? 'inbox-todo' : 'webhook' } : {}) });
  database.prepare("INSERT INTO run_context_snapshot VALUES (?,?,?,?,?,?,?)").run(contextId, workId, workId, 1, context, hashText(context), now);
  if (!webhookOrigin) {
    database.prepare("INSERT INTO biz_assignment (id,work_item_id,employee_id,assigned_at) VALUES (?,?,?,?)").run(assignmentId, workId, employee.id, now);
  }
  writeRows(database, database.prepare(`INSERT INTO run_execution(id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,status,created_at)
    VALUES (?,?,?,?,?,'queued',?) RETURNING *`), [runId, workId, workflow, contextId, assignmentId, now], freezeWorkflow);
  if (isReadOnlyDelegation(workflow)) {
    const definition = database.prepare(`SELECT definition_json FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') WHERE id=?`).get(workflow);
    const steps = JSON.parse(definition.definition_json).steps;
    const agent = steps[0].agentVersionId;
    database.prepare(`INSERT INTO run_workflow_step(id,run_id,step_key,agent_version_id,status,executor_kind) VALUES (?,?,'specialist',?,'pending','agent')`)
      .run(workId + ':specialist', runId, agent);
  }
  if (workflow === meetingWorkflow) {
    database.prepare(`INSERT INTO run_workflow_step(id,run_id,step_key,status,executor_kind,executor_ref) VALUES (?,?,'meeting-archive','pending','tool','webhook-meeting-archive')`)
      .run(workId + ':meeting-archive', runId);
  }
  if (!webhookOrigin) {
    const reason = improvement ? '进化问题交由' + improvement.employee.name + '负责' : scheduledSignalId ? '按用户启用的时间表启动所选工作流' : '由用户在页面明确选择项目 ' + project.name + '，直接启动项目交办';
    database.prepare("INSERT INTO run_assessment VALUES (?,?,NULL,?,?,NULL,?,?,?,?)")
      .run(randomUUID(), signalId, projectId, workId, JSON.stringify([projectId]), reason, 'applied', owner);
    database.prepare(`WITH input_row(signal_id,work_item_id,reason,linked_by) AS (VALUES (?,?,?,?))
UPDATE biz_work_item SET signal_links_json=json_insert(signal_links_json,'$[#]',json_object('signal_id',(SELECT signal_id FROM input_row),'reason',(SELECT reason FROM input_row),'linked_by',(SELECT linked_by FROM input_row))) WHERE id=(SELECT work_item_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT json_extract(j.value,'$.signal_id') AS signal_id,o.id AS work_item_id,json_extract(j.value,'$.reason') AS reason,json_extract(j.value,'$.linked_by') AS linked_by FROM biz_work_item o,json_each(o.signal_links_json) j WHERE 1) WHERE signal_id IS (SELECT signal_id FROM input_row) AND work_item_id IS (SELECT work_item_id FROM input_row))`).run(signalId, workId, reason, owner);
    database.prepare("UPDATE run_signal SET status='linked' WHERE id=?").run(signalId);
  }
  database.prepare(`INSERT INTO run_diagnosis (id,signal_id,work_item_id,run_id,evidence_json,status,result_json,error,created_at,finished_at) VALUES (?,?,?,?,'[]','queued',NULL,NULL,?,NULL)`).run(workId, signalId, workId, runId, now);
  database.prepare("INSERT INTO biz_criterion VALUES (?,NULL,?,?,?,?,?,?)")
    .run(workId + ':criterion', workId, 'requested-delivery', 1, description, '核对结果、证据与局限后人工确认', 1);
  return { caseId: workId, signalId };
}

export async function delegationEvidence(description, origin) {
  if (origin === 'inbox-todo') {
    return [{ id: 'delegation-input', path: '个人待办', provenance: origin, content: description,
      sha256: hashText(description), capturedAt: Date.now() }];
  }
  const source = origin === 'webhook' ? { path: 'Webhook 信号原文', provenance: 'webhook-intake' }
    : { path: '页面交办原文', provenance: 'manual-delegation' };
  return [{ id: 'delegation-input', ...source, content: description }]
    .map(item => ({ ...item, sha256: hashText(item.content), capturedAt: Date.now() }));
}
