import type { SkillDomain, SkillStage } from '../../../../shared/skill-map';
import { reviewedSkills } from './skill-map-reviewed';

const generalPurposeSkills = new Set([
  'eli5', 'grill-me', 'grill-with-docs', 'grilling', 'i-have-adhd', 'knowledge-anatomy', 'learn',
  'planning-with-files', 'read', 'research', 'summarize', 'teach', 'think', 'to-questionnaire', 'wait-what', 'wizard', 'write',
]);

const middleware: Record<string, [string, SkillStage]> = {
};
const domainRules: [SkillDomain, RegExp][] = [
  ['营销业务运营及排查', /impression|advert|persona|crowd|segment|marketing|广告/i],
  ['视觉与音视频', /hyperframe|remotion|image|animation|video|audio|gsap|lottie|three|canvas|media|visual|cover|slides|ppt/i],
  ['产品与体验设计', /design-os|frontend-design|prototype|taste|impeccable|(^|-)ui($|-)|界面设计/i],
  ['数据与商业分析', /^bi-|data|sql|db-query|spreadsheet|excel|chart|finance|商业分析/i],
  ['知识管理与沉淀', /wiki|knowledge|ingest|summarize|obsidian|知识库/i],
  ['内容创作与发布', /writing|write|article|docx|pdf|wechat|写作/i],
  ['软件工程验收', /tdd|test|debug|bug|review|git|commit|lint|deploy|verify|验收/i],
  ['需求流程开发', /code|thrift|architecture|refactor|css|tailwind|编码|技术方案/i],
  ['项目与办公协作', /meeting|project|plan|office|report|workflow|task|calendar|schedule|requirement|会议/i],
  ['Agent 与自动化', /agent|skill|mcp|automat|codex|claude|prompt|^gsd|^chat|^model/i],
];
const stageRules: [SkillStage, RegExp][] = [
  ['评审与验证', /review|test|verify|audit|lint|check|验收/i],
  ['分析与诊断', /debug|bug|diagnos|分析|诊断/i],
  ['发布与交付', /deploy|publish|ship|release|commit|push|发布/i],
  ['监控与跟进', /monitor|followup|alert|heartbeat|监控/i],
  ['复盘与沉淀', /capture|knowledge|wiki|memory|archive|复盘|归档/i],
  ['规划与设计', /design|plan|roadmap|brainstorm|prototype|设计/i],
  ['采集与调研', /read|query|find|search|research|ingest|查询/i],
  ['制作与实现', /build|code|write|image|video|hyperframes|render|remotion|create|edit|制作/i],
];

export function classifySkill(name: string, description: string): { domain: SkillDomain; stages: SkillStage[]; displayName?: string } {
  const component = Object.hasOwn(middleware, name) ? middleware[name] : undefined;
  const reviewed = reviewedSkills.get(name);
  if (reviewed) return { ...reviewed, domain: generalPurposeSkills.has(name) ? '通用领域' : reviewed.domain, displayName: component?.[0] };
  if (component) return { displayName: component[0], domain: '中间件与组件' as const, stages: [component[1]] };
  const domain = domainRules.find(([, rule]) => rule.test(name))?.[0]
    ?? domainRules.find(([, rule]) => rule.test(description))?.[0] ?? '待分类';
  const stages: SkillStage[] = name === 'tdd' ? ['制作与实现', '评审与验证']
    : stageRules.filter(([, rule]) => rule.test(name)).map(([stage]) => stage);
  if (!stages.length) stages.push(stageRules.find(([, rule]) => rule.test(description))?.[0] ?? '阶段待确认');
  return { domain, stages };
}
