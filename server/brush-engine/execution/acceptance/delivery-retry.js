import {checkChildren} from '../workflow/freeze.js';
import {scheduleFeedback} from '../../business/requirement/schedule-feedback.js';
import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {freezeWorkflow} from '../workflow/freeze.js';
import { randomUUID } from 'node:crypto';
import { hashText } from '../../../brush-infrastructure/observability/events.js';
import { projectDelegationWorkflow } from '../runtime/project-delegation.js';

// 由验收命令在同一个事务中调用。
/** @param {string} [description] */
export function queueDeliveryRetry(database, workId, caseId, previousRunId, snapshotId, reason, description) {
  const previous = database.prepare(`SELECT r.*, c.manifest_json FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r
    JOIN run_context_snapshot c ON c.id=r.context_snapshot_id WHERE r.id=? AND r.work_item_id=?`).get(previousRunId, workId);
  const runId = randomUUID(), contextId = randomUUID(), now = Date.now();
  const original = JSON.parse(previous.manifest_json);
  if (snapshotId && original.goalExecution?.progression) {
    const delivery=database.prepare(`SELECT json_extract(manifest_json,'$.result.recommendation') AS body
      FROM biz_submission WHERE id=? AND work_item_id=? AND channel='snapshot'`).get(snapshotId,workId);
    if (!delivery?.body) throw Error('未找到本次退回的交付原文。');
    const progress=original.goalExecution.progression;
    progress.revision={previous:delivery.body,feedback:[...(progress.revision?.feedback??[]),reason]};
  }
  const manifest = JSON.stringify({ ...original, ...(description ? {description} : {}), deliveryRetry: { previousRunId, snapshotId, reason } });
  if (description) {
    database.prepare("UPDATE biz_work_item SET title=?,purpose=? WHERE id=?").run(description,description,workId);
    const changed = database.prepare(`UPDATE biz_criterion SET revision=revision+1,requirement=?
      WHERE work_item_id=? AND criterion_key='requested-delivery'
      AND NOT EXISTS(SELECT 1 FROM biz_evidence WHERE criterion_id=biz_criterion.id)`).run(description,workId);
    if (changed.changes !== 1) throw Error('已有交付证据或条件已变化，不能覆盖原验收条件。');
  }
  database.prepare("INSERT INTO run_context_snapshot VALUES (?,?,?,?,?,?,?)")
    .run(contextId, workId, runId, 1, manifest, hashText(manifest), now);
  writeRows(database, database.prepare(`INSERT INTO run_execution(id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,status,created_at)
    VALUES (?,?,?,?,?,'queued',?) RETURNING *`), [runId, workId, previous.workflow_version_id, contextId, previous.assignment_id, now], freezeWorkflow);
  const projectExecutor = previous.workflow_version_id === projectDelegationWorkflow
    ? database.prepare(`SELECT json_extract(definition_json,'$.steps[0].agentVersionId') AS id FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') WHERE id=?`).get(projectDelegationWorkflow).id
    : null;
  database.prepare(`INSERT INTO run_workflow_step(id,run_id,step_key,agent_version_id,status,executor_kind,executor_ref)
    SELECT ? || ':' || step_key,?,step_key,CASE WHEN step_key='specialist' THEN coalesce(?,agent_version_id)
    ELSE agent_version_id END,'pending',executor_kind,executor_ref FROM run_workflow_step WHERE run_id=? ORDER BY rowid`)
    .run(runId, runId, projectExecutor, previousRunId);
  writeRows(database, database.prepare(`UPDATE run_diagnosis SET run_id=?,status='queued',result_json=NULL,error=NULL,finished_at=NULL WHERE id=? RETURNING *`), [runId, caseId], scheduleFeedback);
  database.prepare("UPDATE biz_work_item SET version=version+1,status='active' WHERE id=?").run(workId);
  return runId;
}
