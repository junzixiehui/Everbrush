CREATE TABLE "biz_acceptance" (
 id TEXT PRIMARY KEY NOT NULL, work_item_id TEXT REFERENCES biz_work_item(id), goal_id TEXT REFERENCES biz_goal(id),
 subject_version INTEGER NOT NULL CHECK(subject_version > 0), verdict TEXT NOT NULL CHECK(verdict IN ('accepted','rejected')),
 decided_by TEXT NOT NULL, reason TEXT NOT NULL, decided_at INTEGER NOT NULL, delivery_snapshot_id TEXT REFERENCES biz_submission(id), evidence_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(evidence_ids) AND json_type(evidence_ids)='array'),
 CHECK((goal_id IS NOT NULL) != (work_item_id IS NOT NULL))
);

CREATE TABLE biz_artifact (
 id TEXT PRIMARY KEY NOT NULL, invocation_id TEXT NOT NULL REFERENCES run_agent_invocation(id), kind TEXT NOT NULL,
 storage_key TEXT NOT NULL UNIQUE, content_hash TEXT NOT NULL, created_at INTEGER NOT NULL
, file_path TEXT, file_content TEXT, file_sha256 TEXT);

CREATE TABLE "biz_assignment" (
 id TEXT PRIMARY KEY NOT NULL, work_item_id TEXT NOT NULL REFERENCES biz_work_item(id),
 employee_id TEXT NOT NULL REFERENCES cfg_digital_employee(id), coordinator_version_id TEXT REFERENCES sys_object_version(agent_id),
 assigned_at INTEGER NOT NULL, ended_at INTEGER
);

CREATE TABLE "biz_attention" (
 id TEXT PRIMARY KEY,
 type TEXT NOT NULL CHECK(type='DECISION_REQUIRED'),
 decision_kind TEXT NOT NULL CHECK(decision_kind='RESULT_CONFIRMATION'),
 work_item_id TEXT REFERENCES biz_work_item(id),
 case_id TEXT REFERENCES run_diagnosis(id),
 subject_version INTEGER NOT NULL,
 assignee_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('Pending','Resolved')),
 response_acceptance_id TEXT REFERENCES biz_acceptance(id),
 created_at INTEGER NOT NULL,
 resolved_at INTEGER,
 superseded_at INTEGER,
 delivery_snapshot_id TEXT REFERENCES biz_submission(id),
 goal_id TEXT REFERENCES biz_goal(id),
 CHECK((status='Resolved')=(response_acceptance_id IS NOT NULL AND resolved_at IS NOT NULL)),
 CHECK((goal_id IS NOT NULL AND case_id IS NULL AND work_item_id IS NULL)
    OR (goal_id IS NULL AND case_id IS NOT NULL AND work_item_id IS NOT NULL)),
 UNIQUE(case_id,subject_version),
 UNIQUE(goal_id,subject_version)
);

CREATE TABLE biz_authorization (
 id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES biz_project(id), work_item_id TEXT,
 granted_by TEXT NOT NULL, scope_json TEXT NOT NULL CHECK(json_valid(scope_json)), granted_at INTEGER NOT NULL,
 expires_at INTEGER, revoked_at INTEGER,
 FOREIGN KEY(work_item_id, project_id) REFERENCES biz_work_item(id, project_id)
);

CREATE TABLE biz_business_task (
 id TEXT PRIMARY KEY NOT NULL, task_key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, objective TEXT NOT NULL,
 input_schema_json TEXT NOT NULL CHECK(json_valid(input_schema_json)),
 output_schema_json TEXT NOT NULL CHECK(json_valid(output_schema_json)),
 acceptance_rules_json TEXT NOT NULL CHECK(json_valid(acceptance_rules_json)),
 constraints_json TEXT NOT NULL CHECK(json_valid(constraints_json)),
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
, purpose TEXT NOT NULL DEFAULT '');

CREATE TABLE biz_capability_release(
 id TEXT PRIMARY KEY,proposal_id TEXT NOT NULL REFERENCES biz_improvement_proposal(id),
 target_type TEXT NOT NULL,target_id TEXT NOT NULL,previous_version TEXT NOT NULL,release_version TEXT NOT NULL,
 scope TEXT NOT NULL CHECK(length(trim(scope))>0),evaluation_ref TEXT NOT NULL,approval_ref TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('approved','monitoring','verified','rolled_back')),
 activation_ref TEXT,observation_json TEXT CHECK(observation_json IS NULL OR json_valid(observation_json)),
 rollback_ref TEXT,created_at INTEGER NOT NULL,released_at INTEGER,
 CHECK(previous_version<>release_version),CHECK(status='approved' OR (activation_ref IS NOT NULL AND released_at IS NOT NULL)),
 CHECK(status<>'rolled_back' OR rollback_ref IS NOT NULL)
) STRICT;

CREATE TABLE biz_criterion (
 id TEXT PRIMARY KEY NOT NULL, goal_id TEXT REFERENCES biz_goal(id), work_item_id TEXT REFERENCES biz_work_item(id),
 criterion_key TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0), requirement TEXT NOT NULL,
 verification TEXT NOT NULL, required INTEGER NOT NULL CHECK(required IN (0,1)),
 CHECK((goal_id IS NOT NULL) != (work_item_id IS NOT NULL))
);

CREATE TABLE biz_decision (
 id TEXT PRIMARY KEY NOT NULL, work_item_id TEXT REFERENCES biz_work_item(id), goal_id TEXT REFERENCES biz_goal(id),
 kind TEXT NOT NULL CHECK(kind IN ('input','scope','authorization','acceptance','routing')),
 request_json TEXT NOT NULL CHECK(json_valid(request_json)), status TEXT NOT NULL CHECK(status IN ('pending','resolved','expired')),
 answer_json TEXT CHECK(answer_json IS NULL OR json_valid(answer_json)), decided_by TEXT, decided_at INTEGER,
 version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0)
);

