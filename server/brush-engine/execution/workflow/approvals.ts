import { requestDecision, resolveDecision } from '../../common/attention/index';
import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {checkChildren} from './freeze.js';
import type { DatabaseSync } from 'node:sqlite';
import type { NodeResult, WorkflowNode } from '../../../brush-domain/workflow/service/graph';
import { queueRequirementRevision } from '../../business/requirement/requirement-delivery-continuation';
import { workflowTransaction } from './configuration';
import { attentionWorkContext } from '../../../brush-infrastructure/outadaptor/repository/attention';

export type WorkflowChoice = { key: string; label: string; effect: 'continue' | 'stop' };
export type WorkflowApproval = {
  id: string; title: string; node: string; kind: string; instruction: string;
  evidence: Record<string, NodeResult>; choices: WorkflowChoice[];
  category?: '目标' | '需求' | '其他'; projectName?: string | null; employeeName?: string | null; skills?: string[];
};
export const reviseRequirementDesignChoice: WorkflowChoice = { key: 'revise-design', label: '退回修改技术方案', effect: 'stop' };
const defaultChoices: WorkflowChoice[] = [
  { key: 'approve', label: '批准并继续', effect: 'continue' },
  { key: 'return', label: '退回并结束本轮', effect: 'stop' },
];

export function approvalChoices(configuration: Record<string, unknown>): WorkflowChoice[] {
  if (!Object.hasOwn(configuration, 'choices')) return [...defaultChoices];
  const choices = configuration.choices;
  if (!Array.isArray(choices) || choices.length < 2 || choices.length > 5 ||
    choices.some(choice => !choice || typeof choice.key !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(choice.key) ||
      typeof choice.label !== 'string' || !choice.label.trim() || choice.label.length > 80 ||
      !['continue', 'stop'].includes(choice.effect)) ||
    new Set(choices.map(choice => choice.key)).size !== choices.length ||
    !choices.some(choice => choice.effect === 'stop') || !choices.some(choice => choice.effect === 'continue')) {
    throw new Error('审批选项须有唯一标识、显示名称，并包含继续和停止的选项');
  }
  return choices.map(({ key, label, effect }) => ({ key, label, effect }));
}

export function requestWorkflowApproval(database: DatabaseSync, stepId: string, workItemId: string,
  node: WorkflowNode, evidence: WorkflowApproval['evidence']) {
  const configuration = JSON.parse(node.config_json);
  const choices = approvalChoices(configuration);
  if (node.node_key === 'design' && database.prepare(`SELECT 1 FROM run_workflow_step s JOIN run_context_snapshot c
    ON c.id=(SELECT context_snapshot_id FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) WHERE id=s.run_id)
    WHERE s.id=? AND c.scope_key LIKE 'w06-delivery:%'`).get(stepId)) choices.push(reviseRequirementDesignChoice);
  requestDecision(database, { id:stepId, workItemId, kind:node.human_gate_kind === 'acceptance' ? 'acceptance' : 'authorization',
    request:{ node: node.name, kind: node.human_gate_kind ?? 'approval',
      instruction: node.human_gate_instruction ?? configuration.instruction, evidence, choices } });
}

