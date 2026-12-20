import { executionDeleteBlocker } from './queue-delete';
import { sessionExecutions } from '../../brush-infrastructure/outadaptor/repository/session-executions.js';
import { runArtifacts, isGeneratedEvidence } from '../../brush-engine/common/artifact/index';
import { workJourney } from '../../brush-application/usecase/workitem/work-journey.js';
import { configuredAttemptFailure, w06InterruptionRetry } from '../../brush-engine/business/requirement/w06-interruption-retry';

const caseUpdatedAt = `max(c.created_at,coalesce(c.finished_at,c.created_at),
  coalesce((SELECT max(max(coalesce(attempt.started_at,invocation.started_at,c.created_at),coalesce(attempt.finished_at,c.created_at)))
    FROM run_workflow_step step JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') attempt ON attempt.step_id=step.id
    LEFT JOIN run_agent_invocation invocation ON invocation.id=attempt.invocation_id WHERE step.run_id=c.run_id),c.created_at),
  coalesce((SELECT max(max(attention.created_at,coalesce(attention.resolved_at,attention.created_at),coalesce(attention.superseded_at,attention.created_at)))
    FROM biz_attention attention WHERE attention.case_id=c.id),c.created_at),
  coalesce((SELECT max(coalesce(reply.finished_at,reply.created_at)) FROM (SELECT snapshot_id,run_id,group_id,source_message_id,body,state,created_at,finished_at,server_message_id,error FROM run_external_delivery WHERE channel='group') reply WHERE reply.run_id=c.run_id),c.created_at))`;

export function projectSessions(database, projectId) {
  const executions = database.prepare(`SELECT cases.id, work.title, cases.status, cases.created_at
    FROM ${sessionExecutions} execution JOIN run_diagnosis cases ON cases.run_id=execution.run_id
    JOIN biz_work_item work ON work.id=cases.work_item_id AND work.input_id IS NULL
    WHERE execution.session_id=? ORDER BY cases.created_at DESC LIMIT 20`);
  return database.prepare(`SELECT sessions.id,sessions.problem_category,count(execution.run_id) AS execution_count
    FROM run_session sessions JOIN ${sessionExecutions} execution ON execution.session_id=sessions.id
    JOIN run_diagnosis cases ON cases.run_id=execution.run_id
    WHERE sessions.channel='project' AND sessions.project_id=? GROUP BY sessions.id ORDER BY sessions.problem_category`).all(projectId)
    .map(session => ({ ...session, executions: executions.all(session.id) }));
}

