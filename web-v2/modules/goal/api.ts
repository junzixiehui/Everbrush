import { api, postJson } from '../../infrastructure/http';
import type { GoalIndex, GoalDetail } from './types';
import type { GoalPanorama } from '../../../shared/goal-configuration';

export const goalApi = {
  panorama: (id:string,signal:AbortSignal) => api<GoalPanorama>('/api/goals/'+encodeURIComponent(id)+'/panorama',{signal}),
  workDecision: (command:string,input:object) => postJson('/api/commands/'+command,input),
  material: (id:string,input:object) => postJson('/api/commands/v2/goals/'+encodeURIComponent(id)+'/journal',input),
  list: (signal: AbortSignal) => api<GoalIndex>('/api/goals', { signal }),
  detail: (id: string, signal: AbortSignal) => api<GoalDetail>('/api/goals/' + encodeURIComponent(id), { signal }),
  command: (input: { action: string; id?: string; version?: number }) =>
    postJson<{ id: string }>('/api/commands/goal', input),
};
