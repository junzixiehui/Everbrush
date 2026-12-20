export type Stage = {
  id: string;
  name: string;
  parent?: string;
  dependencies: string[];
  exitCriteria: string[];
};
export type Intent = {
  blockedReason?: string;
  contextSource?: 'document'|'research';
  publicTopic?: string;
  key: string;
  objective: string;
  stage?: string;
  employeeId?: string;
  skillId?: string;
  workflowId?: string;
  decision?: 'choose' | 'approve';
  output?: 'document' | 'process';
  references?: string[];
  reviewSkillId?: string;
  priorChoiceWorkId?: string;
  dependencies: string[];
  criteria: string[];
};
export type GoalPlan = { stages: Stage[]; intents: Intent[] };
export class InvalidGoalPlan extends Error {}

const maxNodes = 128;
const identifier = /^[a-zA-Z0-9_-]{1,64}$/;
const validText = (text: unknown) => typeof text === 'string' && text.trim() && text.length <= 1000;
function checkList(values: string[], required = false) {
  if (!Array.isArray(values) || (required && !values.length) || values.length > maxNodes ||
      values.some(value => !validText(value)) || new Set(values).size !== values.length) {
    throw new InvalidGoalPlan('依赖与验收条件须为不重复的文本列表，验收条件不能为空。');
  }
}

// Expand parent and dependency constraints into a single graph before dispatch.
export function compilePlan(plan: GoalPlan) {
  if (!Array.isArray(plan?.stages) || !Array.isArray(plan.intents) || !plan.intents.length ||
      plan.stages.length + plan.intents.length > maxNodes) throw new InvalidGoalPlan('计划缺少工作意图或节点过多。');
  const graph = new Map<string, string[]>();
  const stages = new Map<string, Stage>();
  for (const stage of plan.stages) {
    if (typeof stage?.id !== 'string' || !identifier.test(stage.id) || stages.has(stage.id) ||
        !validText(stage.name)) throw new InvalidGoalPlan('阶段标识无效、重复或缺少阶段名称。');
    checkList(stage.dependencies);
    checkList(stage.exitCriteria, true);
    stages.set(stage.id, stage);
    graph.set('stage:'+stage.id, []);
  }
  for (const stage of plan.stages) {
    if (stage.parent === undefined) continue;
    const parent = graph.get('stage:'+stage.parent);
    if (typeof stage.parent !== 'string' || !parent) throw new InvalidGoalPlan('上级阶段不存在。');
    parent.push('stage:'+stage.id);
  }
  const criteria = new Map<string, string[]>();
  for (const intent of plan.intents) {
    const node = 'work:'+intent?.key;
    if (typeof intent?.key !== 'string' || !identifier.test(intent.key) || graph.has(node) ||
        !validText(intent.objective)) throw new InvalidGoalPlan('意图键无效、重复或缺少工作内容。');
    if (intent.references!==undefined) {
      checkList(intent.references);
      if (intent.references.length>8 || intent.references.some(path=>!path.endsWith('.md') ||
        path.split('/').some(part=>!part || part.startsWith('.') || /[\\\0]/.test(part))))
        throw new InvalidGoalPlan('参考资料仅允许项目内的 Markdown 文件，最多八份。');
    }
    if ([intent.employeeId,intent.skillId,intent.workflowId,intent.reviewSkillId,intent.priorChoiceWorkId].some(v=>v!==undefined && !validText(v)) ||
        (intent.blockedReason!==undefined && !validText(intent.blockedReason)) ||
        (intent.contextSource!==undefined && !['document','research'].includes(intent.contextSource)) ||
        (intent.contextSource==='research' && !validText(intent.publicTopic)) ||
        (intent.output!==undefined && !['document','process'].includes(intent.output)) ||
        (intent.priorChoiceWorkId && intent.decision!=='choose') ||
        (intent.output==='document' && intent.decision==='choose') ||
        (intent.reviewSkillId && (intent.output!=='document' || intent.decision==='choose')) ||
        (intent.decision!==undefined && !['choose','approve'].includes(intent.decision)))
      throw new InvalidGoalPlan('请核对执行员工、能力和人工决定类型。');
    checkList(intent.dependencies);
    checkList(intent.criteria, true);
    const needs = intent.dependencies.map(key => 'work:'+key);
    const checks = new Set(intent.criteria);
    if (intent.stage !== undefined) {
      if (typeof intent.stage !== 'string' || !stages.has(intent.stage)) throw new InvalidGoalPlan('工作所属阶段不存在。');
      graph.get('stage:'+intent.stage)!.push(node);
      const ancestors = new Set<string>();
      let current: string | undefined = intent.stage;
      while (current !== undefined) {
        if (ancestors.has(current)) throw new InvalidGoalPlan('阶段层级形成循环。');
        ancestors.add(current);
        const stage: Stage = stages.get(current)!;
        stage.dependencies.forEach(id => needs.push('stage:'+id));
        // A prerequisite cannot prove the later delivery it unlocks.
        if (!plan.intents.some(other => other.stage===intent.stage && other.dependencies.includes(intent.key)))
          stage.exitCriteria.forEach(value => checks.add(value));
        current = stage.parent;
      }
    }
    criteria.set(intent.key, [...checks]);
    graph.set(node, needs);
  }
  const ordered: string[] = [];
  const visiting = new Set<string>();
  function visit(node: string) {
    if (ordered.includes(node)) return;
    if (visiting.has(node)) throw new InvalidGoalPlan('阶段或工作依赖形成循环。');
    visiting.add(node);
    const needs = graph.get(node);
    if (!needs || (node.startsWith('stage:') && !needs.length)) throw new InvalidGoalPlan('缺失依赖或阶段未安排工作。');
    needs.forEach(visit);
    visiting.delete(node);
    ordered.push(node);
  }
  graph.forEach((_, node) => visit(node));
  return {
    criteria,
    evaluate(accepted: Set<string>) {
      const complete = new Set<string>();
      const ready: Intent[] = [];
      for (const node of ordered) {
        if (!graph.get(node)!.every(dependency => complete.has(dependency))) continue;
        if (node.startsWith('stage:') || accepted.has(node.slice(5))) complete.add(node);
        else {
          const intent=plan.intents.find(intent => intent.key === node.slice(5))!;
          if (!intent.blockedReason) ready.push(intent);
        }
      }
      return { ready, complete, satisfied: complete.size === ordered.length };
    }
  };
}

export function verifiedOutput(checks: string[], result: {
  recommendation?: string; evidenceIds?: string[]; proof?: string[];
}) {
  const proof = result?.proof;
  return Array.isArray(proof) && proof.length === checks.length && new Set(proof).size === checks.length &&
    typeof result.recommendation === 'string' && proof.every(text => typeof text === 'string' &&
      text.trim().length >= 8 && result.recommendation!.includes(text)) &&
    Array.isArray(result.evidenceIds) && ['goal-version','delegation-input'].every(id => result.evidenceIds!.includes(id));
}
