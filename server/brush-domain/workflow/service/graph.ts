export type WorkflowNode = {
  node_key: string; name: string; node_type: string; business_task_id: string;
  executor_kind: 'system' | 'human' | 'agent'; executor_ref: string | null; agent_version_id: string | null;
  config_json: string; human_gate_kind: string | null; human_gate_instruction: string | null;
};
export type WorkflowEdge = {
  edge_key: string; from_node_key: string; to_node_key: string; condition_json: string | null; is_default: number;
};
type Scalar = string | number | boolean | null;
type Condition = { field: string; equals: Scalar };
export type NodeResult = Record<string, unknown>;

function edgeCondition(edge: WorkflowEdge): Condition {
  const condition = JSON.parse(String(edge.condition_json));
  if (!condition || typeof condition.field !== 'string' ||
    !/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)*$/.test(condition.field) ||
    !(condition.equals === null || ['number', 'string', 'boolean'].includes(typeof condition.equals))) {
    throw new Error(`条件连线需要结果字段和等值条件：${edge.edge_key}`);
  }
  return condition;
}

export function validateWorkflowEdges(edges: WorkflowEdge[]) {
  for (const source of new Set(edges.map(edge => edge.from_node_key))) {
    const outgoing = edges.filter(edge => edge.from_node_key === source);
    if (!outgoing.some(edge => edge.condition_json !== null || edge.is_default)) continue;
    if (outgoing.filter(edge => edge.is_default).length !== 1 ||
      outgoing.some(edge => !edge.is_default && edge.condition_json === null)) {
      throw new Error(`条件分支必须有一条默认连线，其余连线均需声明条件：${source}`);
    }
    const conditions = outgoing.filter(edge => !edge.is_default).map(edgeCondition);
    if (new Set(conditions.map(condition => condition.field)).size !== 1 ||
      new Set(conditions.map(condition => condition.equals)).size !== conditions.length) {
      throw new Error(`同一节点的条件分支须检查同一字段，且目标值不能重复：${source}`);
    }
  }
}

export function selectedEdges(outgoing: WorkflowEdge[], result: NodeResult) {
  const conditional = outgoing.filter(edge => edge.condition_json !== null);
  if (!conditional.length) return outgoing;
  const matched = conditional.find(edge => {
    const condition = edgeCondition(edge);
    const value = condition.field.split('.').reduce<unknown>((current, key) =>
      current && typeof current === 'object' && Object.hasOwn(current, key)
        ? (current as NodeResult)[key] : undefined, result);
    return value === condition.equals;
  });
  return matched ? [matched] : outgoing.filter(edge => edge.is_default);
}

export function readyWorkflowNodes(nodes: WorkflowNode[], edges: WorkflowEdge[], results: Map<string, NodeResult>) {
  const excluded = new Set<string>();
  const selected = new Set<string>();
  for (const [key, result] of results) {
    for (const edge of selectedEdges(edges.filter(edge => edge.from_node_key === key), result)) {
      selected.add(edge.edge_key);
    }
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const node of nodes) {
      if (results.has(node.node_key) || excluded.has(node.node_key)) continue;
      const incoming = edges.filter(edge => edge.to_node_key === node.node_key);
      if (incoming.length && incoming.every(edge => excluded.has(edge.from_node_key) ||
        (results.has(edge.from_node_key) && !selected.has(edge.edge_key)))) {
        excluded.add(node.node_key);
        changed = true;
      }
    }
  }
  return {
    ready: nodes.filter(node => !results.has(node.node_key) && !excluded.has(node.node_key) &&
      edges.filter(edge => edge.to_node_key === node.node_key)
        .every(edge => results.has(edge.from_node_key) || excluded.has(edge.from_node_key))),
    selected, complete: results.size + excluded.size === nodes.length,
  };
}
