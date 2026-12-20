export interface DiagnosisResult {
  gate?: {quotes:Record<string,string>; unresolved:string[]};
  stageCheck?: {major:string; missing:string[]; passed:boolean; next:string|null};
  stage?: import('./work-stage').StagePlan;
  summary: string; cause: string; recommendation: string; limitations: string; evidenceIds: string[];
  requiresHumanAcceptance?: boolean; acceptanceReason?: string;
  clarificationReady?: boolean;
}
export const problemCategoryLabels = {
  unit_test_failure: '单测失败',
  troubleshooting_consultation: '咨询排查',
} as const;

export interface CaseSummary {
  goal_review?: number | null;
  goal_execution?: number;
  stage_json?: string|null;
  proposed_stage_json?: string|null;
  clarification_ready?: number|null;
  goal_field_check?: number | null;
  specialist_version?: string | null;
  session_id?: string | null;
  problem_category?: keyof typeof problemCategoryLabels | null;
  session_resumed?: number | null;
  delete_blocker?: string | null;
  id: string; work_item_id?: string; signal_id: string; status: string; work_status: string; title: string;
  result_json: string | null; error: string | null;
  created_at: number; updated_at?: number; work_created_at?: number; finished_at: number | null;
  work_completed_at?: number | null;
  acceptance_assignee?: string | null;
  active_step?: string | null;
  reply_pending?: number;
  retry_run?: number;
  run_id?: string; run_status?: string; started_at?: number | null;
  project_id?: string; project_name?: string;
  attention_id?: string | null;
  attention_created_at?: number | null;
  delivery_snapshot_id?: string | null;
  workflow_version_id?: string; workflow_name?: string; employee_name?: string;
}
export interface Evidence {
  id: string; path: string; sha256: string; revision?: string; content?: string;
  label?: string; category?: string;
}
export interface Artifact extends Evidence { label: string; storage: string; createdAt: number; invocationId: string }
export interface ExecutionLog {
  sequence: number; channel: string; event_type: string; content: string; received_at: number; role: string | null;
  invocation_id: string | null; step_key: string | null; run_id: string | null; attempt_no: number | null;
  attempt_error?: string | null;
}
export interface Step {
  step_key: string; status: string; executor_kind: 'agent' | 'system' | 'tool' | 'human'; executor_ref: string | null;
  invocation_id: string | null; codex_turn_id: string | null;
  codex_thread_id: string | null; result_json: string | null; model: string | null;
  input_tokens: number | null; output_tokens: number | null; measurement_scope: string | null;
  agent_version_id?: string | null; agent_name?: string | null; started_at?: number | null; finished_at?: number | null;
}
export interface JourneyActor {
  type: 'system' | 'digital_employee' | 'workflow' | 'agent' | 'human';
  id: string; name: string;
}
export interface JourneyEvent {
  id: string; type: 'route' | 'transfer' | 'delegate' | 'call' | 'human' | 'return'; title: string; at: number;
  from?: JourneyActor; to?: JourneyActor; executor?: JourneyActor; endedAt?: number; status?: string; description?: string;
  workflow?: string; runId?: string; model?: string; threadId?: string; turnId?: string; reference?: string; signalId?: string;
  sessionResumed?: boolean;
}
export interface CaseDetail extends CaseSummary {
  requirementDelivery?: { id: string; status: string; step: string | null; error?: string;
    retry?: { retries: number; limit: number; manual: boolean } | null } | null;
  configurationReadback?: { id: string; output?: string; steps: { label: string; agentVersionId: string | null; agent?: { display_name: string; revision: number } }[] };
  configurationTrial?: { id: string; status: string; workStatus: string };
  journey?: JourneyEvent[];
  delivery_version?: number | null;
  previous_delivery_count?: number;
  run_id: string; hasMoreLogs: boolean;
  context_snapshot_id?: string; context_version?: number;
  retry_reason?: string | null;
  route?: { rule_id: string | null; reason: string; decided_by: string; invocation_id: string | null };
  signalReceivedAt?: number;
  routeTrace?: { decidedAt: number; workflow?: string; workflowVersionId?: string; agent?: string; agentVersionId?: string;
    model?: string; threadId?: string; turnId?: string; resumed?: boolean; week?: string };
  acceptance?: { id: string; decided_by: string; decided_at: number; delivery_snapshot_id: string };
  signal: { content: string; messageId: string; sourceId: string; sender: string };
  artifacts: Artifact[]; evidence: Evidence[]; steps: Step[]; logs: ExecutionLog[]; nextCursor: number;
}
export interface DeliveryHistory {
  snapshots: { id: string; subject_version: number; created_at: number; result: DiagnosisResult; sourceEvidence: Evidence[]; artifacts: Artifact[] }[];
  acceptances: { id: string; delivery_snapshot_id: string; verdict: 'accepted' | 'rejected'; reason: string }[];
}
