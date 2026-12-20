import type { KnowledgeCatalog, KnowledgeDirectory, KnowledgeDocument, KnowledgeKind, KnowledgeUsage } from '../../../../shared/knowledge-cards';
import { api, postJson } from '../../../infrastructure/http';

type Selection = { directoryId: string; kind: KnowledgeKind };
const query = ({ directoryId, kind }: Selection) => new URLSearchParams({ directory: directoryId, kind });

export const knowledgeCardApi = {
  createDirectory: (name: string) => postJson<KnowledgeDirectory>('/api/commands/knowledge-cards/directory', { name }),
  catalog: (signal: AbortSignal) => api<KnowledgeCatalog>('/api/studio/knowledge-cards', { signal }),
  document: (selection: Selection, signal: AbortSignal) =>
    api<KnowledgeDocument>('/api/studio/knowledge-cards/document?' + query(selection), { signal }),
  usage: (selection: Selection, signal: AbortSignal) =>
    api<KnowledgeUsage>('/api/studio/knowledge-cards/usage?' + query(selection), { signal }),
  close: (id: string) => postJson('/api/commands/knowledge-cards/' + encodeURIComponent(id) + '/close', {}),
};
