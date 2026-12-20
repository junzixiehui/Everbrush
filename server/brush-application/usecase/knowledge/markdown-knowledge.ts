import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { knowledgeVersion } from '../../../brush-engine/common/knowledge/index';
import { storagePaths } from '../../../brush-infrastructure/persistence/paths.js';

const filesByLibrary = {
  personal: ['ai-first', 'agent-design'],
  'ai-work-os': ['w15-replay'],
} as const;

export function readMarkdownKnowledge(root: string, library: keyof typeof filesByLibrary, filters: Record<string, string>) {
  return filesByLibrary[library].flatMap(id => {
    const text = readFileSync(join(storagePaths(root).knowledge, library, id + '.md'), 'utf8');
    const header = /^---\r?\n([\s\S]+?)\r?\n---\r?\n/.exec(text);
    if (!header) throw new Error('知识条目缺少 JSON 元数据。');
    const metadata = JSON.parse(header[1]);
    if (metadata.id !== id) throw new Error('知识条目标识与文件名不一致。');
    if (['type', 'level', 'lifecycle'].some(key => filters[key] && metadata[key] !== filters[key])) return [];
    const content = text.slice(header[0].length).trim();
    let currentSourceVersion: string | null = null;
    try {
      currentSourceVersion = knowledgeVersion(readFileSync(resolve(root, metadata.source), 'utf8'));
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || !['ENOENT', 'EACCES', 'EPERM'].includes(String(error.code))) throw error;
    }
    return [{ ...metadata, content, version: knowledgeVersion(text), currentSourceVersion }];
  });
}
