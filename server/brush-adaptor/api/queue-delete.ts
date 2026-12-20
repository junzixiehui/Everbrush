
import type { DatabaseSync } from 'node:sqlite';

export class QueueDeleteError extends Error {}

export function deleteQueueEntry(database: DatabaseSync, kind: string, id: string) {
  try {
    if (kind === 'signal') return deleteSignal(database, id);
    if (kind === 'execution') return deleteExecution(database, id);
    throw new QueueDeleteError('请选择有效的记录类型。');
  } catch (error) {
    if ((error as { errcode?: number }).errcode === 787) {
      throw new QueueDeleteError('记录仍被其他业务数据引用，请先处理相关依赖。');
    }
    throw error;
  }
}

export function signalDeleteBlocker(database: DatabaseSync, id: string) {
  if (database.prepare(`SELECT 1 FROM (SELECT json_extract(j.value,'$.signal_id') AS signal_id,o.id AS work_item_id,json_extract(j.value,'$.reason') AS reason,json_extract(j.value,'$.linked_by') AS linked_by FROM biz_work_item o,json_each(o.signal_links_json) j WHERE 1) WHERE signal_id=?
    UNION ALL SELECT 1 FROM run_diagnosis WHERE signal_id=?
    UNION ALL SELECT 1 FROM run_assessment WHERE signal_id=? AND (work_item_id IS NOT NULL OR invocation_id IS NOT NULL)`).get(id, id, id)) {
    return '信号已关联事项、执行或 Agent 调用，无法删除。';
  }
  return null;
}

function deleteSignal(database: DatabaseSync, id: string) {
  if (!database.prepare(`SELECT 1 FROM (SELECT sequence AS rowid,id,routed_source AS source_id,external_event_id,content_hash,payload_ref,received_at,status FROM run_signal WHERE external_event_id IS NOT NULL) WHERE id=?`).get(id)) return false;
  const blocker = signalDeleteBlocker(database, id);
  if (blocker) throw new QueueDeleteError(blocker);
  database.prepare("DELETE FROM run_assessment WHERE signal_id=?").run(id);
  database.prepare("DELETE FROM run_signal WHERE id=?").run(id);
  return true;
}

function executionForDeletion(database: DatabaseSync, id: string) {
  return database.prepare(`SELECT r.id, r.status, r.parent_run_id, c.status AS case_status,
    w.id AS work_id, w.status AS work_status
    FROM run_diagnosis c JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=r.work_item_id
    WHERE c.id=?`).get(id);
}

export function executionDeleteBlocker(database: DatabaseSync, id: string) {
  const run = executionForDeletion(database, id);
  if (!run) return null;
  if (run.work_status === 'cancelled') return null;
  if (!['succeeded', 'failed', 'cancelled'].includes(String(run.status)) ||
      !['completed', 'failed'].includes(String(run.case_status))) {
    return '执行尚未结束，请先停止执行。';
  }
  if (run.work_status === 'awaiting_acceptance' || database.prepare(`SELECT 1 FROM (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') WHERE work_item_id=?
    UNION ALL SELECT 1 FROM biz_acceptance WHERE work_item_id=?`).get(run.work_id, run.work_id)) {
    return '执行关联待验收、交付或验收记录，无法删除。';
  }
  if (run.parent_run_id || database.prepare(`SELECT 1 FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) WHERE parent_run_id=?`).get(run.id)) {
    return '执行关联父级或专项执行，无法删除。';
  }
  if (database.prepare(`SELECT 1 FROM run_workflow_step s JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') a ON a.step_id=s.id WHERE s.run_id=?`).get(run.id)) {
    return '执行关联 Agent 会话历史，无法删除。';
  }
  if (database.prepare(`SELECT 1 FROM log_audit WHERE action='work.observed' AND json_extract(detail_json,'$.caseId')=?
    UNION ALL SELECT 1 FROM (SELECT json_extract(detail_json,'$.id') AS id,target_id AS case_id, json_extract(detail_json,'$.attempt') AS attempt_id,json_extract(detail_json,'$.before') AS previous_hint, json_extract(detail_json,'$.after') AS revised_hint,occurred_at AS verified_at FROM log_audit WHERE action='schedule.hint.updated') WHERE case_id=?`).get(id, id)) {
    return '执行已关联工作观察或自进化记录，无法删除。';
  }
  return null;
}

function deleteExecution(database: DatabaseSync, id: string) {
  const run = executionForDeletion(database, id);
  if (!run) return false;
  if (run.work_status === 'cancelled') {
    return database.prepare("UPDATE run_diagnosis SET queue_deleted_at=? WHERE id=? AND queue_deleted_at IS NULL")
      .run(Date.now(), id).changes === 1;
  }
  const blocker = executionDeleteBlocker(database, id);
  if (blocker) throw new QueueDeleteError(blocker);
  database.prepare("DELETE FROM run_diagnosis WHERE id=?").run(id);
  database.prepare("DELETE FROM run_attempt WHERE channel='step' AND  step_id IN (SELECT id FROM run_workflow_step WHERE run_id=?)").run(run.id);
  database.prepare("DELETE FROM run_workflow_step WHERE run_id=?").run(run.id);
  database.prepare("DELETE FROM run_execution WHERE id=?").run(run.id);
  return true;
}
