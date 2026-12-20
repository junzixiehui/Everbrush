export interface ExecutionInput { issueKind?:string; evidenceBlocked?:number; assessmentStatus?:string; owner?:string|null; signals?:{id:string;signalId:string;text:string|null}[]; id: string; origin: 'module' | 'connected'; signalId: string; text: string | null; title: string | null; workStatus: string | null; createdAt: number; previousCaseId?: string | null }
export interface ExecutionJob { id: string; input_id: string; work_id: string | null; kind: 'assessment' | 'planning' | 'task'; task_key: string | null;
  status: string; revision: number; request_json: string; result_json: string | null; reason: string | null }
export interface ExecutionView {
  handover?: import('../../../shared/requirements').Handover;
  sourceObservation?: { state: string; lastReadAt: number };
  input: { id: string; origin: string; signal_id: string; snapshot: { text: string | null; data?: unknown; previousWork?: { id: string; title: string; status: string; caseId?: string | null } | null } };
  work?: { id: string; title: string; status: string; revision: number; criteria_json: string; delivery?: ExecutionDelivery | null };
  deliveries?: ExecutionDelivery[];
  plan?: { id: string; snapshot_json: string };
  run?: { id: string; status: string };
  jobs: ExecutionJob[];
  attempts: { id: string; job_id: string; status: string; model: string | null; thread_id: string | null; turn_id: string | null; result_json: string | null; reason: string | null }[];
  events: { sequence: number; kind: string; detail_json: string; created_at: number }[];
  responses: { actor: string; content: string; created_at: number }[];
}

export interface ExecutionDelivery {
  version: number;
  status: 'pending' | 'accepted' | 'returned';
  actor: string | null;
  reason: string | null;
  evidence_json: string;
}

export type ExecutionAttention = {
  inputId: string; title: string | null; category?: '目标' | '需求' | '问题' | '其他';
  projectName?: string | null; employeeName?: string | null; skills?: string[];
} & (
  { kind: 'write_grant'; job: Pick<ExecutionJob, 'id' | 'status' | 'revision' | 'reason'>; repository: string }
  |
  { kind: 'target'; job: Pick<ExecutionJob, 'id' | 'status' | 'revision' | 'reason'>; options: ExecutionTarget[] }
  |
  { kind: 'clarification' | 'retry' | 'inspect'; job: Pick<ExecutionJob, 'id' | 'status' | 'revision' | 'reason'> }
  | { kind: 'acceptance'; work: NonNullable<ExecutionView['work']> }
);

export interface ExecutionTarget { key: string; projectId: string; projectName: string; repository: string | null }