CREATE TABLE biz_evidence (
 id TEXT PRIMARY KEY NOT NULL, criterion_id TEXT NOT NULL REFERENCES biz_criterion(id), artifact_id TEXT NOT NULL REFERENCES biz_artifact(id),
 explanation TEXT NOT NULL, verdict TEXT NOT NULL CHECK(verdict IN ('supports','contradicts','insufficient')),
 created_at INTEGER NOT NULL, UNIQUE(criterion_id, artifact_id)
);

CREATE TABLE biz_evolution_issue (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL, subject TEXT NOT NULL, category TEXT NOT NULL,
 title TEXT NOT NULL, owner TEXT NOT NULL CHECK(owner IN ('self-evolution','product-evolution')),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','observing','excluded','improving','verifying','monitoring','resolved','recurred')),
 criteria TEXT NOT NULL, impact TEXT, root_cause TEXT, priority INTEGER NOT NULL DEFAULT 0, created_at INTEGER, resolved_at INTEGER, UNIQUE(project_id,subject,category)
) STRICT;

CREATE TABLE biz_goal (
 id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, owner TEXT NOT NULL, deadline INTEGER,
 version INTEGER NOT NULL CHECK(version > 0), status TEXT NOT NULL CHECK(status IN ('active','awaiting_acceptance','completed','cancelled'))
, business_owner TEXT, product_owner TEXT, upstream_dependencies TEXT, contexts_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(contexts_json) AND json_type(contexts_json)='array'));

CREATE TABLE "biz_improvement_proposal" (
  id TEXT PRIMARY KEY,
  source_id TEXT CHECK(source_id IS NOT NULL OR issue_id IS NOT NULL) REFERENCES log_evolution_occurrence(source_id),
  kind TEXT NOT NULL CHECK(kind IN ('skill','prompt','experience','knowledge','workflow','employee','product','system','automation','memory','page')),
  project_id TEXT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  applicability TEXT NOT NULL,
  verification TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','dismissed')),
  actor TEXT,
  decided_at INTEGER,
  created_at INTEGER NOT NULL
, issue_id TEXT REFERENCES biz_evolution_issue(id), target_type TEXT, target_id TEXT, baseline_version TEXT, candidate_version TEXT, expected_effect TEXT, work_item_id TEXT REFERENCES biz_work_item(id), evaluation_ref TEXT, decision_json TEXT CHECK(decision_json IS NULL OR json_valid(decision_json)), decision_actor TEXT, decision_at INTEGER) STRICT;

CREATE TABLE biz_project (
 id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, purpose TEXT NOT NULL,
 owner TEXT NOT NULL, rules_json TEXT NOT NULL CHECK(json_valid(rules_json)),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0), archived_at INTEGER, created_at INTEGER NOT NULL
, employee_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(employee_ids) AND json_type(employee_ids)='array'));

CREATE TABLE biz_requirement(
 requirement_id TEXT PRIMARY KEY,
 revision INTEGER,
 project_id TEXT,
 title TEXT,
 version INTEGER,
 current_json TEXT CHECK(current_json IS NULL OR json_valid(current_json)),
 space_id INTEGER,issue_id INTEGER,source_json TEXT CHECK(source_json IS NULL OR json_valid(source_json)),
 source_key TEXT UNIQUE,disposition TEXT CHECK(disposition IN ('archived','deleted')),recorded_at INTEGER,
 UNIQUE(space_id,issue_id),
 CHECK((space_id IS NULL)=(issue_id IS NULL) AND (space_id IS NULL)=(source_json IS NULL)),
 FOREIGN KEY(requirement_id,revision) REFERENCES sys_object_version(requirement_id,version) DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE TABLE biz_requirement_document (
 id TEXT PRIMARY KEY NOT NULL,
 requirement_id TEXT NOT NULL,
 title TEXT NOT NULL,
 kind TEXT NOT NULL,
 content TEXT NOT NULL,
 source_url TEXT,
 sync_status TEXT NOT NULL DEFAULT 'local',
 created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE "biz_resource" (
 id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('repository','directory','service')),
 canonical_uri TEXT NOT NULL, local_path TEXT, created_at INTEGER NOT NULL
, project_id TEXT REFERENCES biz_project(id), purpose TEXT, allowed_actions_json TEXT CHECK(allowed_actions_json IS NULL OR json_valid(allowed_actions_json)));

CREATE TABLE biz_submission(
 channel TEXT NOT NULL,id TEXT UNIQUE,work_item_id TEXT REFERENCES biz_work_item(id),goal_id TEXT REFERENCES biz_goal(id),
 subject_version INTEGER NOT NULL CHECK(subject_version>0),manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),created_at INTEGER NOT NULL,
 status TEXT,actor TEXT,reason TEXT,decided_at INTEGER,
 CHECK((work_item_id IS NULL)<>(goal_id IS NULL)),
 CHECK((channel='snapshot' AND id IS NOT NULL) OR (channel='plan' AND status IN ('pending','accepted','returned')))
) STRICT;

CREATE TABLE biz_work_candidate (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('goal','todo','schedule')),
  project_id TEXT REFERENCES biz_project(id),
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('proposed','closed')),
  action TEXT NOT NULL,
  existing_record_id TEXT,
  details_json TEXT NOT NULL CHECK(json_valid(details_json)),
  evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
  reason TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE biz_work_item(
 id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL, status TEXT NOT NULL,
 input_id TEXT UNIQUE REFERENCES run_execution_input(id), criteria_json TEXT CHECK(json_valid(criteria_json) OR criteria_json IS NULL),
 accepted_at INTEGER, revision INTEGER NOT NULL DEFAULT 1,
 project_id TEXT REFERENCES biz_project(id), purpose TEXT, scope TEXT, owner TEXT, hold_reason TEXT,
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0), criterion_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(criterion_ids) AND json_type(criterion_ids)='array'), checkpoints_json TEXT NOT NULL DEFAULT '[]'
 CHECK(json_valid(checkpoints_json) AND json_type(checkpoints_json)='array'), external_space_id INTEGER, external_issue_id INTEGER, signal_links_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(signal_links_json) AND json_type(signal_links_json)='array'), UNIQUE(id,project_id),
 CHECK((input_id IS NOT NULL AND criteria_json IS NOT NULL AND status IN ('planning','running','waiting','awaiting_acceptance','completed'))
 OR (input_id IS NULL AND project_id IS NOT NULL AND purpose IS NOT NULL AND scope IS NOT NULL AND owner IS NOT NULL
 AND status IN ('pending','active','awaiting_acceptance','completed','cancelled')))
) STRICT;

