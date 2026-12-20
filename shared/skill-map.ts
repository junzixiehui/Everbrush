import type { CatalogCapability } from './toolbox';

export const skillDomains = ['通用领域', '中间件与组件', '需求流程开发', '软件工程验收', '产品与体验设计', '数据与商业分析',
  '内容创作与发布', '知识管理与沉淀', '视觉与音视频', '项目与办公协作', 'Agent 与自动化',
  '营销业务运营及排查', '待分类'] as const;
export const skillStages = ['采集与调研', '分析与诊断', '规划与设计', '制作与实现', '评审与验证',
  '发布与交付', '监控与跟进', '复盘与沉淀', '阶段待确认'] as const;
export type SkillDomain = typeof skillDomains[number];
export type SkillStage = typeof skillStages[number];
export type SkillClassification = { domain: SkillDomain; stages: SkillStage[] };
export type SkillInstallScope = 'global' | 'project';
export type SkillScopeFilter = SkillInstallScope | 'all';
export const skillScopeLabels: Record<SkillInstallScope, string> = { global: '全局技能', project: '项目技能' };
export type SkillMapEntry = {
  id: string;
  name: string;
  displayName: string;
  path: string;
  description: string;
  enabled: boolean;
  domain: SkillDomain;
  stages: SkillStage[];
  authorSource: string;
  installation?: 'Claude' | 'Codex';
  installScopes?: SkillInstallScope[];
  toolboxId?: string;
  review?: CatalogCapability['review'];
};
export type SkillMapCatalog = {
  skills: SkillMapEntry[];
  errors: { path: string; message: string }[];
  unmatched: CatalogCapability[];
};
