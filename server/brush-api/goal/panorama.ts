/** GET /api/goals/:id/panorama. Actions identify existing commands, never grant permission. */
export type GoalNodeAction = 'acquire-context' | 'assess' | 'answer-assessment' | 'plan-outline' | 'confirm-outline' | 'plan-stage' | 'resume'
  | 'start-plan' | 'retry-execution' | 'accept' | 'return-delivery';

export interface GoalNode {
  contextSource?: 'document'|'research';
  id: string;
  kind: 'goal' | 'assessment' | 'outline' | 'stage' | 'work' | 'execution' | 'review';
  title: string;
  status: string;
  description?: string;
  criteria?: string[];
  questions?: { question: string; options: string[]; reason: string }[];
  factGaps?: { fact: string; source: string; reason: string }[];
  employeeId?: string;
  employeeName?: string;
  actions?: GoalNodeAction[];
  sources?: {skill:string;label:string;scope:string}[];
  evidenceIds?: string[];
  attentionIds?: string[];
  workId?: string;
  runId?: string;
  caseId?: string;
  choices?: string[];
  reviewHistory?: {verdict:string;report:string;hash:string}[];
  decision?: 'choose'|'approve';
  skillId?: string;
  period?: string;
}

export interface GoalPanorama {
  id: string;
  definitionVersion: number;
  version: number | null;
  planVersion: number | null;
  status: string;
  owner: string;
  currentNodeIds: string[];
  nodes: GoalNode[];
  edges: { from: string; to: string; kind: 'contains' | 'depends' | 'sequence' }[];
  assessmentId?: string;
  outlineId?: string;
  preview?: boolean;
  planId?: string;
  draftId?: string;
  achievementMode?: string;
  nextCheck?: number;
  periods?: {key:string;start:number;end:number;status:string}[];
}