CREATE TABLE "cfg_automation" (
 id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
 project_id TEXT NOT NULL REFERENCES biz_project(id), workflow_version_id TEXT NOT NULL REFERENCES sys_object_version(workflow_id),
 frequency TEXT NOT NULL CHECK(frequency IN ('daily','weekdays','weekly')),
 local_time TEXT NOT NULL, weekday INTEGER CHECK(weekday BETWEEN 0 AND 6),
 timezone TEXT NOT NULL CHECK(timezone IN ('Asia/Shanghai','UTC')),
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), next_at INTEGER NOT NULL,
 created_at INTEGER NOT NULL, last_signal_id TEXT REFERENCES run_signal(id) ON DELETE SET NULL,
 last_error TEXT, CHECK((frequency='weekly') = (weekday IS NOT NULL))
);

CREATE TABLE cfg_digital_employee (
 id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, responsibility TEXT NOT NULL,
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
, skill_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(skill_ids) AND json_type(skill_ids)='array'), workflow_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(workflow_ids) AND json_type(workflow_ids)='array'), workflow_version_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(workflow_version_ids) AND json_type(workflow_version_ids)='array'), files_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(files_json) AND json_type(files_json)='array'), capability_json TEXT CHECK(json_valid(capability_json) OR capability_json IS NULL), retired_at INTEGER);

CREATE TABLE "cfg_knowledge_asset"(
  channel TEXT NOT NULL DEFAULT 'card',
  id TEXT UNIQUE,directory_id TEXT REFERENCES cfg_knowledge_directory(id),kind TEXT,title TEXT,body TEXT,
  applicability TEXT DEFAULT '',source TEXT DEFAULT '',status TEXT,created_at INTEGER,reviewed_at INTEGER,reference TEXT DEFAULT '',closed_at TEXT,
  provider TEXT,knowledge_base_id TEXT,document_id TEXT,document_version INTEGER,content_hash TEXT,registered_at INTEGER,
  
  UNIQUE(provider,knowledge_base_id,document_id),
  CHECK(COALESCE((channel='card' AND id IS NOT NULL AND kind IN ('principle','method','experience') AND title IS NOT NULL AND body IS NOT NULL
   AND applicability IS NOT NULL AND source IS NOT NULL AND reference IS NOT NULL AND created_at IS NOT NULL
   AND status IN ('pending','returned','rejected','publishing','accepted') AND (status NOT IN ('publishing','accepted') OR directory_id IS NOT NULL))
   OR (channel='external' AND provider IS NOT NULL AND knowledge_base_id IS NOT NULL AND document_id IS NOT NULL AND document_version>=0
    AND title IS NOT NULL AND content_hash IS NOT NULL AND registered_at IS NOT NULL)
   ,0))
 ) STRICT;

CREATE TABLE cfg_knowledge_directory (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE
);

CREATE TABLE cfg_signal_source (
 id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, skill_path TEXT NOT NULL,
 external_scope TEXT NOT NULL, credential_ref TEXT, enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
, bindings_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(bindings_json) AND json_type(bindings_json)='array'), replay_inputs_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(replay_inputs_json) AND json_type(replay_inputs_json)='array'));

CREATE TABLE "cfg_skill"(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT UNIQUE, description TEXT, version TEXT,
 scope TEXT CHECK(scope IN ('global','project')),sha256 TEXT,enabled INTEGER CHECK(enabled IN (0,1)),
 revision INTEGER,updated_at INTEGER,scope_id TEXT,owner TEXT, dependency_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(dependency_ids) AND json_type(dependency_ids)='array'),
  discovery_id TEXT,canonical_path TEXT,local_name TEXT,local_description TEXT,domain TEXT,
  stages_json TEXT CHECK(json_valid(stages_json) AND json_type(stages_json)='array' OR stages_json IS NULL),
  last_seen_at INTEGER,toolbox_id TEXT REFERENCES cfg_toolbox_capability(id),
  classification_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(classification_json) AND json_type(classification_json)='array'),
  UNIQUE(scope_id,name),
 CHECK((path IS NOT NULL AND description IS NOT NULL AND version IS NOT NULL AND scope IS NOT NULL
 AND sha256 IS NOT NULL AND enabled IS NOT NULL AND revision IS NOT NULL AND updated_at IS NOT NULL)
 OR (path IS NULL AND scope_id IS NOT NULL AND owner IS NOT NULL) OR (path IS NULL AND scope_id IS NULL AND discovery_id IS NOT NULL))
) STRICT;

CREATE TABLE cfg_toolbox_capability (
  id TEXT PRIMARY KEY NOT NULL,
  inventory_json TEXT NOT NULL CHECK(json_valid(inventory_json)),
  review TEXT CHECK(review IN ('collected','accepted')),
  reviewed_at INTEGER
);

CREATE TABLE cfg_workflow (
 id TEXT PRIMARY KEY NOT NULL, workflow_key TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 objective TEXT NOT NULL, description TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 input_schema_json TEXT NOT NULL CHECK(json_valid(input_schema_json)),
 output_schema_json TEXT NOT NULL CHECK(json_valid(output_schema_json)),
 acceptance_rules_json TEXT NOT NULL CHECK(json_valid(acceptance_rules_json)),
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0), nodes_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(nodes_json) AND json_type(nodes_json)='array'), edges_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(edges_json) AND json_type(edges_json)='array'), triggers_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(triggers_json) AND json_type(triggers_json)='array'));

