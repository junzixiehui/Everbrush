import type { ExecutionView } from '../../../../shared/execution';

export const executionLabels: Record<string, string> = { queued: '待推进', running: '进行中', succeeded: '已推进', failed: '执行失败', unknown: '结果待核对', waiting: '等待补充', blocked: '等待必要条件', planning: '待规划', awaiting_acceptance: '待验收', completed: '已验收完成' };
Object.assign(executionLabels, { recorded: '有历史证据', checking: '待核对', planned: '未执行' });
export function nodeFacts(view: ExecutionView, id: string) {
  const step = view.handover?.steps.find(item => item.key === id);
  if (step) return { ...step, owner: '需求推进员工', kind: step.status === 'planned' ? '后续计划' : '接管记录' };
  const job = view.jobs.find(job => job.id === id), request = job ? JSON.parse(job.request_json) : undefined;
  const result = job?.result_json ? JSON.parse(job.result_json) : undefined;
  const reviewStatus = view.work?.status === 'completed' || view.work?.status === 'awaiting_acceptance'
    ? view.work.status : 'queued';
  const status = job?.status ?? (id === 'review' ? reviewStatus : 'succeeded');
  const next = job?.status === 'unknown' ? '核实上次执行结果后，再决定是否继续。'
    : job?.status === 'failed' ? '修正问题后重试此节点。'
    : job?.status === 'blocked' ? '请检查执行权限和所需能力。' : '';
  if (id === 'signal') return { status, title: '收到一条真实消息', kind: '收到什么', summary: '先保留消息原文与来源，再判断是否需要形成工作。', owner: '信号接入服务', next: '按实际接收记录进入研判，消息本身不扩大执行权限。' };
  if (id === 'work') return { status, title: '正式接下这件工作', kind: '接下什么工作', summary: view.work?.title ?? '', owner: '工作受理服务', next: '核对完成标准与范围，采用合法计划。' };
  if (id === 'review') {
    const delivery = view.work?.delivery;
    return { status, title: delivery && status !== 'queued' ? '验收交付 · 第 ' + delivery.version + ' 版' : '验收交付',
      kind: '验收', owner: delivery?.actor === 'system' ? '系统' : '验收人（你）',
      summary: status === 'queued' ? '等待交付' : delivery ? '' : status === 'awaiting_acceptance' ? '暂时无法读取交付，请刷新后再验收。' : '暂时无法读取交付。' };
  }
  if (job?.kind === 'assessment') return { status, title: '判断是否需要形成工作', kind: '如何判断', summary: result?.reason || '结合当前消息和已知工作，提出受理、补充信息、关联或忽略的建议。', owner: '研判 Agent', next: result?.outcome === 'ignore' ? '本次无需新建工作，保留消息和判断依据。' : next };
  if (job?.kind === 'planning') return { status, title: '安排这件事的处理步骤', kind: '准备怎么做', summary: result?.summary || '协调 Agent 提出任务与依赖，系统校验后采用固定版本。', owner: '协调 Agent', next };
  if (request?.executorRef==='builtin:reference@1') {
    const receipt=result?.receipt;
    return {status,title:request.title,kind:'自主取证',summary:job?.reason || result?.summary || '匹配有权限的员工，读取本次授权的材料。',
      owner:receipt ? `取证员工（${receipt.employeeId}）` : '待匹配',
      next };
  }
  return { status, title: request?.title ?? '任务节点', kind: '实际怎么执行', summary: job?.reason || result?.summary || request?.outputRequirement || '按当前任务契约执行并保留结果。', owner: '专业 Agent', next };
}
