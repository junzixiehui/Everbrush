import type { DatabaseSync } from 'node:sqlite';

export function readDefaultModel(database: DatabaseSync): string {
  const settings = database.prepare("SELECT default_model FROM sys_setting WHERE id = 1").get();
  if (typeof settings?.default_model !== 'string') throw new Error('缺少默认模型配置');
  return settings.default_model;
}
