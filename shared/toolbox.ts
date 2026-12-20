
export type Usage = {
  actor: string;
  workflow: string;
  count: number | null;
  measure?: string;
  evidence: { label: string; href: string }[];
};

export type Capability = {
  id: string;
  name: string;
  kind: '工具' | '技能';
  category: string;
  description: string;
  scenario: string;
  problem: string;
  usage: Usage[];
  source?: string;
  registration?: { id: string; path: string; scope: 'global' | 'project'; enabled: number; version: string };
  relations?: { employees: string[]; agents: string[]; workflows: string[] };
  review?: 'collected' | 'accepted';
  bindings?: { actor: string; workflow: string; step: string; href: string | null }[];
};

export const workflowRoles = ['规划', '执行', '审核', '验收', '反馈'] as const;
export type WorkflowRole = typeof workflowRoles[number];
export type CapabilityMetadata = {
  chineseName: string;
  roles: WorkflowRole[];
  sourceLabel: string;
  ownership: '自建' | '非自建' | '待确认';
  scope: '公司' | '非公司' | '待确认';
  priority: 'P1' | 'P2' | 'P3';
};
export type CatalogCapability = Capability & CapabilityMetadata;

// Only installed or locally registered capabilities belong in a fresh workspace.
export const catalog: Capability[] = [];
