
export type CapabilityGuide = { purpose: string; input: string; output: string; method: string; constraints: string };
export const guideLabels: Record<keyof CapabilityGuide, string> = {
  purpose: '主要职责', input: '需要什么', output: '能交付什么', method: '怎么做', constraints: '约束与边界',
};
export const conceptDescriptions = {
  people: '数字员工是长期负责一类工作的角色，承接事项并跟进到交付、验收或移交。',
  flows: '工作流规定一类工作如何完成：从所需输入，经过执行步骤，到交付与验收。',
  agents: 'Agent 是承担具体智能任务的执行角色，按职责和约束使用本地技能完成工作。',
};
const agentTasks: Record<string, [string, string, string, string?]> = {
  controller: ['核对工作归属与路由依据', '原始通知、项目登记和路由规则', '项目归属及判断依据'],
  coordinator: ['组织研发事项推进与步骤交接', '交办目标、已有证据和可用工作流', '执行范围、工作流选择和交接要求'],
  specialist: ['分析单测失败原因并提出修改建议', '失败日志、失败用例及同提交源码', '诊断报告、源码引用与待确认问题'],
};
const workflowTasks: Record<string, [string, string, string]> = {
};
export function agentGuide(agent: { agent_key: string; role: string; instructions: string }): CapabilityGuide {
  const task = agentTasks[agent.agent_key];
  return { purpose: task?.[0] || agent.instructions, input: task?.[1] || '事项目标、当前上下文和交接要求',
    output: task?.[2] || (agent.role === 'coordinator' ? '推进安排、交接要求和阻塞说明' : '任务结果、依据和未解决问题'),
    method: task?.[3] || (agent.role === 'controller' ? '核对来源与项目 → 检查路由规则 → 给出归属及依据'
      : agent.role === 'coordinator' ? '确认范围 → 选择获准流程 → 组织交接 → 核对结果并提交验收'
      : '核对输入 → 按本地技能分析或执行 → 检查结果 → 返回产物和依据'),
    constraints: '按本次任务授权执行。缺少输入或证据时，明确报告缺口。' };
}
export function flowGuide(flow: { workflow_key: string; name: string; definition_json: string }): CapabilityGuide {
  const definition = JSON.parse(flow.definition_json);
  const task = flow.workflow_key === 'test-handoff' && definition.steps?.some((step: { agentVersionId?: string }) => step?.agentVersionId === 'delivery-handoff-v1')
    ? ['核对待测版本、提交提测并跟进 QA', '待测分支与提交、CI 与自测结果、评审证据和提测授权', '提测材料、提测单与 QA 回执']
    : workflowTasks[flow.workflow_key];
  return { purpose: task?.[0] || flow.name, input: task?.[1] || '交办目标及各步骤要求的资料，启动前核对',
    output: task?.[2] || definition.output || '尚未填写交付要求，接入前须补齐',
    method: flow.workflow_key === 'delivery' && definition.steps?.some((step: { key?: string }) => step?.key === 'intake')
      ? '收到 需求管理平台的需求后先回读需求和排期，再核对资料。条件齐备后依次推进排期、研发和提测，最后提交人工验收。当前已接入试点受理，专项自动调度待接通。'
      : '按下方步骤推进，前置输入和授权满足后执行；保留交接、产物与验证记录。',
    constraints: '缺少输入或授权时暂停，按完成条件核验交付。' };
}
export function employeeGuide(employee: { id: string; responsibility: string }): CapabilityGuide {
  const deliveries: Record<string, string> = {
    'project-coordinator': '项目里程碑、依赖核验、协调行动及带来源的阶段复盘；1215 本地试点已接入',
    development: '诊断报告、技术方案或项目交付；已接入范围见下方工作流',
    office: '会议纪要、行动项、待办进展和周报',
    release: '变更草稿、发布状态、检测结果与异常说明',
    learning: '认知条目、知识索引及已验收经验的适用条件',
    followup: '需求与项目进度、研发交付、测试回执、人工发布交接及上线验收',
    'work-manager': '目标与配置、路由决定、优先级与分派依据',
    'self-evolution': '工作流验收、问题归因、修复与复验记录',
  };
  return { purpose: employee.id === 'development' ? '负责研发事项的组织推进、技术交付与结果跟进' : employee.responsibility,
    input: '明确的交办目标、所属项目、必要资料和本次授权',
    output: deliveries[employee.id] || '职责范围内的工作结果、依据、阻塞及下一步；已接入范围见下方工作流',
    method: '按关联工作流推进事项，由步骤配置的执行者完成交接、执行和验收准备。',
    constraints: '仅承接职责与项目范围内的工作；外部动作逐项服从授权，业务验收由事项负责人决定。' };
}