CREATE TABLE log_audit (
 sequence INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL,
 target_kind TEXT NOT NULL, target_id TEXT NOT NULL, detail_json TEXT NOT NULL CHECK(json_valid(detail_json)), occurred_at INTEGER NOT NULL
);

CREATE TABLE log_connection (
 id TEXT PRIMARY KEY NOT NULL, protocol_version TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER
);

CREATE TABLE log_evolution_occurrence(
 issue_id TEXT REFERENCES biz_evolution_issue(id),source_ref TEXT NOT NULL,
 evidence TEXT NOT NULL CHECK(json_valid(evidence)),created_at INTEGER NOT NULL,
 source_id TEXT UNIQUE,source_kind TEXT NOT NULL DEFAULT 'occurrence' CHECK(source_kind IN ('occurrence','conversation','execution')),
 reflection_json TEXT CHECK(json_valid(reflection_json) OR reflection_json IS NULL),
 CHECK((source_kind='occurrence' AND issue_id IS NOT NULL AND source_id IS NULL) OR (source_kind<>'occurrence' AND source_id IS NOT NULL)),
 UNIQUE(issue_id,source_ref)
) STRICT;

CREATE TABLE "log_execution" (
 sequence INTEGER PRIMARY KEY AUTOINCREMENT, connection_id TEXT REFERENCES log_connection(id),
 invocation_id TEXT REFERENCES run_agent_invocation(id), item_id TEXT,codex_item_id TEXT,item_kind TEXT,item_status TEXT,item_started_at INTEGER,item_finished_at INTEGER,
 channel TEXT NOT NULL CHECK(channel IN ('protocol','stderr','application','gap')),
 event_type TEXT NOT NULL, payload_id TEXT NOT NULL REFERENCES log_payload(id),
 received_at INTEGER NOT NULL
);

CREATE TABLE log_model_usage (
 invocation_id TEXT PRIMARY KEY NOT NULL REFERENCES run_agent_invocation(id), model TEXT,
 input_tokens INTEGER CHECK(input_tokens >= 0), output_tokens INTEGER CHECK(output_tokens >= 0),
 cached_input_tokens INTEGER CHECK(cached_input_tokens >= 0),
 measurement_scope TEXT NOT NULL CHECK(measurement_scope IN ('turn','thread','unknown')),
 source_event_sequence INTEGER REFERENCES log_execution(sequence), recorded_at INTEGER NOT NULL
);

CREATE TABLE log_payload (
 id TEXT PRIMARY KEY NOT NULL, content TEXT NOT NULL, content_hash TEXT NOT NULL,
 byte_length INTEGER NOT NULL CHECK(byte_length >= 0), redaction_version INTEGER NOT NULL,
 created_at INTEGER NOT NULL
);

CREATE TABLE log_timeline(
 sequence INTEGER PRIMARY KEY AUTOINCREMENT,stream TEXT NOT NULL,
 type TEXT NOT NULL,subject_id TEXT,correlation_id TEXT,version INTEGER NOT NULL DEFAULT 1 CHECK(version=1),
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),occurred_at INTEGER NOT NULL,
 event_key TEXT UNIQUE,work_item_id TEXT REFERENCES biz_work_item(id),invocation_id TEXT REFERENCES run_agent_invocation(id),
 input_id TEXT REFERENCES run_execution_input(id),delivery_id TEXT REFERENCES run_signal_delivery(id),request_key TEXT,
 handoff_id TEXT UNIQUE,to_session_id TEXT REFERENCES run_session(agent_id),context_snapshot_id TEXT REFERENCES run_context_snapshot(id),
 turn_id TEXT REFERENCES run_conversation_turn(requirement_turn_id) ON DELETE CASCADE,item_id TEXT,
 legacy_sequence INTEGER, issue_signal_id TEXT REFERENCES run_signal(id),UNIQUE(turn_id,item_id),UNIQUE(stream,legacy_sequence)
) STRICT;

CREATE TABLE "run_agent_invocation" (
 id TEXT PRIMARY KEY NOT NULL, session_id TEXT NOT NULL REFERENCES run_session(agent_id),
 context_snapshot_id TEXT NOT NULL REFERENCES run_context_snapshot(id), connection_id TEXT REFERENCES log_connection(id),
 codex_turn_id TEXT, status TEXT NOT NULL CHECK(status IN ('prepared','running','waiting_approval','unknown','completed','failed','interrupted')),
 authorization_json TEXT NOT NULL CHECK(json_valid(authorization_json)), started_at INTEGER, finished_at INTEGER,
 UNIQUE(session_id, codex_turn_id)
);

CREATE TABLE "run_assessment" (
 id TEXT PRIMARY KEY NOT NULL, signal_id TEXT REFERENCES run_signal(id), invocation_id TEXT REFERENCES run_agent_invocation(id),
 project_id TEXT REFERENCES biz_project(id), work_item_id TEXT, rule_id TEXT,
 candidates_json TEXT NOT NULL CHECK(json_valid(candidates_json)), reason TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('proposed','applied','needs_input','rejected')), decided_by TEXT,
 FOREIGN KEY(work_item_id, project_id) REFERENCES biz_work_item(id, project_id)
);

CREATE TABLE run_attempt(
 channel TEXT NOT NULL,id TEXT NOT NULL,step_id TEXT,attempt_no INTEGER,invocation_id TEXT UNIQUE REFERENCES run_agent_invocation(id),
 result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),executor_kind TEXT,executor_ref TEXT,started_at INTEGER,finished_at INTEGER,
 job_id TEXT REFERENCES run_job(id),status TEXT,model TEXT,thread_id TEXT,turn_id TEXT,request_json TEXT,reason TEXT,
 task_attempt_id TEXT AS (CASE WHEN channel='task' THEN id END) UNIQUE, recovery_status TEXT CHECK(recovery_status IN ('pending','running','done','blocked')), recovery_event_sequence INTEGER REFERENCES log_timeline(sequence),PRIMARY KEY(channel,id),
 FOREIGN KEY(step_id,executor_kind) REFERENCES run_workflow_step(id,executor_kind),UNIQUE(step_id,attempt_no)
) STRICT;

