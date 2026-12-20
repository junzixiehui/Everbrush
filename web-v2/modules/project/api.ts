import type { CaseSummary } from '../../../shared/contracts';
import type { WorkspaceOverview } from '../../../shared/overview';
import type { OverviewPreference } from '../../../shared/project-overview-preferences';
import { api, postJson } from '../../infrastructure/http';

export type ProjectOverview = { markdown: string; latest?: { brief: string; caseId: string; finishedAt: number } };
type Workspace = { runs: CaseSummary[]; pending: WorkspaceOverview['delegations'] };

export const projectApi = {
  workspace: (id: string, signal: AbortSignal) =>
    api<Workspace>('/api/projects/' + encodeURIComponent(id) + '/workspace', { signal }),
  branches: (id: string, signal: AbortSignal) =>
    api<{ current: string | null }>('/api/projects/' + encodeURIComponent(id) + '/files?branches=1', { signal }),
  overview: (signal: AbortSignal) => api<ProjectOverview>('/api/project-overview', { signal }),
  preferences: (legacy: OverviewPreference[], signal: AbortSignal) => legacy.length
    ? postJson<OverviewPreference[]>('/api/commands/project-overview-import-preferences', legacy, signal)
    : api<OverviewPreference[]>('/api/project-overview/preferences', { signal }),
  savePreference: (input: OverviewPreference) =>
    postJson<OverviewPreference>('/api/commands/project-overview-preference', input),
  delegate: (requestId: string, description: string) =>
    postJson<{ caseId: string }>('/api/commands/delegate', { projectId: 'ai-work-os', requestId, description }),
};
