import { open } from 'node:fs/promises';
import { parse } from 'yaml';
import type { CatalogCapability } from '../../../../shared/toolbox';

const names: Record<string, string> = {
  mattpocock: 'Matt Pocock', tw93: 'tw93', 'heygen-com': 'HeyGen', pbakaus: 'Paul Bakaus',
};
const knownSourceLabels = new Set(['本地自建', '项目技能', '本地扩展']);

async function declaredAuthor(path: string) {
  try {
    const file = await open(path, 'r');
    try {
      const buffer = Buffer.alloc(16 * 1024);
      const { bytesRead } = await file.read(buffer);
      const header = buffer.toString('utf8', 0, bytesRead).match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u);
      if (!header) return undefined;
      const metadata = parse(header[1], { schema: 'core', maxAliasCount: 0 });
      const author = metadata?.author ?? metadata?.metadata?.author ?? metadata?.publisher ?? metadata?.metadata?.publisher;
      if (typeof author === 'string') return author.trim().replace(/\s+/gu, ' ').slice(0, 100) || undefined;
    } finally { await file.close(); }
  } catch {
    return undefined;
  }
}

export async function skillAuthorSource(path: string, entry?: CatalogCapability) {
  const author = await declaredAuthor(path);
  const owner = entry?.source?.match(/^https:\/\/github\.com\/([\w-]+)\//iu)?.[1];
  const source = author ?? owner;
  if (source) return Object.hasOwn(names, source.toLowerCase()) ? names[source.toLowerCase()] : source;
  return entry && knownSourceLabels.has(entry.sourceLabel) ? entry.sourceLabel : '待确认';
}
