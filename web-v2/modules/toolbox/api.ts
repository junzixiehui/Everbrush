import type { CatalogCapability } from '../../../shared/toolbox';
import { api, postJson } from '../../infrastructure/http';

export const toolboxApi = {
  remove: (id:string) => postJson<{removed:true}>('/api/commands/toolbox/'+encodeURIComponent(id)+'/remove',{}),
  catalog: (signal: AbortSignal) => api<CatalogCapability[]>('/api/studio/toolbox', { signal }),
  review: (id: string, decision: 'collected' | 'accepted') =>
    postJson<CatalogCapability[]>('/api/commands/toolbox/' + encodeURIComponent(id) + '/review', { decision }),
};