export function pendingWorkflowApprovals(database: DatabaseSync, actor = 'local-user'): WorkflowApproval[] {
  return database.prepare(`SELECT d.id,w.title,d.request_json,w.id AS work_id,r.id AS run_id,c.scope_key,e.name AS employee_name FROM biz_decision d
    JOIN run_workflow_step s ON s.id=coalesce(json_extract(d.request_json,'$.stepId'),d.id)
    JOIN (SELECT id AS run_id,flow_workflow_key AS workflow_key,flow_source_kind AS source_kind,flow_snapshot_json AS snapshot_json,flow_captured_at AS captured_at FROM run_execution WHERE flow_workflow_key IS NOT NULL) snapshot ON snapshot.run_id=s.run_id AND snapshot.source_kind='current_config'
    JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=s.run_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=d.work_item_id
    JOIN biz_assignment a ON a.id=r.assignment_id JOIN cfg_digital_employee e ON e.id=a.employee_id
    LEFT JOIN run_context_snapshot c ON c.id=r.context_snapshot_id
    WHERE d.status='pending' AND s.status='blocked' AND r.status='waiting_input'
      AND w.status<>'cancelled' AND w.owner=? AND a.ended_at IS NULL AND e.enabled=1 ORDER BY r.created_at`).all(actor)
    .map(row => {
      const work = attentionWorkContext(database, String(row.work_id), String(row.run_id));
      return { id: row.id, title: row.title, ...JSON.parse(String(row.request_json)),
        category: work.goal ? '目标' : work.requirement || String(row.scope_key).startsWith('w06-delivery:') ? '需求' : '其他',
        projectName: work.projectName, employeeName: row.employee_name, skills: work.skills };
    });
}

export function decideConfiguredWorkflow(database: DatabaseSync, id: string, key: string, reason: string, actor = 'local-user') {
  const revise = () => {
    if (key === reviseRequirementDesignChoice.key && !queueRequirementRevision(database, id)) {
      throw new Error('无法接续技术方案修订，原审批保持待处理。');
    }
  };
  return workflowTransaction(database, () => {
    const approval = pendingWorkflowApprovals(database, actor).find(item => item.id === id);
    if (!approval) return '审批已处理，或事项、承接和权限已变化。';
    const choice = approval.choices.find(option => option.key === key);
    if (!choice) return '该选项不属于本次审批。';
    if (choice.effect === 'stop' && !reason.trim()) return '请填写退回原因。';
    const now = Date.now();
    const request = database.prepare("SELECT version,request_json FROM biz_decision WHERE id=?").get(id);
    const payload = JSON.parse(String(request?.request_json ?? '{}'));
    const stepId = payload.integrationScope ? payload.stepId : id;
    const step = database.prepare("SELECT run_id FROM run_workflow_step WHERE id=?").get(stepId)!;
    const attempt = database.prepare(`SELECT result_json FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') WHERE step_id=? ORDER BY attempt_no DESC LIMIT 1`).get(id);
    const answer = { choice: choice.key, label: choice.label, effect: choice.effect, reason, actor, decidedAt: now };
    resolveDecision(database,id,Number(request?.version),actor,answer,now);
    if (payload.integrationScope) {
      database.prepare("UPDATE run_workflow_step SET status='failed' WHERE id=?").run(stepId);
      writeRows(database, database.prepare(`UPDATE run_execution SET status=?,version=version+1 WHERE id=? RETURNING *`), [choice.effect === 'continue' ? 'queued' : 'failed', step.run_id], checkChildren);
      revise();
      return undefined;
    }
    database.prepare(`UPDATE run_attempt SET result_json=?,finished_at=? WHERE channel='step' AND  id=(SELECT id FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') WHERE step_id=? ORDER BY attempt_no DESC LIMIT 1)`)
      .run(JSON.stringify({ ...JSON.parse(String(attempt?.result_json ?? '{}')), choice: choice.key, decision: answer }), now, id);
    database.prepare("UPDATE run_workflow_step SET status=? WHERE id=?").run(choice.effect === 'continue' ? 'succeeded' : 'failed', id);
    writeRows(database, database.prepare(`UPDATE run_execution SET status=?,version=version+1 WHERE id=? RETURNING *`), [choice.effect === 'continue' ? 'running' : 'failed', step.run_id], checkChildren);
    if (choice.effect === 'continue' && JSON.parse(String(attempt?.result_json ?? '{}')).format === 'raea-horizontal') {
      database.prepare(`UPDATE biz_work_item SET status='completed' WHERE id=(SELECT work_item_id FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) WHERE id=?)`).run(step.run_id);
    }
    revise();
    return undefined;
  });
}
