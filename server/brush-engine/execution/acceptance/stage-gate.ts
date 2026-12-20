import { majorStages, validStage, type MajorStage, type StagePlan } from '../../../../shared/work-stage.js';

export const exitCriteria: Record<MajorStage,string[]> = {
  '需求探索':['问题与价值','现状证据','可行性与缺口'],
  '需求澄清':['范围与非目标','业务规则与约束','成功与失败判据','验收边界'],
  '需求 Spec':['功能规格','异常与边界场景','可验证验收用例'],
  '方案设计':['产品方案','技术方案与接口','风险与验证方案'],
  '研发准备':['任务拆解','依赖就绪证据','环境与授权检查'],
  '需求开发':['实现与变更记录','自测结果','评审结论'],
  '需求联调':['接口验证记录','端到端验证结果','异常路径验证'],
  '需求测试':['测试用例与实测结果','缺陷处理结论','回归证据'],
  '需求验收':['验收标准对照','业务验收结论','发布授权'],
  '部署与验证':['部署回执','线上验证结果','效果复核'],
};

export function gateSchema(major:MajorStage) {
  return {type:'object',additionalProperties:false,required:['quotes','unresolved'],
    properties:{quotes:{type:'object',additionalProperties:false,required:exitCriteria[major],
      properties:Object.fromEntries(exitCriteria[major].map(key=>[key,{type:'string'}]))},
      unresolved:{type:'array',items:{type:'string'}}}};
}

export function gatePrompt(major:MajorStage) {
  const index = majorStages.indexOf(major);
  return '本轮固定为'+major+'。只完成本阶段工作，不执行后续阶段。'+
    (index<5 ? '禁止正式开发、修改实现或执行部署。已有脚本和实测结果仅作探索依据。' : '')+
    '退出条件为'+exitCriteria[major].join('、')+'。在 recommendation 交付完整文档。gate.quotes 每项引用该文档中一段不同的连续原文，至少8字，必须有真实依据。缺证填空串，未决问题列入 gate.unresolved，不能将建议当成业务决定。'+
    '可自主补齐时 next 首项只写本阶段下一动作。全部满足时 next 首项规划'+(majorStages[index+1] ?? '收尾')+'的第一步。禁止自行切换大阶段。';
}

type Receipt = {stage:StagePlan; recommendation:string; evidenceIds:string[];
  gate?:{quotes:Record<string,string>; unresolved:string[]}; requiresHumanAcceptance?:boolean; clarificationQuestions?:string[]};

export function nextMajor(major:MajorStage, passed:boolean) {
  if (!majorStages.includes(major)) throw new Error('未知阶段');
  return passed ? majorStages[majorStages.indexOf(major)+1] ?? null : major;
}

export function evaluateGate(major:MajorStage, result:Receipt) {
  if (!validStage(result.stage) || result.stage.major!==major) throw new Error('执行阶段与引擎指定阶段不一致');
  const seen = new Set<string>();
  const missing = exitCriteria[major].filter(key=>{
    const quote = result.gate?.quotes?.[key]?.trim();
    if (!quote || quote.length<8 || seen.has(quote) || !result.recommendation?.includes(quote)) return true;
    seen.add(quote);
    return false;
  });
  const passed = !missing.length && !!result.evidenceIds?.length && result.gate?.unresolved?.length===0
    && !result.requiresHumanAcceptance && !result.clarificationQuestions?.length;
  const next = nextMajor(major,passed);
  return {major,missing,passed,next};
}

export function readyForDevelopment(history:Receipt[]) {
  if (!Array.isArray(history) || history.length!==5) return false;
  return history.every((result,index)=>result && validStage(result.stage) && result.stage.major===majorStages[index]
    && evaluateGate(majorStages[index],result).next===majorStages[index+1]);
}

export const deliveryStages = {
  design:'方案设计', code:'需求开发', verification:'需求联调',
} as const;

export function deliveryGate(key:string, output:Record<string,unknown>, invocation:string) {
  const major = deliveryStages[key as keyof typeof deliveryStages];
  if (!major || !validStage(output.stage) || output.stage.major!==major || typeof output.recommendation!=='string') return false;
  return evaluateGate(major,{stage:output.stage,recommendation:output.recommendation,
    gate:output.gate as Receipt['gate'],evidenceIds:[invocation]}).passed;
}
