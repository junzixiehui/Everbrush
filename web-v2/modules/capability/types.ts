import type { CapabilityGuide } from '../../../shared/capability-guides';

export type StudioTab = 'people' | 'flows' | 'agents';
export type WorkflowStatus = 'new' | 'connecting' | 'accepted';
export type ValidationStatus = 'new' | 'validating' | 'verified';
export type EmployeeStatus = ValidationStatus | 'disabled';
export type Agent = { id: string; agent_key: string; role: string; revision: number; display_name: string | null; instructions: string; skills_json: string; profile: CapabilityGuide;
  validation: { status: ValidationStatus; scenes: string[] } };
export type Employee = { id: string; name: string; responsibility: string; enabled: number; profile: CapabilityGuide;
  skill_ids: string;
  instructions?: string; instructionError?: string; validationStatus: EmployeeStatus };
export type Workflow = { id: string; workflow_key: string; name: string; revision: number; definition_json: string; profile: CapabilityGuide };
export type TaskContract = {
  id: string; purpose: string; objective: string; input_schema_json: string; output_schema_json: string;
  acceptance_rules_json: string; constraints_json: string;
};
export type ConfiguredNode = {
  node_key: string; name: string; node_type: string; business_task_id: string | null; executor_kind: string | null;
  agent_version_id: string | null; sub_workflow_id: string | null; input_mapping_json: string; config_json: string;
  agent_capability: string; human_gate_kind: 'review' | 'acceptance' | null; human_gate_instruction: string | null;
  legacyInput?: string; legacyOutput?: string; legacyAvailability?: string;
};
export type ConfiguredWorkflow = {
  legacy?: boolean;
  workflow: { id: string; name: string; revision: number; enabled: number; objective: string; description: string; input_schema_json: string;
    output_schema_json: string; acceptance_rules_json: string };
  nodes: ConfiguredNode[];
  edges: { edge_key: string; from_node_key: string; to_node_key: string; condition_json: string | null; is_default: number }[];
  triggers: { trigger_key: string; trigger_type: 'manual' | 'event' | 'schedule' }[];
};
export type Project = { id: string; name: string };
export type Studio = {
  people: Employee[]; workflows: Workflow[]; agents: Agent[];
  employeeWorkflows: { employee_id: string; workflow_version_id: string }[];
  workflowStatuses: Partial<Record<string, WorkflowStatus>>;
  configuredWorkflows: ConfiguredWorkflow[];
  employeeWorkflowConfigs: { employee_id: string; workflow_id: string }[];
  businessTasks: TaskContract[];
  employeeProjects: (Project & { employee_id: string })[];
  chatCount: number;
  routeCount: number;
  employeeWork: { employee_id: string; input_id?: string; work_id: string; title: string; work_status: string; run_status: string | null; case_id: string | null }[];
  employeeUsage: Record<string, number>;
  projects: Project[];
  runs: { case_id: string; employee_id: string; workflow_version_id: string; agent_version_id: string | null; title: string; status: string }[];
};
export const tabLabels = { people: '数字员工', flows: '工作流', agents: 'Agent' };
export const agentName = (agent: Agent) => agent.display_name || agent.agent_key;
export const roles: Record<string, string> = { controller: '总控', coordinator: '协调', specialist: '专业执行' };
export function workflowDefinition(workflow: Workflow) {
  const definition = JSON.parse(workflow.definition_json) as {
    steps?: (string | { label: string; agentVersionId?: string | null; workflowVersionId?: string; executorKind?: string; availability?: string; input?: string; output?: string; instructions?: string })[]; output?: string; candidateEmployeeId?: string; execution?: string;
  };
  const legacyLabels: Record<string, string> = { controller: '识别与路由', coordinator: '制定诊断计划', specialist: '执行与验证' };
  return {
    ...definition,
    steps: (definition.steps || []).map(step => typeof step === 'string'
      ? { label: legacyLabels[step] || step, agentVersionId: step + '-v1', executorKind: 'agent' }
      : step),
  };
}
