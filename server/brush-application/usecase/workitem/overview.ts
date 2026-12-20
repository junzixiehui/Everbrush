import { pendingReviews } from '../../../brush-engine/common/attention/index';
import { localProfile } from '../../../../shared/navigation.js';
import { signalDeleteBlocker } from '../../../brush-adaptor/api/queue-delete';
import type { DatabaseSync } from 'node:sqlite';
import { pendingWorkflowApprovals } from '../../../brush-engine/execution/workflow/approvals';
import { signalRoutingRetryAt } from '../../../brush-engine/triage/routing/webhook-routing.js';
import { requirementDocumentWorkflow } from '../../../brush-engine/execution/runtime/project-delegation.js';
import { attentionWorkContext } from '../../../brush-infrastructure/outadaptor/repository/attention';

export function readOverview(database: DatabaseSync) {
  const signals = database.prepare(`SELECT s.id,s.source_id,s.external_event_id,s.received_at,s.status,
    COALESCE(src.name,CASE WHEN alert.signal_id IS NOT NULL THEN '排查流水线-ADX告警'
      WHEN json_extract(sc.payload_json,'$.triggerType')='manual' THEN '手动新增' END,'未归属') AS source_name,c.id AS case_id,c.status AS case_status,
    COALESCE(w.project_id,routed.project_id,b.project_id,CASE WHEN alert.signal_id IS NOT NULL THEN route.project_id END) AS project_id,sc.payload_json,
    routed.id AS routed_work_id,routed.title AS routed_work_title,route.reason AS routing_reason,
    json_extract(routeAudit.detail_json,'$.outcome') AS routing_outcome,
    json_extract(routeAudit.detail_json,'$.retryCount') AS routing_retry_count,
    routeAudit.occurred_at AS routing_attempt_at,
    CASE WHEN s.status='linked' AND c.status IN ('queued','running') THEN EXISTS(
      SELECT 1 FROM log_audit failure WHERE failure.target_kind='signal' AND failure.target_id=s.id
        AND failure.action='signal.routing.completed' AND json_extract(failure.detail_json,'$.outcome')='technical'
    ) ELSE 0 END AS routing_recovered,
    COALESCE(json_extract(sc.payload_json,'$.title'),title.title) AS title
    FROM (SELECT sequence AS rowid,id,routed_source AS source_id,external_event_id,content_hash,payload_ref,received_at,status FROM run_signal WHERE external_event_id IS NOT NULL) s LEFT JOIN cfg_signal_source src ON src.id=s.source_id
    LEFT JOIN (SELECT o.id AS source_id,json_extract(j.value,'$.project_id') AS project_id,json_extract(j.value,'$.credential_hash') AS credential_hash,json_extract(j.value,'$.mode') AS mode FROM cfg_signal_source o,json_each(o.bindings_json) j WHERE 1) b ON b.source_id=s.source_id LEFT JOIN (SELECT id AS signal_id,json_extract(snapshot_json,'$.content.data') AS payload_json FROM run_signal WHERE external_event_id IS NOT NULL) sc ON sc.signal_id=s.id
    LEFT JOIN run_diagnosis c ON c.signal_id=s.id LEFT JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=c.work_item_id
    LEFT JOIN run_assessment route ON route.rowid=(SELECT max(rd.rowid) FROM run_assessment rd WHERE rd.signal_id=s.id)
    LEFT JOIN log_audit routeAudit ON routeAudit.sequence=(SELECT max(a.sequence) FROM log_audit a
      WHERE a.target_kind='signal' AND a.target_id=s.id AND a.action='signal.routing.completed')
    LEFT JOIN (SELECT id AS signal_id,alert_instance_id AS instance_id,alert_kind AS kind,alert_opens_work AS opens_work FROM run_signal WHERE alert_instance_id IS NOT NULL) alert ON alert.signal_id=s.id
    LEFT JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) routed ON routed.id=route.work_item_id AND (routed.scope IN ('webhook-intake','controller-task-intake') OR alert.signal_id IS NOT NULL)
    LEFT JOIN (SELECT id AS signal_id,title,title_model AS model,titled_at AS created_at FROM run_signal WHERE title IS NOT NULL) title ON title.signal_id=s.id
    ORDER BY s.received_at DESC LIMIT 100`).all().map(({ payload_json, routing_retry_count, routing_attempt_at, routing_recovered, ...signal }) => {
    const retryAt = signal.status === 'needs_input' && signal.routing_outcome === 'technical'
      ? signalRoutingRetryAt(routing_attempt_at, routing_retry_count) : null;
    const retry = retryAt !== null ? { state: 'waiting', retryAt }
      : signal.status === 'received' && signal.routing_outcome === 'technical' ? { state: 'queued' }
      : routing_recovered ? { state: 'recovered' } : undefined;
    return { ...signal, ...(signal.status !== 'needs_input' ? { routing_outcome: null } : {}), retry,
      delete_blocker: signalDeleteBlocker(database, String(signal.id)), payload: typeof payload_json === 'string' ? JSON.parse(payload_json) : {} };
  });
  const projects = database.prepare(`SELECT p.id,p.name,p.purpose,p.owner,
    (SELECT r.local_path FROM (SELECT project_id,id AS resource_id,purpose,allowed_actions_json FROM biz_resource WHERE project_id IS NOT NULL) pr JOIN biz_resource r ON r.id=pr.resource_id
    WHERE pr.project_id=p.id AND r.local_path IS NOT NULL ORDER BY r.id LIMIT 1) AS path
    FROM biz_project p WHERE p.archived_at IS NULL ORDER BY p.name`).all();
  const agents = database.prepare(`SELECT DISTINCT av.agent_key AS id,av.role,av.revision FROM (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s
    JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') av ON av.id=s.agent_version_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=s.work_item_id WHERE w.project_id=?
    ORDER BY CASE av.role WHEN 'controller' THEN 1 WHEN 'coordinator' THEN 2 ELSE 3 END`);
  const goals = database.prepare(`SELECT DISTINCT g.id,g.title,g.status FROM biz_goal g
    JOIN biz_criterion c ON c.goal_id=g.id JOIN (SELECT j.value AS criterion_id,o.id AS work_item_id FROM biz_work_item o,json_each(o.criterion_ids) j WHERE 1) l ON l.criterion_id=c.id
    JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=l.work_item_id WHERE w.project_id=? AND c.revision=(
      SELECT max(x.revision) FROM biz_criterion x WHERE x.goal_id=g.id AND x.criterion_key=c.criterion_key)`);
  const sources = database.prepare(`SELECT s.id,s.name,s.enabled,b.mode FROM cfg_signal_source s
    LEFT JOIN (SELECT o.id AS source_id,json_extract(j.value,'$.project_id') AS project_id,json_extract(j.value,'$.credential_hash') AS credential_hash,json_extract(j.value,'$.mode') AS mode FROM cfg_signal_source o,json_each(o.bindings_json) j WHERE 1) b ON b.source_id=s.id ORDER BY s.name`).all();
  const delegations = database.prepare(`SELECT id,project_id,title,status,scope,created_at FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w WHERE scope IN ('manual-delegation','webhook-intake','controller-task-intake') AND NOT EXISTS(SELECT 1 FROM run_diagnosis c WHERE c.work_item_id=w.id) ORDER BY created_at DESC LIMIT 100`).all();
  const reviews = pendingReviews(database,localProfile.mis);
  const goalAttention = reviews.filter(row=>row.goal_id).map(({id,goal_id,title,created_at})=>({id,goal_id,title,created_at}));
  const workReviews = database.prepare(`SELECT d.id,d.version,w.project_id,d.request_json
    FROM biz_decision d JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=d.work_item_id
    WHERE d.kind='input' AND d.status='pending' AND json_extract(d.request_json,'$.category')='work_review'
    AND json_extract(d.request_json,'$.issueStatus')='pending' AND w.status NOT IN ('completed','cancelled') AND w.owner=?`).all(localProfile.mis)
    .map(({ request_json, ...item }) => ({ ...item, detail: JSON.parse(String(request_json)).evidence }));
  const checkpoints = database.prepare("SELECT 1 FROM sqlite_schema WHERE name='biz_work_item'").get()
    ? database.prepare("SELECT project_id,milestones_json FROM biz_work_item WHERE milestones_json<>'[]'").all() : [];
  const reports = database.prepare(`SELECT w.project_id,c.id,c.status,a.occurred_at FROM log_audit a
    JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=a.target_id JOIN run_diagnosis c ON c.id=json_extract(a.detail_json,'$.caseId')
    WHERE a.target_kind='work_item' AND a.action='work.observed' ORDER BY a.occurred_at DESC`).all();
  const requirementClarifications = database.prepare(`WITH clarifications AS (
    SELECT c.id, c.work_item_id, c.run_id, w.title, w.project_id, p.name AS project_name, c.finished_at AS revision, r.status,
      json_extract(c.result_json, '$.summary') AS summary,
      json_extract(c.result_json, '$.recommendation') AS report,
      json_extract(c.result_json, '$.clarificationQuestions') AS questions_json,
      json_extract(c.result_json, '$.stage') AS stage_json,
      CASE WHEN r.status='failed' THEN c.error END AS error,
      (SELECT json_extract(reply.payload_json, '$.answer') FROM (SELECT coalesce(legacy_sequence,sequence) AS sequence,event_key,work_item_id,invocation_id,type AS event_type,payload_json,occurred_at FROM log_timeline WHERE stream='application') reply
        WHERE reply.work_item_id=w.id AND reply.event_type='requirement.clarification.replied'
        ORDER BY reply.occurred_at DESC,reply.sequence DESC LIMIT 1) AS last_reply,
      row_number() OVER (PARTITION BY w.owner, COALESCE((
        SELECT json_extract(e.value, '$.id') FROM json_each(c.evidence_json) e
        WHERE json_extract(e.value, '$.id') LIKE 'km-%' ORDER BY e.key LIMIT 1
      ), w.id) ORDER BY c.created_at DESC, c.id DESC) AS latest
    FROM run_diagnosis c JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=c.work_item_id
    JOIN biz_project p ON p.id=w.project_id
    WHERE r.workflow_version_id=? AND w.status='active' AND w.owner='local-user'
      AND c.queue_deleted_at IS NULL AND c.result_json IS NOT NULL AND p.archived_at IS NULL
  ) SELECT id,work_item_id,run_id,title,project_id,project_name,revision,status,summary,report,questions_json,stage_json,error,last_reply FROM clarifications
    WHERE latest=1 AND status IN ('waiting_input','queued','running','failed') ORDER BY revision DESC`)
    .all(requirementDocumentWorkflow).map(({ questions_json, work_item_id, run_id, ...item }) => {
      const { employeeName, skills } = attentionWorkContext(database, String(work_item_id), String(run_id));
      return { ...item, employee_name: employeeName, skills,
        questions: typeof questions_json === 'string' ? JSON.parse(questions_json) : null };
    });
  const requirementDeliveries = database.prepare(`WITH latest AS (
    SELECT r.id,r.status,w.title,json_extract(c.manifest_json,'$.intakeCaseId') AS caseId,
      row_number() OVER (PARTITION BY r.work_item_id ORDER BY r.created_at DESC,r.rowid DESC) AS position
    FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r JOIN run_context_snapshot c ON c.id=r.context_snapshot_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=r.work_item_id
    WHERE c.scope_key LIKE 'w06-delivery:%' AND w.owner='local-user' AND w.status='active'
  ) SELECT latest.id,latest.caseId,latest.title,latest.status,s.step_key AS stage,
    coalesce(json_extract(a.result_json,'$.output.summary'),json_extract(a.result_json,'$.error')) AS summary,
    json_extract(a.result_json,'$.output.recommendation') AS report
    FROM latest LEFT JOIN run_workflow_step s ON s.id=(SELECT id FROM run_workflow_step WHERE run_id=latest.id ORDER BY rowid DESC LIMIT 1)
    LEFT JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') a ON a.id=(SELECT id FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') WHERE step_id=s.id ORDER BY attempt_no DESC LIMIT 1)
    LEFT JOIN biz_decision d ON d.id=s.id
    WHERE position=1 AND (latest.status IN ('queued','running','failed','unknown')
      OR (latest.status='succeeded' AND s.step_key='verification' AND s.status='succeeded'
        AND d.status='resolved' AND json_extract(d.answer_json,'$.effect')='continue'
        AND json_extract(a.result_json,'$.output.integrationPassed')=1))`).all();
  const removedAttentionIds = database.prepare(`SELECT target_id FROM log_audit
    WHERE actor=? AND action='attention.card_removed' AND target_kind='attention_card'`)
    .all(localProfile.mis).map(row => row.target_id);
  const attentionSkills = Object.fromEntries(reviews.filter(row => row.case_id && row.work_item_id).map(row => {
    const diagnosis = database.prepare('SELECT run_id FROM run_diagnosis WHERE id=?').get(row.case_id);
    return [row.case_id, attentionWorkContext(database, String(row.work_item_id), String(diagnosis?.run_id ?? '')).skills];
  }));
  return { signals, sources, delegations, goalAttention, workReviews, requirementClarifications, requirementDeliveries, removedAttentionIds, attentionSkills,
    workflowApprovals: pendingWorkflowApprovals(database,localProfile.mis), projects: projects.map(project => ({
    ...project, agents: agents.all(project.id), goals: goals.all(project.id),
    milestones: checkpoints.filter(row=>row.project_id===project.id).flatMap(row=>JSON.parse(String(row.milestones_json))),
    workReports: reports.filter(row=>row.project_id===project.id)
  })) };
}
