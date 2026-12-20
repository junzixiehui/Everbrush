import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {scheduleFeedback} from './schedule-feedback.js';
import {checkChildren} from '../../execution/workflow/freeze.js';
import { randomUUID } from 'node:crypto';
import { requirementDocumentWorkflow } from '../../execution/runtime/project-delegation.js';

export function requirementDocumentWriteGrant(database, diagnosis) {
  return database.prepare(`SELECT a.id FROM biz_authorization a JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=a.work_item_id AND w.project_id=a.project_id
    WHERE w.id=? AND a.granted_by=w.owner AND a.revoked_at IS NULL
      AND (a.expires_at IS NULL OR a.expires_at>?)
      AND json_extract(a.scope_json,'$.operation')='requirement-document-workspace-write'
      AND json_extract(a.scope_json,'$.runId')=? ORDER BY a.granted_at DESC LIMIT 1`)
    .get(diagnosis.work_item_id, Date.now(), diagnosis.run_id)?.id;
}

export function authorizeRequirementDocument(database, caseId, actor) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const diagnosis = database.prepare(`SELECT c.*,r.status AS run_status,w.project_id FROM run_diagnosis c
      JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=c.work_item_id
      WHERE c.id=? AND r.workflow_version_id=? AND w.owner=? AND w.status='active' AND c.queue_deleted_at IS NULL`)
      .get(caseId, requirementDocumentWorkflow, actor);
    if (!diagnosis) { database.exec('COMMIT'); return null; }
    const existing = requirementDocumentWriteGrant(database, diagnosis);
    if (existing) { database.exec('COMMIT'); return { caseId, grantId: existing, reused: true }; }
    if (diagnosis.run_status !== 'waiting_input' || diagnosis.status !== 'completed') {
      database.exec('COMMIT'); return null;
    }
    const grantId = randomUUID();
    const scope = JSON.stringify({ operation: 'requirement-document-workspace-write', runId: diagnosis.run_id });
    database.prepare(`INSERT INTO biz_authorization(id,project_id,work_item_id,granted_by,scope_json,granted_at) VALUES (?,?,?,?,?,?)`)
      .run(grantId, diagnosis.project_id, diagnosis.work_item_id, actor, scope, Date.now());
    writeRows(database, database.prepare(`UPDATE run_diagnosis SET status='queued',error=NULL,finished_at=NULL WHERE id=? RETURNING *`), [caseId], scheduleFeedback);
    writeRows(database, database.prepare(`UPDATE run_execution SET status='queued' WHERE id=? RETURNING *`), [diagnosis.run_id], checkChildren);
    database.prepare("UPDATE biz_work_item SET hold_reason=NULL WHERE id=?").run(diagnosis.work_item_id);
    database.exec('COMMIT');
    return { caseId, grantId, reused: false };
  } catch (error) { database.exec('ROLLBACK'); throw error; }
}
