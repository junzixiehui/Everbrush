import type { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { workflowTransaction } from '../../../brush-engine/execution/workflow/configuration';

const retentionMs = 7 * 24 * 60 * 60 * 1000;

export function removeExpiredIntegrationReports(database: DatabaseSync, runtimeDirectory: string) {
  const worktrees = resolve(runtimeDirectory, 'worktrees', 'w06');
  const runs = database.prepare(`SELECT DISTINCT s.run_id FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') a
    JOIN run_workflow_step s ON s.id=a.step_id JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=s.run_id
    JOIN (SELECT id AS run_id,flow_workflow_key AS workflow_key,flow_source_kind AS source_kind,flow_snapshot_json AS snapshot_json,flow_captured_at AS captured_at FROM run_execution WHERE flow_workflow_key IS NOT NULL) f ON f.run_id=r.id
    WHERE f.source_kind='current_config' AND f.workflow_key='delivery' AND s.step_key='verification'
      AND r.status IN ('succeeded','failed','cancelled')
      AND json_type(a.result_json,'$.integrationEvidenceExpiredAt') IN ('integer','real')
      AND NOT EXISTS (SELECT 1 FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') recent WHERE recent.step_id=s.id
        AND json_type(recent.result_json,'$.output.recommendation')='text')
      AND NOT EXISTS (SELECT 1 FROM biz_decision d WHERE (d.id=s.id OR json_extract(d.request_json,'$.stepId')=s.id)
        AND d.status='pending')`).all();
  for (const { run_id } of runs) {
    if (typeof run_id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(run_id)) continue;
    const tree = join(worktrees, run_id);
    const relative = 'docs/verification/report-w06-' + run_id + '.md';
    const path = join(tree, relative);
    try {
      if (!lstatSync(path).isFile() || realpathSync(path) !== path) continue;
      const tracked = execFileSync('git', ['-C', tree, 'ls-files', '--', relative], { encoding: 'utf8', timeout: 5000 });
      if (!tracked.trim()) unlinkSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

export function expireIntegrationEvidence(database: DatabaseSync, now = Date.now()) {
  return workflowTransaction(database, () => {
    const expired = database.prepare(`SELECT a.id,s.id AS step_id
      FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') a JOIN run_workflow_step s ON s.id=a.step_id
      JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=s.run_id JOIN (SELECT id AS run_id,flow_workflow_key AS workflow_key,flow_source_kind AS source_kind,flow_snapshot_json AS snapshot_json,flow_captured_at AS captured_at FROM run_execution WHERE flow_workflow_key IS NOT NULL) f ON f.run_id=r.id
      WHERE f.source_kind='current_config' AND f.workflow_key='delivery' AND s.step_key='verification'
        AND r.status IN ('succeeded','failed','cancelled') AND a.finished_at<=?
        AND json_type(a.result_json,'$.output.recommendation')='text'
        AND NOT EXISTS (SELECT 1 FROM biz_decision d WHERE (d.id=s.id OR json_extract(d.request_json,'$.stepId')=s.id)
          AND d.status='pending')`).all(now - retentionMs);
    const expireAttempt = database.prepare(`UPDATE run_attempt SET result_json=json_set(
      json_remove(result_json,'$.output.recommendation'),
      '$.integrationEvidenceExpiredAt',?) WHERE channel='step' AND  id=?`);
    const expireDecision = database.prepare(`UPDATE biz_decision SET request_json=json_set(
      json_remove(request_json,'$.evidence.verification.output.recommendation'),
      '$.integrationEvidenceExpiredAt',?) WHERE (id=? OR json_extract(request_json,'$.stepId')=?) AND status<>'pending'`);
    for (const { id, step_id } of expired) {
      expireAttempt.run(now, id);
      expireDecision.run(now, step_id, step_id);
    }
    return expired.length;
  });
}