export function listCases(database, projectId) {
  const query = database.prepare(`SELECT c.id,c.work_item_id,c.signal_id,c.status,c.error,c.created_at,c.finished_at,w.title,w.status AS work_status,w.created_at AS work_created_at,${caseUpdatedAt} AS updated_at,
    CASE WHEN w.status='completed' THEN coalesce((SELECT max(decided_at) FROM biz_acceptance
      WHERE work_item_id=w.id AND subject_version=w.version AND verdict='accepted'),
      c.finished_at) END AS work_completed_at,
    coalesce(json_extract(d.manifest_json,'$.result'),c.result_json) AS result_json,
    coalesce(json_extract(c.result_json,'$.stage'),(SELECT json_extract(ctx.manifest_json,'$.goalExecution.stage') FROM run_context_snapshot ctx WHERE ctx.id=r.context_snapshot_id)) AS stage_json,
    CASE WHEN w.scope='goal-execution' AND w.status='awaiting_acceptance' THEN
      (SELECT json_extract(detail_json,'$.proposal.stage') FROM log_audit WHERE target_kind='goal' AND action='goal.proposed'
        AND json_extract(detail_json,'$.caseId')=c.id ORDER BY sequence DESC LIMIT 1) END AS proposed_stage_json,
    json_extract(c.result_json,'$.clarificationReady') AS clarification_ready,
    w.scope='goal-execution' AS goal_execution,
    s.external_event_id,w.project_id,p.name AS project_name,a.id AS attention_id,a.created_at AS attention_created_at,d.id AS delivery_snapshot_id,
    a.assignee_id AS acceptance_assignee,
    (SELECT CASE WHEN json_type(ctx.manifest_json,'$.goalExecution.continuation')='object'
      THEN w.status='awaiting_acceptance' ELSE json_extract(ctx.manifest_json,'$.goalExecution.review') END
      FROM run_context_snapshot ctx WHERE ctx.id=r.context_snapshot_id) AS goal_review,
    (SELECT json_extract(ctx.manifest_json,'$.goalExecution.fieldCheck') FROM run_context_snapshot ctx WHERE ctx.id=r.context_snapshot_id) AS goal_field_check,
    (SELECT agent_version_id FROM run_workflow_step WHERE run_id=r.id AND step_key='specialist' ORDER BY rowid DESC LIMIT 1) AS specialist_version,
    (SELECT step_key FROM run_workflow_step WHERE run_id=r.id AND status='running' ORDER BY rowid DESC LIMIT 1) AS active_step,
    r.id AS run_id,r.status AS run_status,(SELECT min(coalesce(attempt.started_at, invocation.started_at)) FROM run_workflow_step step
      JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') attempt ON attempt.step_id=step.id
      LEFT JOIN run_agent_invocation invocation ON invocation.id=attempt.invocation_id
      WHERE step.run_id=r.id AND (c.finished_at IS NULL OR coalesce(attempt.started_at, invocation.started_at)<=c.finished_at)) AS started_at,
    r.workflow_version_id,f.name AS workflow_name,e.name AS employee_name,
    EXISTS(SELECT 1 FROM run_context_snapshot ctx WHERE ctx.id=r.context_snapshot_id
      AND json_type(ctx.manifest_json,'$.deliveryRetry')='object') AS retry_run,
    EXISTS(SELECT 1 FROM (SELECT snapshot_id,run_id,group_id,source_message_id,body,state,created_at,finished_at,server_message_id,error FROM run_external_delivery WHERE channel='group') reply WHERE reply.run_id=c.run_id AND reply.state IN ('queued','sending')) AS reply_pending,
    session.session_id,session.problem_category,session.session_resumed
    FROM run_diagnosis c JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=c.work_item_id
    LEFT JOIN biz_attention a ON a.case_id=c.id AND a.subject_version=w.version AND a.status='Pending' AND a.superseded_at IS NULL AND a.delivery_snapshot_id IS NOT NULL AND a.assignee_id='local-user' AND w.owner=a.assignee_id AND w.status='awaiting_acceptance'
    LEFT JOIN (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') d ON d.id=a.delivery_snapshot_id
    JOIN biz_project p ON p.id=w.project_id
    JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') f ON f.id=r.workflow_version_id
    LEFT JOIN ${sessionExecutions} session ON session.run_id=r.id AND session.project_id=w.project_id
    JOIN biz_assignment assignment ON assignment.id=r.assignment_id JOIN cfg_digital_employee e ON e.id=assignment.employee_id
    JOIN (SELECT sequence AS rowid,id,routed_source AS source_id,external_event_id,content_hash,payload_ref,received_at,status FROM run_signal WHERE external_event_id IS NOT NULL) s ON s.id=c.signal_id
    WHERE c.queue_deleted_at IS NULL ${projectId === undefined ? 'ORDER BY updated_at DESC,c.id' : 'AND w.project_id=? ORDER BY c.created_at DESC'}`);
  return (projectId === undefined ? query.all() : query.all(projectId))
    .map(item => ({ ...item, delete_blocker: executionDeleteBlocker(database, item.id) }));
}
export function caseDetail(database, id, cursor, logMode = 'key') {
  const diagnosis = database.prepare(`SELECT c.*,${caseUpdatedAt} AS updated_at,w.title,w.status AS work_status,a.id AS attention_id,d.id AS delivery_snapshot_id,
    d.subject_version AS delivery_version,
    coalesce(json_extract(c.result_json,'$.stage'),json_extract(ctx.manifest_json,'$.goalExecution.stage')) AS stage_json,
    json_extract(c.result_json,'$.clarificationReady') AS clarification_ready,
    w.scope='goal-execution' AS goal_execution,
    CASE WHEN json_type(ctx.manifest_json,'$.goalExecution.continuation')='object'
      THEN w.status='awaiting_acceptance' ELSE json_extract(ctx.manifest_json,'$.goalExecution.review') END AS goal_review,
    json_extract(ctx.manifest_json,'$.goalExecution.fieldCheck') AS goal_field_check,
    (SELECT count(*) FROM (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') snapshot WHERE snapshot.work_item_id=w.id AND snapshot.id IS NOT d.id) AS previous_delivery_count,
    w.project_id,p.name AS project_name,r.context_snapshot_id,ctx.revision AS context_version,r.workflow_version_id,f.name AS workflow_name,e.name AS employee_name,
    json_extract(d.manifest_json,'$.result') AS submitted_result,
    json_extract(d.manifest_json,'$.sourceEvidence') AS submitted_evidence,
    session.session_id,session.problem_category,session.session_resumed,
    json_extract(ctx.manifest_json,'$.deliveryRetry.reason') AS retry_reason FROM run_diagnosis c
    JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=c.work_item_id
    JOIN biz_project p ON p.id=w.project_id
    JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') f ON f.id=r.workflow_version_id
    LEFT JOIN ${sessionExecutions} session ON session.run_id=r.id AND session.project_id=w.project_id
    JOIN run_context_snapshot ctx ON ctx.id=r.context_snapshot_id
    JOIN biz_assignment assignment ON assignment.id=r.assignment_id JOIN cfg_digital_employee e ON e.id=assignment.employee_id
    LEFT JOIN biz_attention a ON a.case_id=c.id AND a.subject_version=w.version AND a.status='Pending' AND a.superseded_at IS NULL AND a.delivery_snapshot_id IS NOT NULL AND a.assignee_id='local-user' AND w.owner=a.assignee_id AND w.status='awaiting_acceptance'
    LEFT JOIN (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') d ON d.id=coalesce(a.delivery_snapshot_id,(SELECT x.delivery_snapshot_id
      FROM biz_acceptance x WHERE x.work_item_id=w.id AND x.subject_version=w.version AND x.verdict='accepted' ORDER BY x.decided_at DESC LIMIT 1),
      (SELECT discarded.delivery_snapshot_id FROM biz_attention discarded WHERE w.status='cancelled'
        AND discarded.case_id=c.id AND discarded.subject_version=w.version AND discarded.superseded_at IS NOT NULL))
    WHERE c.id=?`).get(id);
  if (!diagnosis) return null;
  const steps = database.prepare(`SELECT r.step_key,r.status,r.executor_kind,coalesce(a.executor_ref,r.executor_ref) AS executor_ref,
    agent.id AS agent_version_id,agent.display_name AS agent_name,
    coalesce(a.started_at,i.started_at) AS started_at,coalesce(a.finished_at,i.finished_at) AS finished_at,
    i.id AS invocation_id,i.codex_turn_id,coalesce(binding.external_thread_id,s.codex_thread_id) AS codex_thread_id,
    a.result_json,u.model,u.input_tokens,u.output_tokens,u.measurement_scope FROM run_workflow_step r
    LEFT JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') a ON a.step_id=r.id AND a.attempt_no=(SELECT max(b.attempt_no) FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') b WHERE b.step_id=r.id)
    LEFT JOIN run_agent_invocation i ON i.id=a.invocation_id
    LEFT JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') agent ON agent.id=r.agent_version_id
    LEFT JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s ON s.id=i.session_id LEFT JOIN log_model_usage u ON u.invocation_id=i.id
    LEFT JOIN (SELECT id AS invocation_id,binding_id,resumed FROM run_conversation_turn WHERE channel='agent') turn ON turn.invocation_id=i.id
    LEFT JOIN (SELECT id,session_id,provider,external_thread_id,compatibility_key,unavailable_at FROM run_runtime_binding WHERE binding_kind='session') binding ON binding.id=turn.binding_id
    WHERE r.run_id=? ORDER BY CASE r.step_key WHEN 'collect' THEN 0 WHEN 'controller' THEN 1 WHEN 'coordinator' THEN 2 ELSE 3 END,r.rowid`).all(diagnosis.run_id);
  const logs = database.prepare(`SELECT l.sequence,l.channel,l.event_type,p.content,l.received_at,a.role,
    l.invocation_id, step.step_key, step.run_id, attempt.attempt_no,
    coalesce(json_extract(attempt.result_json,'$.error'),
      CASE WHEN json_extract(attempt.result_json,'$.passed')=0
        THEN coalesce(json_extract(attempt.result_json,'$.output.summary'),'本轮未通过，执行器未返回具体原因。') END) AS attempt_error
    FROM log_execution l JOIN log_payload p ON p.id=l.payload_id LEFT JOIN run_agent_invocation i ON i.id=l.invocation_id
    LEFT JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') attempt ON attempt.invocation_id=i.id
    LEFT JOIN run_workflow_step step ON step.id=attempt.step_id
    LEFT JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') a ON a.id=i.session_id WHERE (a.work_item_id=? OR (l.invocation_id IS NULL AND l.connection_id IN
    (SELECT i2.connection_id FROM run_agent_invocation i2 JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s2 ON s2.id=i2.session_id WHERE s2.work_item_id=?)))
    AND l.sequence>? AND (?='all' OR (?='key' AND l.event_type NOT LIKE '%/delta') OR (?='actions' AND (
      l.event_type IN ('application.input','codex.thread.workspace','turn/completed','diagnosis.failed','routing.applied','planning.evidence.collected','error')
      OR (l.event_type IN ('item/started','item/completed') AND json_extract(p.content,'$.item.type')
        IN ('commandExecution','mcpToolCall','dynamicToolCall','webSearch','fileChange'))
      OR (l.event_type='item/completed' AND json_extract(p.content,'$.item.type')='agentMessage')
    ))) ORDER BY l.sequence LIMIT 101`)
    .all(diagnosis.work_item_id, diagnosis.work_item_id, cursor, logMode, logMode, logMode);
  const hasMoreLogs = logs.length > 100;
  if (hasMoreLogs) logs.pop();
  const signal = database.prepare(`SELECT signal.id,content.payload_json,signal.received_at FROM (SELECT id AS signal_id,json_extract(snapshot_json,'$.content.data') AS payload_json FROM run_signal WHERE external_event_id IS NOT NULL) content JOIN (SELECT sequence AS rowid,id,routed_source AS source_id,external_event_id,content_hash,payload_ref,received_at,status FROM run_signal WHERE external_event_id IS NOT NULL) signal ON signal.id=content.signal_id WHERE content.signal_id=?`).get(diagnosis.signal_id);
  const route = database.prepare(`SELECT rule_id,reason,decided_by,invocation_id FROM run_assessment WHERE signal_id=? ORDER BY rowid DESC LIMIT 1`).get(diagnosis.signal_id);
  const routeEvent = database.prepare(`SELECT detail_json,occurred_at FROM log_audit
    WHERE target_kind='signal' AND target_id=? AND action='signal.routing.completed' ORDER BY sequence DESC LIMIT 1`).get(diagnosis.signal_id);
  const routeRun = routeEvent && JSON.parse(routeEvent.detail_json);
  const routingWorkflow = routeRun?.workflowVersionId && database.prepare(`SELECT name FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') WHERE id=?`).get(routeRun.workflowVersionId);
  const routingAgent = routeRun?.agentVersionId && database.prepare(`SELECT display_name FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') WHERE id=?`).get(routeRun.agentVersionId);
  const routeTrace = routeRun && {
    decidedAt: routeEvent.occurred_at, workflow: routingWorkflow?.name, workflowVersionId: routeRun.workflowVersionId,
    agent: routingAgent?.display_name, agentVersionId: routeRun.agentVersionId,
    model: routeRun.model ?? database.prepare(`SELECT model FROM (SELECT id AS signal_id,title,title_model AS model,titled_at AS created_at FROM run_signal WHERE title IS NOT NULL) WHERE signal_id=?`).get(diagnosis.signal_id)?.model,
    threadId: routeRun.threadId, turnId: routeRun.turnId, resumed: routeRun.resumed, week: routeRun.week,
  };
  const acceptance = database.prepare(`SELECT a.id,a.decided_by,a.decided_at,a.delivery_snapshot_id FROM biz_acceptance a JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=a.work_item_id
    WHERE w.id=? AND a.subject_version=w.version AND a.verdict='accepted' ORDER BY a.decided_at DESC LIMIT 1`).get(diagnosis.work_item_id);
  const configurationReadback = database.prepare(`SELECT a.result_json FROM run_workflow_step s JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') a ON a.step_id=s.id
    WHERE s.run_id=? AND s.step_key='read-configuration' ORDER BY a.attempt_no DESC LIMIT 1`).get(diagnosis.run_id);
  const configurationTrial = configurationReadback && database.prepare(`SELECT c.id,c.status,w.status AS workStatus FROM run_diagnosis c
    JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=c.work_item_id JOIN run_context_snapshot x ON x.id=r.context_snapshot_id
    WHERE json_extract(x.manifest_json,'$.configurationCaseId')=? ORDER BY c.created_at DESC LIMIT 1`).get(diagnosis.id);
  const requirementDelivery = diagnosis.workflow_version_id === 'delivery-document-v1'
    ? database.prepare(`SELECT r.id,r.status,s.step_key AS step,a.result_json,
        (SELECT json_extract(detail_json,'$.error') FROM log_audit WHERE target_id=s.id
          AND action='workflow.agent.blocked' ORDER BY sequence DESC LIMIT 1) AS preparation_error
        FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r JOIN run_context_snapshot cs ON cs.id=r.context_snapshot_id
        LEFT JOIN run_workflow_step s ON s.id=(SELECT id FROM run_workflow_step WHERE run_id=r.id ORDER BY rowid DESC LIMIT 1)
        LEFT JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') a ON a.id=(SELECT id FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') WHERE step_id=s.id ORDER BY attempt_no DESC LIMIT 1)
        WHERE cs.scope_key=?
        ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1`).get('w06-delivery:' + diagnosis.run_id)
    : null;
  const delivery = requirementDelivery && {
    id: requirementDelivery.id, status: requirementDelivery.status, step: requirementDelivery.step,
    error: requirementDelivery.status === 'failed' || requirementDelivery.status === 'unknown'
      ? requirementDelivery.preparation_error || configuredAttemptFailure(JSON.parse(requirementDelivery.result_json ?? '{}'))
      : undefined,
    retry: w06InterruptionRetry(database, requirementDelivery.id),
  };
  return { ...diagnosis, requirementDelivery: delivery, configurationReadback: configurationReadback && JSON.parse(configurationReadback.result_json),
    configurationTrial, result_json: diagnosis.submitted_result ?? diagnosis.result_json, submitted_result: undefined,
    acceptance, route, routeTrace, signalReceivedAt: signal.received_at,
    journey: workJourney(database, diagnosis.work_item_id, signal, route, routeTrace),
    artifacts: runArtifacts(database, diagnosis.run_id, diagnosis.delivery_snapshot_id).map(({ content, ...metadata }) => metadata),
    evidence: JSON.parse(diagnosis.submitted_evidence ?? diagnosis.evidence_json).filter(item => !isGeneratedEvidence(item)).map(({ content, ...metadata }) => metadata),
    evidence_json: undefined, submitted_evidence: undefined, signal: JSON.parse(signal.payload_json), steps, logs, hasMoreLogs, nextCursor: logs.at(-1)?.sequence ?? cursor };
}
export function caseEvidence(database, id, evidenceId, snapshotId) {
  if (snapshotId) {
    const snapshot = database.prepare(`SELECT d.manifest_json FROM (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') d
      JOIN run_diagnosis c ON c.work_item_id=d.work_item_id WHERE c.id=? AND d.id=?`).get(id, snapshotId);
    return snapshot ? JSON.parse(snapshot.manifest_json).sourceEvidence?.find(item => item.id === evidenceId) : null;
  }
  const diagnosis = database.prepare(`SELECT coalesce(json_extract(d.manifest_json,'$.sourceEvidence'),c.evidence_json) AS evidence_json
    FROM run_diagnosis c JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=c.work_item_id
    LEFT JOIN (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') d ON d.id=(SELECT x.id FROM (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') x
      WHERE x.work_item_id=w.id AND x.subject_version=w.version ORDER BY x.created_at DESC LIMIT 1)
    WHERE c.id=?`).get(id);
  return diagnosis ? JSON.parse(diagnosis.evidence_json).find(item => item.id === evidenceId) : null;
}