CREATE TABLE run_checkpoint(
 consumer TEXT NOT NULL CHECK(consumer IN ('subscriber','connector','event')),
 consumer_id TEXT NOT NULL, revision INTEGER, position INTEGER, boundary_sequence INTEGER, history_from INTEGER,
 connector_ref TEXT, cursor_json TEXT CHECK(cursor_json IS NULL OR json_valid(cursor_json)),updated_at INTEGER,
 event_sequence INTEGER AS (CASE WHEN consumer='event' THEN position END) REFERENCES log_timeline(sequence),
 PRIMARY KEY(consumer,consumer_id),
 CHECK(consumer<>'subscriber' OR position>=0)
) STRICT;

CREATE TABLE run_context_snapshot (
 id TEXT PRIMARY KEY NOT NULL, work_item_id TEXT REFERENCES biz_work_item(id), scope_key TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision > 0), manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
 content_hash TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(scope_key, revision)
);

CREATE TABLE run_conversation_turn(
 channel TEXT NOT NULL,id TEXT NOT NULL,created_at INTEGER,requirement_id TEXT,session_id TEXT REFERENCES run_session(chat_id),
 prompt TEXT,answer TEXT,status TEXT,error TEXT,references_json TEXT,model TEXT,activity_json TEXT,thread_id TEXT,codex_turn_id TEXT,
 resumed INTEGER CHECK(resumed IN (0,1)),binding_id TEXT REFERENCES run_runtime_binding(id),
 invocation_id TEXT AS (CASE WHEN channel='agent' THEN id END) REFERENCES run_agent_invocation(id),
 requirement_turn_id TEXT AS (CASE WHEN channel='requirement' THEN id END) UNIQUE,
 input_id TEXT REFERENCES run_execution_input(id),job_id TEXT REFERENCES run_job(id),actor TEXT,
 PRIMARY KEY(channel,id)
) STRICT;

CREATE TABLE run_diagnosis (
 id TEXT PRIMARY KEY NOT NULL, signal_id TEXT NOT NULL UNIQUE REFERENCES run_signal(id),
 work_item_id TEXT NOT NULL UNIQUE REFERENCES biz_work_item(id), run_id TEXT NOT NULL UNIQUE REFERENCES run_execution(id),
 evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
 status TEXT NOT NULL CHECK(status IN ('queued','running','completed','failed','unknown')),
 result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)), error TEXT,
 created_at INTEGER NOT NULL, finished_at INTEGER
, queue_deleted_at INTEGER);

CREATE TABLE "run_execution"(
 id TEXT PRIMARY KEY,work_item_id TEXT REFERENCES biz_work_item(id),workflow_version_id TEXT REFERENCES sys_object_version(workflow_id),
 context_snapshot_id TEXT REFERENCES run_context_snapshot(id),assignment_id TEXT REFERENCES biz_assignment(id),
 parent_run_id TEXT,status TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),created_at INTEGER NOT NULL,
 caller_step_id TEXT,call_key TEXT,work_id TEXT UNIQUE REFERENCES biz_work_item(id),plan_id TEXT REFERENCES run_plan(id),
 snapshot_id TEXT GENERATED ALWAYS AS (CASE WHEN plan_id IS NULL THEN id END) VIRTUAL
 REFERENCES run_execution(frozen_run_id) DEFERRABLE INITIALLY DEFERRED, repair_branch TEXT, repair_base_commit TEXT, repair_pipeline_id TEXT, repair_build_id TEXT, repair_checkout_path TEXT, repair_revision TEXT, repair_next_check INTEGER, repair_deadline INTEGER, repair_attempt INTEGER, flow_workflow_key TEXT, flow_source_kind TEXT, flow_snapshot_json TEXT, flow_captured_at INTEGER, frozen_run_id TEXT GENERATED ALWAYS AS
   (CASE WHEN flow_snapshot_json IS NOT NULL THEN id END) VIRTUAL,
 UNIQUE(id,work_item_id), FOREIGN KEY(parent_run_id,work_item_id) REFERENCES run_execution(id,work_item_id),
 FOREIGN KEY(caller_step_id,parent_run_id) REFERENCES run_workflow_step(id,run_id),
 CHECK((plan_id IS NOT NULL AND work_id IS NOT NULL AND work_item_id IS NULL)
 OR (plan_id IS NULL AND work_id IS NULL AND work_item_id IS NOT NULL AND assignment_id IS NOT NULL AND context_snapshot_id IS NOT NULL
 AND status IN ('queued','running','waiting_input','waiting_specialist','paused','cancel_requested','unknown','succeeded','failed','cancelled'))),
 CHECK((parent_run_id IS NULL AND caller_step_id IS NULL AND call_key IS NULL)
 OR (parent_run_id IS NOT NULL AND caller_step_id IS NOT NULL AND length(coalesce(call_key,''))>0)),
 CHECK(parent_run_id IS NULL OR parent_run_id<>id)
) STRICT;

CREATE TABLE run_execution_input (
 id TEXT PRIMARY KEY NOT NULL, origin TEXT NOT NULL CHECK(origin IN ('module','connected')),
 signal_id TEXT NOT NULL, snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),
 revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, UNIQUE(origin,signal_id)
) STRICT;

CREATE TABLE run_external_delivery(
 channel TEXT NOT NULL DEFAULT 'group',run_id TEXT NOT NULL REFERENCES run_execution(id),
 snapshot_id TEXT UNIQUE REFERENCES biz_submission(id),group_id TEXT,source_message_id TEXT,body TEXT,state TEXT,
 created_at INTEGER,finished_at INTEGER,server_message_id TEXT,error TEXT,
 draft_id TEXT,title TEXT,draft_hash TEXT,preview_url TEXT,approved_at INTEGER,article_url TEXT,published_at INTEGER,
 CHECK((channel='group' AND snapshot_id IS NOT NULL AND group_id IS NOT NULL AND source_message_id IS NOT NULL AND body IS NOT NULL
   AND state IS NOT NULL AND state IN ('queued','sending','confirmed','unknown','blocked') AND created_at IS NOT NULL)
   OR (channel='wechat' AND draft_id IS NOT NULL AND title IS NOT NULL AND draft_hash IS NOT NULL AND preview_url IS NOT NULL))
) STRICT;

