import {checkChildren} from '../../../brush-engine/execution/workflow/freeze.js';
import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {freezeWorkflow} from '../../../brush-engine/execution/workflow/freeze.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { applyGoalCommand, GoalError } from '../../../brush-engine/business/goal/legacy';
import { hashText } from '../../../brush-infrastructure/observability/events.js';

const owner = 'local-user';
const workflowId = 'chat-goal-v1';

function field(input: Record<string, unknown>, key: string, label: string, limit: number) {
  const value = typeof input[key] === 'string' ? input[key].trim() : '';
  if (!value || value.length > limit) throw new GoalError(`请填写${label}（最多 ${limit} 字符）。`);
  return value;
}

export function executeChatGoal(database: DatabaseSync, input: Record<string, unknown>) {
  const requestId = field(input, 'requestId', '请求标识', 36);
  const title = field(input, 'title', '目标名称', 60);
  const requirement = field(input, 'requirement', '完成条件', 500);
  const projectId = field(input, 'projectId', '执行空间', 120);
  const context = input.context === undefined ? '' : input.context;
  if (typeof context !== 'string' || context.length > 2000) throw new GoalError('背景说明最多 2000 字。');
  if (input.confirmed !== true || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) {
    throw new GoalError('请确认待创建的目标后再执行。');
  }
  const snapshot = JSON.stringify({ title, requirement, context, projectId, confirmedBy: owner });
  const prior = database.prepare(`SELECT s.manifest_json AS snapshot,a.result_json AS receipt FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w
    LEFT JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.work_item_id=w.id AND r.workflow_version_id=?
    LEFT JOIN run_context_snapshot s ON s.id=r.context_snapshot_id
    LEFT JOIN run_workflow_step t ON t.run_id=r.id AND t.step_key='create-goal'
    LEFT JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') a ON a.step_id=t.id AND a.attempt_no=1 WHERE w.id=? AND w.owner=?`).get(workflowId, requestId, owner);
  if (prior) {
    if (prior.snapshot !== snapshot || !prior.receipt) throw new GoalError('该请求已用于其他目标，请重新确认。');
    return JSON.parse(String(prior.receipt));
  }
  if (!database.prepare("SELECT 1 FROM biz_project WHERE id=? AND owner=? AND archived_at IS NULL").get(projectId, owner)) {
    throw new GoalError('请选择当前用户可用的执行空间。');
  }
  const employee = database.prepare(`SELECT e.id,e.name,w.name AS workflow_name
    FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') w JOIN (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) f ON f.workflow_version_id=w.id
    JOIN cfg_digital_employee e ON e.id=f.employee_id WHERE w.id=? AND e.id='work-manager' AND e.enabled=1`).get(workflowId);
  if (!employee) throw new GoalError('目标创建工作流没有可用的数字员工，未创建目标。');
  const now = Date.now(), assignmentId = randomUUID(), contextId = randomUUID(), runId = randomUUID(), stepId = randomUUID();
  database.prepare(`INSERT INTO biz_work_item(id,project_id,title,purpose,scope,owner,status,created_at)
    VALUES (?,?,?,?,?,?,'active',?)`).run(requestId, projectId, title, requirement, 'chat-goal', owner, now);
  database.prepare("INSERT INTO biz_assignment (id,work_item_id,employee_id,assigned_at) VALUES (?,?,?,?)").run(assignmentId, requestId, employee.id, now);
  database.prepare("INSERT INTO run_context_snapshot VALUES (?,?,?,?,?,?,?)").run(contextId, requestId, requestId, 1, snapshot, hashText(snapshot), now);
  writeRows(database, database.prepare(`INSERT INTO run_execution(id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,status,created_at)
    VALUES (?,?,?,?,?,'running',?) RETURNING *`), [runId, requestId, workflowId, contextId, assignmentId, now], freezeWorkflow);
  database.prepare(`INSERT INTO run_workflow_step(id,run_id,step_key,status,executor_kind,executor_ref)
    VALUES (?,?,'create-goal','running','system','goal.create')`).run(stepId, runId);
  const { id } = applyGoalCommand(database, { action: 'create', title });
  applyGoalCommand(database, { action: 'condition', id, version: 1, requirement, verification: '按完成条件核对实际结果并关联支持证据。' });
  applyGoalCommand(database, { action: 'context-add', id, version: 2, kind: 'project', reference: projectId });
  const receipt = { id, runId, employee: employee.name, workflow: employee.workflow_name };
  database.prepare(`INSERT INTO run_attempt(channel,id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at) VALUES('step',?,?,1,NULL,?,'system','goal.create',?,?)`).run(randomUUID(), stepId, JSON.stringify(receipt), now, Date.now());
  database.prepare("UPDATE run_workflow_step SET status='succeeded' WHERE id=?").run(stepId);
  writeRows(database, database.prepare(`UPDATE run_execution SET status='succeeded' WHERE id=? RETURNING *`), [runId], checkChildren);
  database.prepare("UPDATE biz_work_item SET status='completed' WHERE id=?").run(requestId);
  return receipt;
}
