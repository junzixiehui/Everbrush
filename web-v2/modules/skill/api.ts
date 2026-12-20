import type { SkillMapCatalog, SkillMapEntry } from '../../../shared/skill-map';
import { api,postJson } from '../../infrastructure/http';

export const skillApi = {
  catalog: (signal: AbortSignal) => api<SkillMapCatalog>('/api/studio/skill-map', { signal }),
  sync: () => postJson<SkillMapCatalog>('/api/commands/skill-map/sync', {}),
  collect: (id: string) => postJson<Pick<SkillMapEntry, 'toolboxId' | 'review'>>(
    '/api/commands/skill-map/' + id + '/collect', {}),
};