CREATE TABLE "run_job"(
 id TEXT PRIMARY KEY, invocation_id TEXT UNIQUE REFERENCES run_agent_invocation(id),
 status TEXT NOT NULL,available_at INTEGER,lease_owner TEXT,lease_until INTEGER,fencing_token INTEGER NOT NULL DEFAULT 0 CHECK(fencing_token>=0),
 input_id TEXT REFERENCES run_execution_input(id),work_id TEXT REFERENCES biz_work_item(id),kind TEXT,task_key TEXT,revision INTEGER NOT NULL DEFAULT 1,
 request_json TEXT CHECK(request_json IS NULL OR json_valid(request_json)),result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),reason TEXT,created_at INTEGER, observed_event INTEGER REFERENCES log_timeline(sequence), observed_status TEXT CHECK(observed_status IN ('waiting','blocked','failed','unknown')),
 CHECK((invocation_id IS NULL AND input_id IS NULL AND kind IS NOT NULL AND
    ((kind='reflection' AND status IN ('pending','done','failed')) OR (kind='placement' AND status IN ('pending','running','saved','failed'))))
    OR (invocation_id IS NOT NULL AND input_id IS NULL AND available_at IS NOT NULL AND status IN ('ready','leased','reconciling','finished','cancelled'))
 OR (invocation_id IS NULL AND input_id IS NOT NULL AND kind IS NOT NULL AND kind IN ('assessment','planning','task') AND request_json IS NOT NULL AND created_at IS NOT NULL
 AND status IN ('queued','running','succeeded','failed','unknown','waiting','blocked')))
) STRICT;

CREATE TABLE run_operation(
 id INTEGER PRIMARY KEY, domain TEXT NOT NULL, operation_key TEXT NOT NULL CHECK(length(trim(operation_key))>0),
 request_hash TEXT NOT NULL, result_json TEXT NOT NULL CHECK(json_valid(result_json)),
 created_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'completed', receipt_id TEXT,
 UNIQUE(domain,operation_key)
) STRICT;

CREATE TABLE run_plan (
 id TEXT PRIMARY KEY NOT NULL, work_id TEXT NOT NULL UNIQUE REFERENCES biz_work_item(id),
 version INTEGER NOT NULL CHECK(version=1), snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE run_runtime_binding(
 binding_kind TEXT NOT NULL DEFAULT 'weekly',id TEXT UNIQUE,session_id TEXT REFERENCES run_session(project_session_id),
 provider TEXT,external_thread_id TEXT,compatibility_key TEXT,unavailable_at INTEGER,
 scope TEXT,week_start TEXT,thread_id TEXT UNIQUE,cwd TEXT,model TEXT,sandbox TEXT,state TEXT,
 resume_failure_count INTEGER DEFAULT 0 CHECK(resume_failure_count>=0),isolated_storage INTEGER DEFAULT 0 CHECK(isolated_storage IN (0,1)),
 UNIQUE(scope,week_start),UNIQUE(provider,external_thread_id),
 CHECK((binding_kind='session' AND id IS NOT NULL AND session_id IS NOT NULL AND provider IS NOT NULL AND external_thread_id IS NOT NULL)
 OR (binding_kind='weekly' AND scope IS NOT NULL AND week_start IS NOT NULL AND state IS NOT NULL AND state IN ('idle','initializing','executing')))
) STRICT;

CREATE TABLE run_session(
 channel TEXT NOT NULL,id TEXT NOT NULL,created_at INTEGER NOT NULL,
 project_id TEXT,work_id TEXT,problem_category TEXT,
 agent_version_id TEXT REFERENCES sys_object_version(agent_id),role TEXT,scope_key TEXT,
 work_item_id TEXT REFERENCES biz_work_item(id),step_id TEXT REFERENCES run_workflow_step(id),
 codex_thread_id TEXT UNIQUE,predecessor_id TEXT REFERENCES run_session(agent_id),
 agent_id TEXT AS (CASE WHEN channel='agent' THEN id END) UNIQUE,
 project_session_id TEXT AS (CASE WHEN channel='project' THEN id END) UNIQUE,
 chat_id TEXT AS (CASE WHEN channel='chat' THEN id END) UNIQUE,
 project_ref TEXT AS (CASE WHEN channel='project' THEN project_id END) REFERENCES biz_project(id) ON DELETE CASCADE,
 PRIMARY KEY(channel,id),UNIQUE(project_id,problem_category),UNIQUE(project_id,work_id)
) STRICT;

CREATE TABLE "run_signal"(
 sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,source_id TEXT,source_revision INTEGER,
 dedup_key TEXT,event_identity TEXT,external_revision TEXT,content_hash TEXT NOT NULL,received_at INTEGER NOT NULL CHECK(received_at>0),
 snapshot_json TEXT CHECK(snapshot_json IS NULL OR json_valid(snapshot_json)),external_event_id TEXT,payload_ref TEXT,
 status TEXT CHECK(status IN ('received','linked','needs_input','ignored','rejected')),
 title TEXT,title_model TEXT,titled_at INTEGER,
 routed_source TEXT REFERENCES cfg_signal_source(id), match_sequence INTEGER, alert_instance_id TEXT, alert_kind TEXT, alert_opens_work INTEGER,
 UNIQUE(routed_source,external_event_id,content_hash),
 FOREIGN KEY(source_id,source_revision) REFERENCES sys_object_version(source_id,version),
 CHECK(source_revision IS NOT NULL AND source_id IS NOT NULL AND snapshot_json IS NOT NULL),
    CHECK((external_event_id IS NULL AND routed_source IS NULL) OR (external_event_id IS NOT NULL AND status IS NOT NULL))) STRICT;

CREATE TABLE "run_signal_delivery" (
  id TEXT PRIMARY KEY NOT NULL,
  delivery_key TEXT NOT NULL UNIQUE,
  signal_id TEXT NOT NULL REFERENCES run_signal(id),
  subscription_id TEXT NOT NULL,
  subscription_revision INTEGER NOT NULL,
  target_ref TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose='assess'),
  authority_ref TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','delivering','accepted','failed','unknown','cancelled')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
  status_reason TEXT,
  acceptance_json TEXT CHECK(acceptance_json IS NULL OR json_valid(acceptance_json)),
  lease_token TEXT,
  lease_until INTEGER,
  due_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  accepted_at INTEGER, inbox_hash TEXT, inbox_input TEXT CHECK(json_valid(inbox_input) OR inbox_input IS NULL), inbox_receipt TEXT CHECK(json_valid(inbox_receipt) OR inbox_receipt IS NULL), inbox_at INTEGER,
  FOREIGN KEY(subscription_id,subscription_revision) REFERENCES sys_object_version(subscription_id,version),
  CHECK(status<>'accepted' OR (acceptance_json IS NOT NULL AND acceptance_json<>'null' AND accepted_at IS NOT NULL)),
  CHECK(status NOT IN ('failed','unknown','cancelled') OR length(trim(status_reason))>0)
) STRICT;

