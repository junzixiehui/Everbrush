import { workflowDefinition, type ConfiguredWorkflow, type Studio, type Workflow } from '../capability';

export function presentLegacyWorkflow(workflow: Workflow): ConfiguredWorkflow {
  const definition = workflowDefinition(workflow);
  const nodes = definition.steps.map((step, index) => ({
    node_key: `step-${index + 1}`, name: step.label, node_type: step.workflowVersionId ? 'sub_workflow' : 'legacy',
    business_task_id: null, executor_kind: step.executorKind ?? null, agent_version_id: step.agentVersionId ?? null,
    sub_workflow_id: step.workflowVersionId ?? null, input_mapping_json: '{}', config_json: JSON.stringify({ instructions: step.instructions }),
    agent_capability: '', human_gate_kind: null, human_gate_instruction: null,
    legacyInput: step.input, legacyOutput: step.output, legacyAvailability: step.availability,
  }));
  return {
    legacy: true,
    workflow: { id: workflow.id, name: workflow.name, revision: workflow.revision, enabled: 0, objective: workflow.profile.purpose,
      description: workflow.profile.method, input_schema_json: JSON.stringify(workflow.profile.input),
      output_schema_json: JSON.stringify(definition.output || workflow.profile.output), acceptance_rules_json: '[]' },
    nodes, triggers: [],
    edges: nodes.slice(1).map((node, index) => ({
      edge_key: `sequence-${index + 1}`, from_node_key: nodes[index].node_key,
      to_node_key: node.node_key, condition_json: null, is_default: 0,
    })),
  };
}

export function workflowForCanvas(studio: Studio, id: string) {
  const configured = studio.configuredWorkflows.find(entry => entry.workflow.id === id);
  if (configured) return configured;
  const legacy = studio.workflows.find(entry => entry.id === id);
  return legacy && presentLegacyWorkflow(legacy);
}
