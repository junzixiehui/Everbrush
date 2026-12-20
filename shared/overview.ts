export type SignalRetry = { state: 'waiting'; retryAt: number } | { state: 'queued' | 'recovered' };

export interface WorkSignal {
  delete_blocker?: string | null;
  id: string; source_id: string | null; external_event_id: string; received_at: number; status: string;
  source_name: string; case_id: string | null; project_id: string | null;
  case_status?: string | null;
  routed_work_id?: string | null; routed_work_title?: string | null; routing_reason?: string | null;
  routing_outcome?: string | null;
  retry?: SignalRetry;
  payload: { content?: string; sender?: string };
  title?: string | null;
}
export interface WorkspaceProject {
  workReports?: { id: string; status: string; occurred_at: number }[];
  checkpoints?: { id: string; title: string; requirement: string; workId?: string; goalId?: string;
    owner?: string; requiredBy?: number; dependencies: { predecessorId: string; condition: string }[] }[];
  id: string; name: string; purpose: string; owner: string; path: string | null;
  agents: { id: string; role: string; revision: number }[];
  goals: { id: string; title: string; status: string }[];
}
export interface WorkflowApprovalView {
  category?: '目标' | '需求' | '问题' | '其他';
  projectName?: string | null;
  employeeName?: string | null;
  skills?: string[];
  id: string; title: string; node: string; kind: string; instruction: string;
  evidence: Record<string, { output?: { summary?: string; recommendation?: string };
    videoUrl?: string; buildId?: string; checks?: { metric: string; actual: number | null; minimum: number; passed: boolean }[] }>;
  choices: { key: string; label: string; effect: 'continue' | 'stop' }[];
}
export interface WorkspaceOverview {
  removedAttentionIds?: string[];
  attentionSkills?: Record<string, string[]>;
  requirementDeliveries?: { id: string; caseId: string; title: string; status: string; stage: string | null; summary: string | null; report: string | null }[];
  requirementClarifications?: RequirementClarification[];
  workflowApprovals?: WorkflowApprovalView[];
  workReviews?: { id: string; version: number; project_id: string; detail: { title: string; reason: string; recommendation: string } }[];
  goalAttention: { id: string; goal_id: string; title: string; created_at: number }[];
  delegations: { id: string; project_id: string; title: string; status: string; scope?: string; created_at: number }[];
  signals: WorkSignal[];
  sources: { id: string; name: string; enabled: number; mode: string | null }[];
  projects: WorkspaceProject[];
}

export interface RequirementClarification {
  employee_name?: string | null;
  skills?: string[];
  stage_json?: string|null;
  id: string; title: string; project_name: string; summary: string; report: string;
  revision: number | null; status: 'waiting_input' | 'queued' | 'running' | 'failed';
  questions: string[] | null; error: string | null; last_reply: string | null;
}