CREATE TABLE run_skill_use(
 phase TEXT NOT NULL,id TEXT NOT NULL,employee_id TEXT,descriptors_json TEXT,created_at INTEGER,
 invocation_id TEXT AS (CASE WHEN phase='loaded' THEN id END) REFERENCES run_agent_invocation(id),
 name TEXT,path TEXT,content TEXT,sha256 TEXT,UNIQUE(id,path)
) STRICT;

CREATE TABLE "run_workflow_step" (
 id TEXT PRIMARY KEY NOT NULL, run_id TEXT NOT NULL REFERENCES run_execution(id), step_key TEXT NOT NULL,
 agent_version_id TEXT REFERENCES sys_object_version(agent_id),
 status TEXT NOT NULL CHECK(status IN ('pending','running','blocked','succeeded','failed','cancelled')),
 executor_kind TEXT NOT NULL CHECK(executor_kind IN ('agent','system','tool','human')),
 executor_ref TEXT,
 CHECK((executor_kind='agent' AND agent_version_id IS NOT NULL AND executor_ref IS NULL)
    OR (executor_kind<>'agent' AND agent_version_id IS NULL AND length(coalesce(executor_ref,'')) > 0)),
 UNIQUE(run_id, step_key), UNIQUE(id, run_id), UNIQUE(id, executor_kind)
);

CREATE TABLE sys_credential (
  name TEXT PRIMARY KEY NOT NULL,
  key_id TEXT NOT NULL,
  nonce BLOB NOT NULL CHECK(length(nonce)=12),
  encrypted_value BLOB NOT NULL,
  auth_tag BLOB NOT NULL CHECK(length(auth_tag)=16),
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE sys_metadata (
  key TEXT NOT NULL PRIMARY KEY CHECK (length(trim(key)) > 0),
  value TEXT NOT NULL CHECK (length(trim(value)) > 0)
) STRICT;

CREATE TABLE sys_object_version(   object_type TEXT NOT NULL,object_id TEXT NOT NULL,version INTEGER NOT NULL CHECK(version>0),   snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),created_at INTEGER,created_by TEXT,change_reason TEXT,content_hash TEXT NOT NULL,   capability_json TEXT CHECK(capability_json IS NULL OR json_valid(capability_json)),   agent_id TEXT AS (CASE WHEN object_type='agent' THEN json_extract(snapshot_json,'$.id') END) UNIQUE,   workflow_id TEXT AS (CASE WHEN object_type='workflow' THEN json_extract(snapshot_json,'$.id') END) UNIQUE,   requirement_id TEXT AS (CASE WHEN object_type='requirement' THEN object_id END),   source_id TEXT AS (CASE WHEN object_type='signal_source' THEN object_id END),   subscription_id TEXT AS (CASE WHEN object_type='subscription' THEN object_id END),   skill_id TEXT AS (CASE WHEN object_type IN ('skill','skill_draft') THEN object_id END) REFERENCES cfg_skill(id),   candidate_id TEXT AS (json_extract(snapshot_json,'$.candidate_id')) REFERENCES biz_improvement_proposal(id), acceptance_json TEXT CHECK(acceptance_json IS NULL OR json_valid(acceptance_json)),   UNIQUE(object_type,object_id,version),UNIQUE(requirement_id,version),UNIQUE(source_id,version),UNIQUE(subscription_id,version),UNIQUE(object_type,candidate_id)) STRICT;

CREATE TABLE sys_schema_migration(
 version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL
) STRICT;

CREATE TABLE sys_setting (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  default_model TEXT NOT NULL CHECK (length(trim(default_model)) BETWEEN 1 AND 120)
, project_preferences_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(project_preferences_json) AND json_type(project_preferences_json)='array'), knowledge_provider TEXT, knowledge_location TEXT);

CREATE UNIQUE INDEX active_release ON biz_capability_release(target_type,target_id,scope) WHERE status IN ('approved','monitoring');

CREATE UNIQUE INDEX attempt_recovery_event ON run_attempt(recovery_event_sequence) WHERE recovery_event_sequence IS NOT NULL;

CREATE INDEX attention_assignee_status ON biz_attention(assignee_id,status,superseded_at);

CREATE UNIQUE INDEX chat_active ON run_conversation_turn(session_id) WHERE status IN ('queued','running');

CREATE INDEX chat_history ON run_conversation_turn(session_id,created_at DESC);

CREATE UNIQUE INDEX evolution_action_key ON log_timeline(correlation_id) WHERE stream='evolution.action';

CREATE INDEX execution_by_item ON log_execution(item_id,sequence);

