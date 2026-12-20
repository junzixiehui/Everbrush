import type { Capability, WorkflowRole } from './toolbox';

const entries: [string, string, WorkflowRole, string, string][] = [
  ["check","交付准备检查","审核","检查差异、PR 和发布准备","tw93/Waza"],
  ["health","Agent 环境健康检查","审核","核对规则、钩子、MCP 与配置漂移","tw93/Waza"],
  ["hunt","故障排查","执行","从症状和实际证据定位问题","tw93/Waza"],
  ["learn","专题调研与整理","规划","从多份资料整理可复用的专题知识","tw93/Waza"],
  ["read","网页与 PDF 阅读","执行","获取网页和 PDF 的可读正文","tw93/Waza"],
  ["think","方案推演","规划","比较方案并形成实施前的决策","tw93/Waza"],
  ["ui","界面实现与视觉修整","执行","对照实际截图实现和调整界面","tw93/Waza"],
  ["write","中英文文案改写","执行","起草、润色和本地化文字","tw93/Waza"],
  ["ask-matt","Matt 方法问答","反馈","为采用 Matt 的工程方法提供参考","mattpocock/skills"],
  ["code-review","规范与规格代码评审","审核","核对代码差异是否满足规范和需求","mattpocock/skills"],
  ["codebase-design","代码模块设计","规划","设计模块接口和依赖边界","mattpocock/skills"],
  ["diagnosing-bugs","疑难故障诊断","执行","复现问题并验证根因","mattpocock/skills"],
  ["domain-modeling","领域建模","规划","定义业务对象、术语和关系","mattpocock/skills"],
  ["grill-me","方案追问","规划","通过追问明确设计中的关键决定","mattpocock/skills"],
  ["grill-with-docs","结合文档追问方案","规划","读取项目文档后澄清设计分歧","mattpocock/skills"],
  ["grilling","方案追问与决策","规划","按依赖逐轮确认设计选择","mattpocock/skills"],
  ["handoff","Agent 工作交接","反馈","将工作状态整理为交接资料","mattpocock/skills"],
  ["implement","按规格或工单实现","执行","实施已有规格或工单","mattpocock/skills"],
  ["improve-codebase-architecture","代码架构改进","规划","识别模块重构机会并形成候选方案","mattpocock/skills"],
  ["prototype","验证型原型","执行","用小原型验证状态或交互","mattpocock/skills"],
  ["research","一手资料调研","规划","查证原始资料并保存结论","mattpocock/skills"],
  ["setup-matt-pocock-skills","Matt 技能配置","执行","配置技能组依赖的工作方式","mattpocock/skills"],
  ["tdd","测试驱动开发","执行","先写行为测试再实现","mattpocock/skills"],
  ["teach","互动式讲解","反馈","按学习目标解释概念并检查理解","mattpocock/skills"],
  ["to-questionnaire","整理成问卷","规划","把待决定事项整理为结构化问题","mattpocock/skills"],
  ["to-spec","整理成规格","规划","把讨论结果写成可实施规格","mattpocock/skills"],
  ["to-tickets","规格拆解为工单","规划","把规格拆成可分派的交付切片","mattpocock/skills"],
  ["triage","问题与外部 PR 分诊","审核","分类并核实问题和外部改动","mattpocock/skills"],
  ["wait-what","重新解释","反馈","换一种说法澄清难懂的内容","mattpocock/skills"],
  ["wayfinder","大型任务决策路线","规划","用决策工单拆解长周期问题","mattpocock/skills"],
  ["wizard","人工操作向导","执行","生成可按步执行的人工操作向导","mattpocock/skills"],
  ["writing-for-agents","Agent 指引编写","执行","编写技能与 Agent 配置说明","mattpocock/skills"],
  ["claude-handoff","Claude 工作交接","反馈","整理 Claude 会话的交接文档","mattpocock/skills"],
  ["implement-spec","规格转代码","执行","将确定的规格实现为代码","mattpocock/skills"],
  ["loop-me","工作流规格追问","规划","追问工作流的业务和步骤边界","mattpocock/skills"],
  ["migrate-to-shoehorn","测试类型断言迁移","执行","替换测试中的类型断言写法","mattpocock/skills"],
  ["retro","编程会话复盘","反馈","整理会话中的经验和改进事项","mattpocock/skills"],
  ["scaffold-exercises","编程练习脚手架","执行","创建练习、解答和讲解文件骨架","mattpocock/skills"],
  ["setup-pre-commit","提交前检查配置","执行","配置提交前的格式、类型和测试检查","mattpocock/skills"],
  ["setup-ts-deep-modules","TypeScript 模块边界配置","执行","自动检查包内部依赖边界","mattpocock/skills"],
  ["writing-beats","文章段落节奏","执行","将写作材料按叙述节奏组织","mattpocock/skills"],
  ["writing-fragments","写作素材采集","执行","提炼文章素材和片段","mattpocock/skills"],
  ["writing-shape","逐段成稿","执行","用已有素材逐段组织正文","mattpocock/skills"],
  ["chief-of-staff","工作事项统筹","规划","梳理当前事项和后续优先级","mattpocock/skills"],
];

const categories: Record<WorkflowRole, string> = {
  规划: '规划与设计', 执行: '任务执行', 审核: '质量检查', 验收: '验收检查', 反馈: '交接与反馈',
};

export const maintainerSkills = new Map(entries.map(([id, chineseName, role, description, repository]) => [
  id, { chineseName, role, description, category: categories[role], source: 'https://github.com/' + repository },
] as const));

export const maintainerCatalog: Capability[] = [...maintainerSkills].map(([id, skill]) => ({
  id, name: id, kind: '技能', category: skill.category, description: skill.description,
  scenario: '', problem: '', source: skill.source, usage: [],
}));
