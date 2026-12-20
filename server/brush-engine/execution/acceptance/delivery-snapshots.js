import { requestReview, supersedeReviews } from '../../common/attention/index';
import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {checkSnapshot} from '../../common/authorization-evidence/index';
import { randomUUID } from 'node:crypto';

// 调用方在归档产物的同一个事务中提交。
export function submitDiagnosisDelivery(database, diagnosis, result, invocationId, automaticAcceptanceReason = null) {
  const evidence = database.prepare(`SELECT e.id AS evidenceId,q.id AS criterionId,q.revision AS criterionRevision,
    q.criterion_key AS criterionKey,q.requirement,q.verification,q.required,p.id AS artifactId,p.content_hash AS artifactHash,
    e.verdict,e.explanation FROM biz_evidence e JOIN biz_criterion q ON q.id=e.criterion_id JOIN biz_artifact p ON p.id=e.artifact_id
    JOIN run_agent_invocation i ON i.id=p.invocation_id JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s ON s.id=i.session_id JOIN run_workflow_step step ON step.id=s.step_id
    WHERE q.work_item_id=? AND step.run_id=? AND p.invocation_id=? ORDER BY e.id`).all(diagnosis.work_item_id, diagnosis.run_id, invocationId);
  if (!evidence.length) throw new Error('交付缺少本次诊断的归档证据');
  const sourceEvidence = JSON.parse(diagnosis.evidence_json);
  const manifest = JSON.stringify({ result, evidence, sourceEvidence });
  const work = database.prepare(`SELECT version,owner FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) WHERE id=?`).get(diagnosis.work_item_id);
  const current = database.prepare(`SELECT id,manifest_json FROM (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') WHERE work_item_id=? AND subject_version=?`)
    .get(diagnosis.work_item_id, work.version);
  if (current?.manifest_json === manifest) return current.id;
  const existing = database.prepare(`SELECT max(subject_version) AS version FROM (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') WHERE work_item_id=?`).get(diagnosis.work_item_id);
  const version = Math.max(work.version, (existing.version ?? 0) + 1);
  const snapshotId = randomUUID(), now = Date.now();
  database.prepare(`INSERT INTO biz_submission(channel,id,work_item_id,goal_id,subject_version,manifest_json,created_at) VALUES('snapshot',?,?,NULL,?,?,?)`).run(snapshotId, diagnosis.work_item_id, version, manifest, now);
  supersedeReviews(database,{caseId:diagnosis.id},now);
  if (automaticAcceptanceReason) {
    const acceptanceId = randomUUID();
    writeRows(database, database.prepare(`INSERT INTO biz_acceptance(id,work_item_id,subject_version,verdict,decided_by,reason,decided_at,delivery_snapshot_id)
      VALUES (?,?,?,'accepted','ai-work-os',?,?,?) RETURNING *`), [acceptanceId, diagnosis.work_item_id, version, automaticAcceptanceReason, now, snapshotId], checkSnapshot);
    for (const item of evidence) database.prepare(`WITH input_row(acceptance_id,evidence_link_id) AS (VALUES (?,?))
UPDATE biz_acceptance SET evidence_ids=json_insert(evidence_ids,'$[#]',(SELECT evidence_link_id FROM input_row)) WHERE id=(SELECT acceptance_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS acceptance_id,j.value AS evidence_link_id FROM biz_acceptance o,json_each(o.evidence_ids) j WHERE 1) WHERE acceptance_id IS (SELECT acceptance_id FROM input_row) AND evidence_link_id IS (SELECT evidence_link_id FROM input_row))`).run(acceptanceId, item.evidenceId);
    database.prepare("UPDATE biz_work_item SET version=?,status='completed' WHERE id=?").run(version, diagnosis.work_item_id);
    return snapshotId;
  }
  database.prepare("UPDATE biz_work_item SET version=?,status='awaiting_acceptance' WHERE id=?").run(version, diagnosis.work_item_id);
  requestReview(database,{id:randomUUID(),workItemId:diagnosis.work_item_id,caseId:diagnosis.id,
    version,assignee:work.owner,now,snapshotId});
  return snapshotId;
}
