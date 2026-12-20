export const majorStages = ['需求探索','需求澄清','需求 Spec','方案设计','研发准备','需求开发','需求联调','需求测试','需求验收','部署与验证'] as const;
export type MajorStage = typeof majorStages[number];
export type StagePlan = { major: MajorStage; minor: string; next: string[] };
export function stageSchema(allowed: readonly string[] = majorStages) {
  return {
    type:'object', additionalProperties:false, required:['major','minor','next'],
    properties:{ major:{type:'string',enum:allowed}, minor:{type:'string'}, next:{type:'array',items:{type:'string'}} }
  };
}

export function validStage(value: unknown): value is StagePlan {
  const plan = value as StagePlan | null;
  const label = (text: unknown) => typeof text === 'string' && !!text.trim() && text.length <= 60 && !/[\r\n]/.test(text);
  return !!plan && majorStages.includes(plan.major) && label(plan.minor) && Array.isArray(plan.next)
    && plan.next.length <= 5 && plan.next.every(label) && new Set([plan.minor,...plan.next].map(s => s.trim())).size === plan.next.length + 1;
}

type Run = {
  reopened?: number;
  proposed_stage_json?: string|null;
  status: string; work_status?: string; review?: number|null; field_check?: number|null;
  workflow_version_id?: string; stage_json?: string|null; clarification_ready?: number|null;
};

export function workStage(run: Run) {
  const plan = run.stage_json ? JSON.parse(run.stage_json) : null;
  const document = run.workflow_version_id === 'delivery-document-v1';
  const fixed = (run.review && !run.stage_json) || run.field_check ? majorStages[0]
    : document && !run.stage_json ? majorStages[1] : undefined;
  const dynamic = !document && typeof plan?.planId === 'string' && typeof plan.major === 'string'
    && typeof plan.minor === 'string' && Array.isArray(plan.next);
  const proposed: {major:string;minor:string;next:string[]}|null =
    dynamic || (validStage(plan) && (!fixed || fixed === plan.major)) ? plan : null;
  const major = fixed ?? proposed?.major ?? '待规划';
  const minor = proposed?.minor ?? (run.review ? '首轮盘点' : run.field_check ? '本地字段核对'
    : document ? (run.clarification_ready ? '技术方案草稿' : '核对需求与待澄清问题') : '待规划');
  const status = run.reopened ? '已转入需求澄清，保留原产出' : run.work_status === 'cancelled' ? '已取消'
    : run.status === 'failed' ? '执行失败'
    : run.work_status === 'awaiting_acceptance' ? (run.review ? '待审批' : '待验收')
    : run.work_status === 'completed' ? (run.review ? '已审批' : '已验收')
    : ({queued:'已排队', running:'执行中', completed:'已交付', waiting_input:'等待输入'} as Record<string,string>)[run.status] ?? '待核对';
  const update = run.proposed_stage_json ? JSON.parse(run.proposed_stage_json) : null;
  const next = validStage(update) && update.major === major ? update.next : proposed?.next ?? [];
  return { major, minor, status, next };
}
