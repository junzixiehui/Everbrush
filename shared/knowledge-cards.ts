export const knowledgeDocuments = {
  principle: { label: '原则', file: '00-原则.md' },
  method: { label: '方法', file: '10-方法.md' },
  experience: { label: '经验', file: '20-经验.md' },
} as const;
export type KnowledgeKind = keyof typeof knowledgeDocuments;
export type KnowledgeDirectory = { id: string; name: string };
export type KnowledgeDraft = { kind: KnowledgeKind; title: string; body: string; applicability: string; source: string; reference: string };
export type KnowledgeCard = KnowledgeDraft & {
  id: string; directoryId: string | null; status: 'pending' | 'returned' | 'rejected' | 'publishing' | 'accepted';
};
export type KnowledgeDocument = { content: string; path: string; count: number };
export type KnowledgeCatalog = { directories: KnowledgeDirectory[]; cards: KnowledgeCard[] };
export type KnowledgeUsage = { skills: string[]; agents: string[]; skippedSkills: number };
