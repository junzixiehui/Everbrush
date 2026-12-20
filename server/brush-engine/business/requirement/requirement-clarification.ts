import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {scheduleFeedback} from './schedule-feedback.js';
import {checkChildren} from '../../execution/workflow/freeze.js';
import type { DatabaseSync } from 'node:sqlite';
import { delegationEvidence, requirementDocumentWorkflow } from '../../execution/runtime/project-delegation.js';
import { hashText } from '../../../brush-infrastructure/observability/events.js';

const replyEvent = 'requirement.clarification.replied';
const researchEvent = 'requirement.research.queued';

export const requirementDraftPolicy = 'W06 依次完成需求探索、需求澄清、需求 Spec、方案设计、研发准备，每轮仅交付指定阶段。已有纪要和明确答复可以作为工作依据。只有影响设计或验收的真实歧义才列入 clarificationQuestions。方案设计交付基于现有代码和证据的技术方案草稿，写清改动点、权限校验、接口衔接和验证用例。实施依赖与环境授权在研发准备核实。仅通过输出交付，不修改业务代码或外部资料。';

export function queueRequirementResearch(database: DatabaseSync, reassessCaseId?: string) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const pending = database.prepare(`SELECT c.id,c.run_id,c.work_item_id,
      (SELECT count(*) FROM (SELECT coalesce(legacy_sequence,sequence) AS sequence,event_key,work_item_id,invocation_id,type AS event_type,payload_json,occurred_at FROM log_timeline WHERE stream='application') e WHERE e.work_item_id=w.id AND e.event_type=?) AS replies
      FROM run_diagnosis c JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=c.work_item_id
      JOIN biz_project p ON p.id=w.project_id
      WHERE r.workflow_version_id=? AND r.status='waiting_input' AND c.status='completed'
        AND w.owner='local-user' AND w.status='active' AND p.archived_at IS NULL AND c.queue_deleted_at IS NULL
        AND json_type(c.result_json,'$.clarificationQuestions')='array'
        AND ((? IS NULL AND json_array_length(c.result_json,'$.clarificationQuestions')=0) OR c.id=?)
        AND json_extract(c.result_json,'$.clarificationReady')=0`)
      .all(replyEvent, requirementDocumentWorkflow, reassessCaseId ?? null, reassessCaseId ?? null);
    for (const item of pending) {
      const key = requirementResearchKey(String(item.id), Number(item.replies));
      if (database.prepare(`SELECT 1 FROM (SELECT coalesce(legacy_sequence,sequence) AS sequence,event_key,work_item_id,invocation_id,type AS event_type,payload_json,occurred_at FROM log_timeline WHERE stream='application') WHERE event_key=?`).get(key)) continue;
      database.prepare(`INSERT INTO log_timeline(stream,legacy_sequence,event_key,work_item_id,invocation_id,type,payload_json,occurred_at) VALUES('application',NULL,?,?,NULL,?,'{}',?)`).run(key, item.work_item_id, researchEvent, Date.now());
      writeRows(database, database.prepare(`UPDATE run_diagnosis SET status='queued',error=NULL,finished_at=NULL WHERE id=? RETURNING *`), [item.id], scheduleFeedback);
      writeRows(database, database.prepare(`UPDATE run_execution SET status='queued' WHERE id=? RETURNING *`), [item.run_id], checkChildren);
      database.prepare("UPDATE biz_work_item SET hold_reason=NULL WHERE id=?").run(item.work_item_id);
    }
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function requirementResearchKey(caseId: string, replies: number) {
  return 'requirement-draft-research:' + caseId + ':' + replies;
}

export function readClarificationReplies(database: DatabaseSync, workItemId: string) {
  return database.prepare(`SELECT event_key,occurred_at,json_extract(payload_json,'$.answer') AS answer
    FROM (SELECT coalesce(legacy_sequence,sequence) AS sequence,event_key,work_item_id,invocation_id,type AS event_type,payload_json,occurred_at FROM log_timeline WHERE stream='application') WHERE work_item_id=? AND event_type=? ORDER BY occurred_at,event_key`)
    .all(workItemId, replyEvent) as { event_key: string; occurred_at: number; answer: string }[];
}

export async function clarificationReplyEvidence(
  replies: ReturnType<typeof readClarificationReplies>, existingEvidence: { id: string }[]
) {
  const evidence = replies.map(({ event_key, occurred_at, answer }) => ({
    id: event_key, path: '此刻 · 需求澄清答复', provenance: 'requirement-clarification',
    content: answer, capturedAt: occurred_at, sha256: hashText(answer)
  }));
  return evidence;
}

export function submitClarificationReply(database: DatabaseSync, caseId: string, revision: number, requestId: string, answer: string) {
  const eventKey = 'requirement-clarification:' + requestId;
  database.exec('BEGIN IMMEDIATE');
  try {
    const execution = database.prepare(`SELECT c.work_item_id,c.run_id,c.finished_at,c.status,r.status AS run_status
      FROM run_diagnosis c JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=c.work_item_id
      JOIN biz_project p ON p.id=w.project_id
      WHERE c.id=? AND r.workflow_version_id=? AND w.owner='local-user' AND w.status='active'
        AND p.archived_at IS NULL AND c.queue_deleted_at IS NULL AND c.result_json IS NOT NULL`)
      .get(caseId, requirementDocumentWorkflow);
    const previous = database.prepare(`SELECT work_item_id,payload_json FROM (SELECT coalesce(legacy_sequence,sequence) AS sequence,event_key,work_item_id,invocation_id,type AS event_type,payload_json,occurred_at FROM log_timeline WHERE stream='application') WHERE event_key=?`).get(eventKey);
    const reusable = previous && execution && previous.work_item_id === execution.work_item_id
      && previous.payload_json === JSON.stringify({ answer, revision });
    const waiting = execution?.status === 'completed' && execution.run_status === 'waiting_input';
    const failed = execution?.status === 'failed' && execution.run_status === 'failed';
    if (reusable || previous || !execution || execution.finished_at !== revision || (!waiting && !failed)) {
      database.exec('COMMIT');
      return reusable ? { caseId, reused: true } : null;
    }
    database.prepare(`INSERT INTO log_timeline(stream,legacy_sequence,event_key,work_item_id,invocation_id,type,payload_json,occurred_at) VALUES('application',NULL,?,?,NULL,?,?,?)`)
      .run(eventKey, execution.work_item_id, replyEvent, JSON.stringify({ answer, revision }), Date.now());
    writeRows(database, database.prepare(`UPDATE run_diagnosis SET status='queued',error=NULL,finished_at=NULL WHERE id=? RETURNING *`), [caseId], scheduleFeedback);
    writeRows(database, database.prepare(`UPDATE run_execution SET status='queued' WHERE id=? RETURNING *`), [execution.run_id], checkChildren);
    database.prepare("UPDATE biz_work_item SET hold_reason=NULL WHERE id=?").run(execution.work_item_id);
    database.exec('COMMIT');
    return { caseId, reused: false };
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
