import { approvalChoices } from './approvals';
import { validateWorkflowEdges, type WorkflowEdge } from '../../../brush-domain/workflow/service/graph';

type Row = Record<string, unknown>;
type Threshold = { metric: string; minimum: number };
export const workDiscoveryExecutor = 'discover-work';

export function configuredNodeThresholds(value: unknown): Threshold[] {
  if (!Array.isArray(value)) throw new Error('验收规则必须是数组');
  return value.map(rule => {
    if (!rule || typeof rule.metric !== 'string' || !rule.metric.trim() || typeof rule.minimum !== 'number'
      || !Number.isFinite(rule.minimum)) {
      throw new Error('数值门控必须声明指标名及有效的最低阈值');
    }
    return { metric: rule.metric, minimum: rule.minimum };
  });
}

export function validateRunnableConfiguration(configuration: {
  rootWorkflowId: string;
  definitions: Record<string, { workflow: Row; nodes: Row[]; edges: Row[] }>;
  tasks: Record<string, Row>;
}) {
  const { workflow, nodes, edges } = configuration.definitions[configuration.rootWorkflowId];
  const workflowRules = JSON.parse(String(workflow.acceptance_rules_json));
  if (!Array.isArray(workflowRules) || workflowRules.length !== 0) {
    throw new Error('流程级验收尚未接入，请将门控配置在业务任务上');
  }
  validateWorkflowEdges(edges as unknown as WorkflowEdge[]);
  for (const node of nodes) {
    const task = configuration.tasks[String(node.business_task_id)];
    const config = JSON.parse(String(node.config_json));
    if (Object.keys(JSON.parse(String(node.input_mapping_json))).length || !config || Array.isArray(config) ||
      typeof config !== 'object' || Object.keys(config).some(key => !['choices', 'instruction', 'readOnly'].includes(key))) {
      throw new Error('节点包含尚未接入的执行配置');
    }
    const human = node.node_type === 'human' && node.executor_kind === 'human';
    const agent = node.node_type === 'task' && node.executor_kind === 'agent' && config.readOnly === true;
    const discovery = node.node_type === 'task' && node.executor_kind === 'system' && node.executor_ref === workDiscoveryExecutor;
    if (!human && !agent && !discovery) throw new Error(`节点尚未接入通用调度：${node.name}`);
    if (human && !node.human_gate_instruction && (typeof config.instruction !== 'string' || !config.instruction.trim())) {
      throw new Error(`人工节点需要审批说明：${node.name}`);
    }
    if (human || node.human_gate_kind) approvalChoices(config);
    const thresholds = task ? configuredNodeThresholds(JSON.parse(String(task.acceptance_rules_json))) : [];
    if (thresholds.length) throw new Error(`当前节点不支持数值门控：${node.name}`);
  }
}
export function evaluateThresholds(thresholds: Threshold[], metrics: Record<string, number | null>) {
  const checks = thresholds.map(({ metric, minimum }) => {
    const observed = Object.hasOwn(metrics, metric) ? metrics[metric] : null;
    const actual = typeof observed === 'number' && Number.isFinite(observed) ? observed : null;
    return { metric, minimum, actual, passed: actual !== null && actual >= minimum };
  });
  return { checks, passed: checks.every(check => check.passed) };
}
