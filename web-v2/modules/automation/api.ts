import { api } from '../../infrastructure/http';
import type { Inventory } from './ScheduledTaskActions';

export type TaskRun = { id: string; scheduledAt: number; recordedAt: number; status: string; caseId: string | null;
  result?: string | null; error?: string | null; workTitle?: string | null;
  steps?: { id: string; stepKey: string; status: string; executor: string | null; reason: string | null; result: string | null }[] };

export const readScheduledTasks = (signal: AbortSignal) => api<Inventory>('/api/scheduled-tasks', { signal });
export const readScheduledTaskRuns = (id: string, signal: AbortSignal) =>
  api<{ runs: TaskRun[] }>('/api/scheduled-tasks/' + encodeURIComponent(id) + '/runs', { signal });
export const pauseScheduledTask = (id: string) => api('/api/commands/scheduled-task-pause', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
});
export const deleteScheduledTask = (id: string) => api('/api/commands/scheduled-task-delete', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
});
