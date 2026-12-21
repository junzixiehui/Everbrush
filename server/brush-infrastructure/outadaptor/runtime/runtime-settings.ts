import type { DatabaseSync } from 'node:sqlite';
import { CodexClient } from './codex-client.js';

export function readDefaultModel(database: DatabaseSync): string {
  const settings = database.prepare("SELECT default_model FROM sys_setting WHERE id = 1").get();
  if (typeof settings?.default_model !== 'string') throw new Error('缺少默认模型配置');
  return settings.default_model;
}

export async function listChatModels(): Promise<string[]> {
  const client = new CodexClient(() => {}, () => {});
  try {
    await client.initialize();
    const models = new Set<string>();
    let cursor: string | null = null;
    do {
      const page: { data: { model: string }[]; nextCursor: string | null } =
        await client.request('model/list', { includeHidden: false, cursor });
      for (const entry of page.data) models.add(entry.model);
      cursor = page.nextCursor;
    } while (cursor);
    return [...models];
  } finally {
    client.close();
  }
}

export async function resolveChatModel(database: DatabaseSync, model: unknown): Promise<string> {
  if (model === undefined) return readDefaultModel(database);
  if (typeof model !== 'string' || !(await listChatModels()).includes(model)) {
    throw new Error('所选模型不可用，请重新选择模型。');
  }
  return model;
}
