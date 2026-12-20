export interface GoalCriterion {
  key: string;
  requirement: string;
  required: boolean;
  verificationSpecRef: { method: string };
  evidenceSpecRef: { requirement: string };
}
export interface GoalConfiguration {
  id: string;
  revision: number;
  version: number;
  status: 'draft' | 'confirmed';
  progressionStatus: 'active';
  subjectType: 'global' | 'project' | 'requirement';
  subjectId: string | null;
  contributingProjectRefs: string[];
  purpose: 'delivery' | 'value';
  title: string;
  objective: string;
  scopeRef: { includes: string; excludes: string };
  ownerRef: { kind: 'user'; id: string };
  dueAt: number | null;
  acceptanceCriteria: GoalCriterion[];
  deliverableSpecRefs: { description: string }[];
  constraintRefs: { description: string }[];
  sourceRefs: { kind: 'manual'; goalId: string }[];
  changeBasisRef: { actor: string; reason: string };
  createdAt: number;
  updatedAt: number;
}
