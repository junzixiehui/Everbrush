import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {checkChildren} from '../../execution/workflow/freeze.js';
import type { DatabaseSync } from 'node:sqlite';
import { workflowTransaction } from '../../execution/workflow/configuration';

export const w06AutomaticRetryLimit = 3;
export const legacyW06Interruption = '原 Codex 轮次未完成';

function interruptedSteps(database: DatabaseSync, runId?: string) {
  return database.prepare(`SELECT r.id AS run_id,s.id AS step_id,a.attempt_no,
    a.attempt_no-1-coalesce((SELECT max(json_extract(detail_json,'$.attempt'))
      FROM log_audit WHERE target_id=s.id AND action='workflow.interruption.retry'),0) AS retries
    FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r JOIN run_context_snapshot c ON c.id=r.context_snapshot_id AND c.scope_key LIKE 'w06-delivery:%'
    JOIN (SELECT id AS run_id,flow_workflow_key AS workflow_key,flow_source_kind AS source_kind,flow_snapshot_json AS snapshot_json,flow_captured_at AS captured_at FROM run_execution WHERE flow_workflow_key IS NOT NULL) snapshot ON snapshot.run_id=r.id AND snapshot.source_kind='current_config' AND snapshot.workflow_key='delivery'
    JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=r.work_item_id AND w.owner='local-user' AND w.status='active'
    JOIN biz_assignment assignment ON assignment.id=r.assignment_id AND assignment.ended_at IS NULL
    JOIN cfg_digital_employee employee ON employee.id=assignment.employee_id AND employee.enabled=1
    JOIN run_workflow_step s ON s.run_id=r.id AND s.status='failed' AND s.step_key IN ('design','code')
    JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') a ON a.id=(SELECT id FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') WHERE step_id=s.id ORDER BY attempt_no DESC LIMIT 1)
    WHERE r.status='failed' AND (? IS NULL OR r.id=?)
      AND (json_extract(a.result_json,'$.interrupted')=1 OR json_extract(a.result_json,'$.error')=?)
      AND NOT EXISTS (SELECT 1 FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) later WHERE later.work_item_id=r.work_item_id AND later.rowid>r.rowid)
    ORDER BY a.finished_at`).all(runId ?? null, runId ?? null, legacyW06Interruption);
}

export function w06InterruptionRetry(database: DatabaseSync, runId: string) {
  const step = interruptedSteps(database, runId)[0];
  return step ? { retries: Math.max(0, Number(step.retries)), limit: w06AutomaticRetryLimit,
    manual: Number(step.retries) >= w06AutomaticRetryLimit } : null;
}

export function queueInterruptedW06(database: DatabaseSync, manualRunId?: string) {
  const queue = () => {
    const step = interruptedSteps(database, manualRunId).find(row =>
      manualRunId ? Number(row.retries) >= w06AutomaticRetryLimit : Number(row.retries) < w06AutomaticRetryLimit);
    if (!step) return false;
    if (manualRunId) database.prepare(`INSERT INTO log_audit(actor,action,target_kind,target_id,detail_json,occurred_at)
      VALUES ('local-user','workflow.interruption.retry','run_step',?,?,?)`)
      .run(step.step_id, JSON.stringify({ attempt: step.attempt_no }), Date.now());
    writeRows(database, database.prepare(`UPDATE run_execution SET status='queued',version=version+1 WHERE id=? RETURNING *`), [step.run_id], checkChildren);
    return true;
  };
  return database.isTransaction ? queue() : workflowTransaction(database, queue);
}

export function configuredAttemptFailure(result: { error?: string; passed?: boolean; output?: { summary?: string } }) {
  if (result.error === legacyW06Interruption) return 'Codex 轮次未完成，历史回执未记录更具体的终止原因。';
  return result.error || (result.passed === false ? result.output?.summary || '本轮未通过，执行器未返回具体原因。' : undefined);
}
