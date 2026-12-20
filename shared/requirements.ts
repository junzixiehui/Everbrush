export interface RequirementProject {
  id: string;
  name: string;
  active: boolean;
}

export interface HandoverStep {
  key: string;
  title: string;
  owner: string;
  status: 'recorded' | 'checking' | 'planned';
  summary: string;
  next: string;
  sources: string[];
  messages?: { thread: string; line: number; date: string; text: string }[];
}
export interface Handover {
  requirementId: string;
  issueId: number;
  projectId: string;
  capturedAt: number;
  steps: HandoverStep[];
}
export interface RequirementWork {
  handover?: Handover;
  id: string;
  projectId: string;
  title: string;
  status: string;
  revision: number;
  href: string;
}

export interface Requirement {
  id: string;
  projectId: string;
  title: string;
  scope: string;
  version: number;
  revision: number;
  workIds: string[];
  workVersions: Record<string, number>;
}

export interface RequirementGoal {
  id: string;
  title: string;
  objective: string;
  version: number;
  status: 'draft' | 'confirmed';
}

export interface RequirementAcceptance {
  verdict: 'accepted' | 'returned';
  evidence: string;
  actor: string;
  recordedAt: number;
  version: number;
  goals: RequirementGoal[];
  work: RequirementWork[];
}

export interface RequirementDetail extends Requirement {
  archived?: boolean;
  goals: RequirementGoal[];
  work: RequirementWork[];
  acceptance: RequirementAcceptance | null;
  issueTracker?: RequirementExternalSource;
}

export interface RequirementExternalSource {
  spaceId: number;
  issueId: number;
  title: string;
  state: string;
  category: string;
  matchedBy: ('assigned' | 'technicalOwner')[];
  lastReadAt: number;
  people?: { product: string; technical: string; frontend: string };
  schedule?: { state: string; development?: number; test?: number; release?: number;
    items?: { id: string; title: string; stage: string; assigned: string; assignedMis?: string; start?: number; end?: number; effort?: string; effortUnit?: string }[] };
  createdAt?: number;
  updatedAt?: number;
  groups?: { id: string; name: string }[];
  documents?: { title: string; url: string; kind: string; creator?: string; updater?: string }[];
}

export function requirementDisposition(state: string) {
  if (state === '已取消') return 'deleted';
  if (['已上线', '已投产'].includes(state)) return 'archived';
  return 'active';
}

export function hasPersonalRequirementSchedule(source?: RequirementExternalSource) {
  if (source?.schedule?.state !== 'SCHEDULED') return false;
  const personal = source.schedule.items?.filter(item => item.assignedMis === 'local-user' && item.start && item.end && Number(item.effort) > 0) ?? [];
  return [/评审/, /方案|设计/, /开发/, /联调/, /ST.*验收|验收/i, /发布|上线/]
    .every(stage => personal.some(item => stage.test(item.title)));
}

export interface RequirementDirectory {
  projects: RequirementProject[];
  work: RequirementWork[];
  requirements: RequirementDetail[];
}

export function requirementAcceptanceBaseline(requirement: RequirementDetail) {
  return JSON.stringify([
    requirement.revision,
    requirement.goals.map(goal => [goal.id, goal.version, goal.status]).sort(),
    requirement.work.map(work => [work.id, work.revision, work.projectId, work.status]).sort(),
  ]);
}
