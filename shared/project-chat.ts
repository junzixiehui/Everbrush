export type ProjectChatActivity = { id: string; label: string; detail?: string; status: 'running' | 'completed' | 'failed' };
export type ProjectChatTurn = {
  id: string;
  prompt: string;
  references: string[];
  model: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'interrupted';
  answer: string;
  activity: ProjectChatActivity[];
  error: string | null;
  resumed: boolean;
};
export type ProjectChatSnapshot = { model: string; sessionId: string | null; turns: ProjectChatTurn[] };
export type ChatSelection = {
  employee?: string;
  skill?: string;
  workflow?: string;
  branch?: string;
  mode?: 'discuss' | 'plan' | 'check';
  topic?: string;
};
export type ChatOption = { id: string; name: string };
export type ChatCatalog = {
  employees: ChatOption[];
  skills: ChatOption[];
  workflows: (ChatOption & { runnable: boolean })[];
  current: string | null;
  branches: string[];
};