CREATE INDEX execution_jobs_ready ON run_job(status,created_at);

CREATE INDEX expired_leases ON run_job(status, lease_until);

CREATE UNIQUE INDEX frozen_execution ON run_execution(frozen_run_id);

CREATE UNIQUE INDEX goal_criterion_revision ON biz_criterion(goal_id, criterion_key, revision) WHERE goal_id IS NOT NULL;

CREATE INDEX invocation_log_cursor ON log_execution(invocation_id, sequence);

CREATE UNIQUE INDEX issue_identity ON log_timeline(stream,subject_id) WHERE stream IN ('signal.ingress','signal.poll');

CREATE UNIQUE INDEX issue_quarantine ON log_timeline(correlation_id,json_extract(payload_json,'$.item'),json_extract(payload_json,'$.hash')) WHERE stream='signal.poll';

CREATE INDEX issue_signal ON log_timeline(issue_signal_id,type) WHERE issue_signal_id IS NOT NULL;

CREATE UNIQUE INDEX one_active_run ON run_execution(work_item_id)
 WHERE status IN ('queued','running','waiting_input','paused','cancel_requested','unknown');

CREATE UNIQUE INDEX one_active_turn ON run_agent_invocation(session_id)
 WHERE status IN ('prepared','running','waiting_approval','unknown');

CREATE UNIQUE INDEX one_current_assignment ON biz_assignment(work_item_id) WHERE ended_at IS NULL;

CREATE UNIQUE INDEX one_open_child_run ON run_execution(parent_run_id)
 WHERE parent_run_id IS NOT NULL AND status NOT IN ('succeeded','failed','cancelled');

CREATE UNIQUE INDEX one_open_root_run ON run_execution(work_item_id)
 WHERE parent_run_id IS NULL AND status NOT IN ('succeeded','failed','cancelled');

CREATE UNIQUE INDEX one_run_per_call ON run_execution(caller_step_id,call_key) WHERE caller_step_id IS NOT NULL;

CREATE UNIQUE INDEX operation_signal_id ON run_operation(receipt_id) WHERE receipt_id IS NOT NULL;

CREATE INDEX pending_decisions ON biz_decision(status, work_item_id);

CREATE UNIQUE INDEX planned_delivery_version ON biz_submission(work_item_id,subject_version) WHERE channel='plan';

CREATE UNIQUE INDEX project_uri ON biz_resource(project_id,canonical_uri);

CREATE INDEX project_work_queue ON biz_work_item(project_id, status, created_at);

CREATE INDEX proposal_by_issue ON biz_improvement_proposal(issue_id,created_at);

CREATE UNIQUE INDEX proposal_work ON biz_improvement_proposal(work_item_id) WHERE work_item_id IS NOT NULL;

CREATE INDEX ready_jobs ON run_job(status, available_at);

CREATE UNIQUE INDEX requirement_active ON run_conversation_turn(requirement_id) WHERE status='running';

CREATE INDEX resource_project ON biz_resource(project_id);

CREATE INDEX scheduled_tasks_due ON cfg_automation(next_at) WHERE enabled=1;

CREATE INDEX session_invocations ON run_agent_invocation(session_id, started_at);

CREATE INDEX signal_alert_lookup ON run_signal(alert_instance_id,alert_kind);

CREATE INDEX signal_deliveries_ready ON run_signal_delivery(status,due_at);

CREATE UNIQUE INDEX signal_open_alert ON run_signal(alert_instance_id) WHERE alert_opens_work=1;

CREATE UNIQUE INDEX signals_dedup ON run_signal(dedup_key) WHERE dedup_key IS NOT NULL;

CREATE INDEX signals_identity ON run_signal(event_identity,external_revision);

CREATE INDEX signals_received ON run_signal(received_at,sequence);

CREATE UNIQUE INDEX skill_local_canonical_path ON cfg_skill(canonical_path) WHERE path IS NULL;

CREATE UNIQUE INDEX skill_local_discovery_id ON cfg_skill(discovery_id) WHERE path IS NULL;

CREATE UNIQUE INDEX skill_local_toolbox_id ON cfg_skill(toolbox_id) WHERE path IS NULL;

CREATE UNIQUE INDEX skill_offer ON run_skill_use(id) WHERE phase='offered';

CREATE UNIQUE INDEX skill_registered_canonical_path ON cfg_skill(canonical_path) WHERE path IS NOT NULL;

CREATE UNIQUE INDEX skill_registered_discovery_id ON cfg_skill(discovery_id) WHERE path IS NOT NULL;

CREATE UNIQUE INDEX skill_registered_toolbox_id ON cfg_skill(toolbox_id) WHERE path IS NOT NULL;

CREATE INDEX source_signal_history ON run_signal(source_id, received_at);

CREATE INDEX submission_lookup ON biz_submission(work_item_id,goal_id,subject_version);

CREATE UNIQUE INDEX task_active_attempt ON run_attempt(job_id) WHERE status IN ('running','unknown');

CREATE INDEX timeline_by_delivery ON log_timeline(delivery_id,sequence);

CREATE INDEX timeline_by_input ON log_timeline(input_id,sequence);

CREATE INDEX timeline_by_stream ON log_timeline(stream,sequence);

CREATE INDEX timeline_by_work ON log_timeline(work_item_id,stream,sequence);

CREATE INDEX turn_binding ON run_conversation_turn(binding_id);

CREATE UNIQUE INDEX unassigned_signal_event ON run_signal(external_event_id, content_hash) WHERE routed_source IS NULL AND external_event_id IS NOT NULL;

CREATE UNIQUE INDEX wechat_run ON run_external_delivery(run_id) WHERE channel='wechat';

CREATE UNIQUE INDEX work_criterion_revision ON biz_criterion(work_item_id, criterion_key, revision) WHERE work_item_id IS NOT NULL;

CREATE INDEX work_discovery_query ON biz_work_candidate(status,kind,project_id,updated_at);

CREATE UNIQUE INDEX work_external_requirement ON biz_work_item(external_space_id,external_issue_id);
