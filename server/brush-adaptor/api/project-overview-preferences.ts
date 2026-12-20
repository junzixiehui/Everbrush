import type { DatabaseSync } from 'node:sqlite';
import type { Hono } from 'hono';
import { preferenceKinds, type OverviewPreference, type PreferenceKind } from '../../../shared/project-overview-preferences';

function readPreferences(database: DatabaseSync) {
  const rows = database.prepare(`SELECT kind,title FROM (SELECT json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.title') AS title,json_extract(j.value,'$.selected') AS selected FROM sys_setting o,json_each(o.project_preferences_json) j WHERE o.id=1) WHERE selected=1 ORDER BY title`).all();
  return rows.map(row => ({ kind: row.kind as PreferenceKind, title: String(row.title), selected: true }));
}

function isPreference(value: unknown): value is OverviewPreference {
  if (!value || typeof value !== 'object') return false;
  const { kind, title, selected } = value as Partial<OverviewPreference>;
  return preferenceKinds.some(candidate => candidate === kind) &&
    typeof title === 'string' && title.length <= 160 && Boolean(title.trim()) && typeof selected === 'boolean';
}

export function registerProjectOverviewPreferences(app: Hono, database: DatabaseSync) {
  app.get('/api/project-overview/preferences', context => context.json(readPreferences(database)));
  app.post('/api/commands/project-overview-preference', async context => {
    const input: unknown = await context.req.json().catch(() => null);
    if (!isPreference(input)) return context.json({ message: '总览状态无效。' }, 400);
    if (database.prepare(`SELECT 1 FROM (SELECT json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.title') AS title,json_extract(j.value,'$.selected') AS selected FROM sys_setting o,json_each(o.project_preferences_json) j WHERE o.id=1) WHERE kind=? AND title=?`).get(input.kind,input.title)) {
      database.prepare(`UPDATE sys_setting SET project_preferences_json=json_set(project_preferences_json,'$['||
        (SELECT key FROM json_each(project_preferences_json) WHERE json_extract(value,'$.kind')=? AND json_extract(value,'$.title')=? LIMIT 1)
        ||'].selected',?) WHERE id=1`).run(input.kind,input.title,Number(input.selected));
    } else database.prepare(`WITH input_row(kind,title,selected) AS (VALUES (?,?,?))
UPDATE sys_setting SET project_preferences_json=json_insert(project_preferences_json,'$[#]',json_object('kind',(SELECT kind FROM input_row),'title',(SELECT title FROM input_row),'selected',(SELECT selected FROM input_row))) WHERE id=1 AND NOT EXISTS(SELECT 1 FROM (SELECT json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.title') AS title,json_extract(j.value,'$.selected') AS selected FROM sys_setting o,json_each(o.project_preferences_json) j WHERE o.id=1) WHERE kind IS (SELECT kind FROM input_row) AND title IS (SELECT title FROM input_row))`).run(input.kind,input.title,Number(input.selected));
    return context.json(input);
  });
  app.post('/api/commands/project-overview-import-preferences', async context => {
    const input: unknown = await context.req.json().catch(() => null);
    if (!Array.isArray(input) || input.length > 300 || !input.every(isPreference)) {
      return context.json({ message: '浏览器总览状态无效。' }, 400);
    }
    const insert = database.prepare(`WITH input_row(kind,title,selected) AS (VALUES (?,?,?))
UPDATE sys_setting SET project_preferences_json=json_insert(project_preferences_json,'$[#]',json_object('kind',(SELECT kind FROM input_row),'title',(SELECT title FROM input_row),'selected',(SELECT selected FROM input_row))) WHERE id=1 AND NOT EXISTS(SELECT 1 FROM (SELECT json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.title') AS title,json_extract(j.value,'$.selected') AS selected FROM sys_setting o,json_each(o.project_preferences_json) j WHERE o.id=1) WHERE kind IS (SELECT kind FROM input_row) AND title IS (SELECT title FROM input_row))`);
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const item of input) insert.run(item.kind, item.title, Number(item.selected));
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
    return context.json(readPreferences(database));
  });
}
