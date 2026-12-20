type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

type Node = {
  key: string; name: string; type: string; taskId?: string; executorKind?: string;
  agentVersionId?: string; executorRef?: string; subWorkflowId?: string; inputMapping?: Json; config?: Json;
  agentCapability?: string; humanGate?: { kind: 'review' | 'acceptance'; instruction: string };
};

type Edge = { key: string; from: string; to: string; condition?: Json; isDefault?: boolean };

export type Workflow = {
  id: string; key: string; name: string; objective: string; description: string; enabled: boolean;
  inputSchema?: Json; outputSchema?: Json; acceptanceRules?: Json; nodes: Node[]; edges: Edge[];
  triggers?: { key: string; type: string; sourceId?: string; config?: Json }[];
  employeeIds: string[];
};

export type BusinessTask = {
  id: string; key: string; name: string; objective: string;
  inputSchema: Json; outputSchema: Json; acceptanceRules: Json; constraints: Json; purpose?: string;
};
