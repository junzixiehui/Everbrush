import { randomUUID } from 'node:crypto';
import { isW10ReplyWorkflow } from '../../../brush-engine/execution/runtime/project-delegation.js';

export function recordProjectThread(database, invocationId, dispatch, started) {
  const { projectId, category, week } = dispatch;
  if (!projectId) return;
  let binding = database.prepare(`SELECT id FROM (SELECT id,session_id,provider,external_thread_id,compatibility_key,unavailable_at FROM run_runtime_binding WHERE binding_kind='session') WHERE provider='codex' AND external_thread_id=?`).get(started.thread.id);
  if (!binding) {
    const historicalCategory = category === 'unit_test_failure' ? category : 'troubleshooting_consultation';
    database.prepare("INSERT OR IGNORE INTO run_session(channel,id,project_id,problem_category,created_at) VALUES('project',?,?,?,?)")
      .run(randomUUID(), projectId, historicalCategory, Date.now());
    const session = database.prepare(`SELECT id FROM (SELECT id,project_id,problem_category,created_at FROM run_session WHERE channel='project') WHERE project_id=? AND problem_category=?`).get(projectId, historicalCategory);
    binding = { id: randomUUID() };
    database.prepare(`INSERT INTO run_runtime_binding(binding_kind,id,session_id,provider,external_thread_id,compatibility_key,unavailable_at) VALUES('session',?,?,?,?,?,NULL)`)
      .run(binding.id, session.id, 'codex', started.thread.id, week);
  }
  database.prepare("INSERT INTO run_conversation_turn(channel,id,binding_id,resumed) VALUES('agent',?,?,?)").run(invocationId, binding.id, Number(started.resumed));
}

export function problemCategory(database, runId, workflow, role) {
  if (role === 'controller') return 'signal_routing';
  if (workflow === 'diagnosis-v1') return 'unit_test_failure';
  if (isW10ReplyWorkflow(workflow) || ['project-support-v2'].includes(workflow)) {
    return 'troubleshooting_consultation';
  }
  if (workflow === 'project-delegation-v1') {
    const context = database.prepare(`SELECT json_extract(snapshot.manifest_json,'$.problemCategory') AS category
      FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) run JOIN run_context_snapshot snapshot ON snapshot.id=run.context_snapshot_id WHERE run.id=?`).get(runId);
    return context?.category ?? 'project_delegation';
  }
  return workflow;
}
