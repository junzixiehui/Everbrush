import { readFileSync, readdirSync, existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { knowledgeVersion } from '../../../brush-engine/common/knowledge/index';
import { storagePaths } from '../../../brush-infrastructure/persistence/paths.js';

export function readMarkdownKnowledge(root: string, library: string, filters: Record<string, string>) {
  if (!/^[a-zA-Z0-9_-]+$/.test(library)) return [];
  const directory = join(storagePaths(root).knowledge, library);
  if (!existsSync(directory) || !lstatSync(directory).isDirectory()) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap(file => {
    if (!file.isFile() || !file.name.endsWith('.md')) return [];
    const id = file.name.slice(0, -3);
    const text = readFileSync(join(storagePaths(root).knowledge, library, id + '.md'), 'utf8');
    const header = /^---\r?\n([\s\S]+?)\r?\n---\r?\n/.exec(text);
    if (!header) throw new Error('知识条目缺少 JSON 元数据。');
    const metadata = JSON.parse(header[1]);
    if (metadata.id !== id) throw new Error('知识条目标识与文件名不一致。');
    if (['type', 'level', 'lifecycle'].some(key => filters[key] && metadata[key] !== filters[key])) return [];
    const content = text.slice(header[0].length).trim();
    const currentSourceVersion = null;
    return [{ ...metadata, content, version: knowledgeVersion(text), currentSourceVersion }];
  });
}