export function caseArtifact(database, id, artifactId, snapshotId) {
  const diagnosis = database.prepare("SELECT run_id,work_item_id FROM run_diagnosis WHERE id=?").get(id);
  if (!diagnosis) return null;
  let runId = diagnosis.run_id;
  if (snapshotId) {
    const snapshot = database.prepare(`SELECT manifest_json FROM (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') WHERE id=? AND work_item_id=?`).get(snapshotId, diagnosis.work_item_id);
    if (!snapshot) return null;
    const reference = JSON.parse(snapshot.manifest_json).evidence?.find(item => item.artifactId === artifactId);
    if (!reference) return null;
    runId = database.prepare(`SELECT step.run_id FROM biz_artifact a JOIN run_agent_invocation i ON i.id=a.invocation_id
      JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s ON s.id=i.session_id JOIN run_workflow_step step ON step.id=s.step_id WHERE a.id=?`).get(artifactId)?.run_id;
  }
  return runArtifacts(database, runId, snapshotId).find(item => item.id === artifactId) ?? null;
}

export function caseDeliveries(database, caseId) {
  const diagnosis = database.prepare("SELECT work_item_id FROM run_diagnosis WHERE id=?").get(caseId);
  if (!diagnosis) return null;
  const snapshots = database.prepare(`SELECT id,subject_version,created_at,manifest_json FROM (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot')
    WHERE work_item_id=? ORDER BY subject_version DESC,created_at DESC,id DESC`).all(diagnosis.work_item_id);
  const acceptances = database.prepare(`SELECT id,delivery_snapshot_id,verdict,decided_at,decided_by,reason FROM biz_acceptance
    WHERE work_item_id=? ORDER BY decided_at DESC,id DESC`).all(diagnosis.work_item_id);
  return { snapshots: snapshots.map(({ manifest_json, ...snapshot }) => {
    const { sourceEvidence, ...manifest } = JSON.parse(manifest_json);
    const artifactId = manifest.evidence?.[0]?.artifactId;
    const run = artifactId && database.prepare(`SELECT step.run_id FROM biz_artifact a JOIN run_agent_invocation i ON i.id=a.invocation_id
      JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s ON s.id=i.session_id JOIN run_workflow_step step ON step.id=s.step_id WHERE a.id=?`).get(artifactId);
    return { ...snapshot, ...manifest, artifacts: run ? runArtifacts(database, run.run_id, snapshot.id).map(({ content, ...reference }) => reference) : [],
      sourceEvidence: sourceEvidence?.filter(item => !isGeneratedEvidence(item)).map(({ content, ...reference }) => reference) ?? [] };
  }), acceptances };
}
