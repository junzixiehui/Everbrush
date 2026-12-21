import type { GoalContextReference } from '../../../shared/goal-context';

export type Goal = { id: string; title: string; owner: string; deadline: number | null; version: number; status: string;
  execution_updated_at?: number;
  lifecycle_status?: 'paused' | 'terminated' | null;
  business_owner: string | null; product_owner: string | null; upstream_dependencies: string | null };
export type Condition = { id: string; requirement: string; verification: string; required: number; revision: number };
export type Work = { id: string; title: string; status: string; project_id: string; project_name: string };
export type Candidate = { criterion_id: string; artifact_id: string; work_title: string; work_id: string; kind: string; content_hash: string; case_id: string | null; source_snapshot: string };
export type Evidence = { id: string; criterion_id: string; artifact_id: string; verdict: string; explanation: string };
export type History = {
  id: string; subject_version: number; manifest_json: string; verdict: string | null; decided_by: string | null;
  decided_at: number | null; reason: string | null; attention_id: string | null; superseded_at: number | null;
};
export type GoalDetail = {
  pendingDocuments?: {run_id:string;period_key:string;body:string;verdict:string|null}[];
  deliveries?: {work_id:string;period_key:string;decided_at:number}[];
  previousDeliveries?: {work_id:string;period_key:string;decided_at:number;plan_version:number}[];
  stageDraft?:{threadId:string;model?:string;stage:number;title:string;items:{number:number;name:string;description:string;
    instruction?:string;questions?:{question:string;options:string[];reason:string}[];
    dependencies:number[];method:string;skillId:string|null;workflowId:string|null;reason:string;
    output:string;acceptance:string;documents:string[]}[]}|null;
  outline?:{id:string;model?:string;preview?:boolean;confirmed?:boolean;employeeName:string;result:{
    stages?:{name:string;description:string;completion:string}[]}} | null;
  assessment?:{assessmentId:string;model?:string;
    acquisition?:{employee:{name:string};read:number;selected:number;candidates:number;warnings:string[];
      sources:{ref:string;title:string;url:string}[]}; promptVersion?:number;match?:string;round?:number;history?:{question:string;answer:string}[]; result:{
    status?:'clarify'|'review'|'verify';factGaps?:{fact:string;source:string;reason:string}[];checks?:Record<string,{met:boolean;evidence:string}>;
    motivation?:string;value?:string;scope?:string;delivery?:string;risks?:string;conclusion?:string;
    objective:string;domain:string;achievementMode:string;facts:string;
    gap:string;constraints:string;acceptance:string;questions:{question:string;options:string[];reason:string}[]};
    answers:{answer:string}[]|null}|null;
  progression?: {version:number;progress:string;employee_id:string;plan:GoalPlanDisplay} | null;
  goal: Goal; conditions: Condition[]; links: (Omit<Work, 'id'> & { criterion_id: string; work_id: string; case_id: string | null })[];
  candidates: Candidate[]; evidence: Evidence[]; history: History[]; context: GoalContextReference[];
  operations: { sequence: number; actor: string; action: string; occurred_at: number; detail: {
    version?: number; proposalId?: string; criterionId?: string; message?: string; reason?: string;
    attachment?: string; opening?: boolean; threadId?: string; model?: string;
    plan?:GoalPlanDisplay; expectedPlanVersion?:number; employeeId?:string; rule?:{mode:string};
    proposal?: { reply: string; title: string; requirement: string; verification: string; plan?:string; stage?:import('../../../shared/work-stage').StagePlan };
    before?: GoalRevision; after?: GoalRevision;
  } }[];
  documents: {source:string;content:string}[];
  executions: { id: string; status: string; work_status: string; version: number; review?: number; field_check?: number; employee_name?:string; project_name?:string; workflow_name?:string; specialist_version?:string|null; has_report?:number; stage_json?:string|null; error: string | null; created_at: number }[];
};
export type GoalRevision = { title: string; requirement: string; verification: string };
export type GoalPlanDisplay = {
  stages:{id:string;name:string;exitCriteria:string[]}[];
  intents:{key:string;stage?:string;objective:string;criteria:string[];dependencies:string[]}[];
};
export type GoalIndex = { goals: Goal[]; work: Work[]; projects: { id: string; name: string }[] };
export type RunCommand = (action: string, input?: object) => Promise<boolean>;
export const statuses: Record<string, string> = {
  active: '进行中', awaiting_acceptance: '待验收', completed: '已达成', cancelled: '已废弃', paused: '已暂停', terminated: '已终止',
};
export const goalStatus = (goal: Goal) => goal.lifecycle_status ?? goal.status;
export const goalReadOnly = (goal: Goal) => goal.status === 'cancelled' || goal.lifecycle_status === 'paused';
export const verdictLabels: Record<string, string> = { supports: '支持', contradicts: '反驳', insufficient: '证据不足' };
export const localDate = (time: number | null) => time === null ? '' : new Date(time + 8 * 3600000).toISOString().slice(0, 10);
export const currentEvidence = (detail: GoalDetail, conditionId: string) => detail.evidence.filter(item =>
  item.criterion_id === conditionId && detail.candidates.some(candidate =>
    candidate.criterion_id === conditionId && candidate.artifact_id === item.artifact_id));
export function conditionProgress(detail: GoalDetail) {
  const required = detail.conditions.filter(condition => condition.required);
  const satisfied = required.filter(condition => {
    const evidence = currentEvidence(detail, condition.id);
    return evidence.some(item => item.verdict === 'supports') && !evidence.some(item => item.verdict === 'contradicts');
  });
  return { total: required.length, verified: satisfied.length };
}
