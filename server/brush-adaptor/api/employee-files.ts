import { employeeFiles } from '../../brush-engine/common/memory/index';
import { storagePaths } from '../../brush-infrastructure/persistence/paths.js';
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { previewFile } from './project-files';
import { registerEmployeeDocuments } from './employee-documents';

export function registerEmployeeFiles(app: Hono, database: DatabaseSync, root: string) {
  registerEmployeeDocuments(app,database,root);
  const directory = resolve(storagePaths(root).employees, 'attachments');
  app.get('/api/studio/employees/:id/files', context => context.json(employeeFiles(database,context.req.param('id'))));

  app.get('/api/studio/employees/:id/files/:file', context => {
    const entry = database.prepare(`SELECT name,relative_path FROM (SELECT json_extract(j.value,'$.id') AS id,o.id AS employee_id,json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.name') AS name,json_extract(j.value,'$.relative_path') AS relative_path,json_extract(j.value,'$.created_at') AS created_at FROM cfg_digital_employee o,json_each(o.files_json) j WHERE 1) WHERE id=? AND employee_id=?`)
      .get(context.req.param('file'), context.req.param('id'));
    if (!entry) return context.json({ message: '找不到该员工的文件。' }, 404);
    try {
      if (realpathSync(directory) !== directory) throw new Error('Invalid employee storage');
      const file = previewFile(directory, String(entry.relative_path));
      return context.json({ ...file, name: entry.name });
    } catch {
      return context.json({ message: '文件已移动或无法读取。' }, 409);
    }
  });

  app.post('/api/commands/import-employee-file', bodyLimit({
    maxSize: 4 * 1024 * 1024,
    onError: context => context.json({ message: '文件超出导入大小限制。' }, 413),
  }), async context => {
    const input = await context.req.json().catch(() => null);
    const { employeeId, name, kind, content } = input ?? {};
    if (typeof employeeId !== 'string' || employeeId.length > 120 ||
      typeof name !== 'string' || name.length > 180 || /[\\/\u0000-\u001f]/.test(name) ||
      !/\.(md|markdown|txt)$/i.test(name) || (kind !== 'knowledge' && kind !== 'memory') ||
      typeof content !== 'string' || content.includes('\0') || Buffer.byteLength(content) > 512 * 1024) {
      return context.json({ message: '请选择 512 KB 以内的 Markdown 或 UTF-8 文本文件。' }, 400);
    }
    if (!database.prepare('SELECT 1 FROM cfg_digital_employee WHERE id=? AND retired_at IS NULL').get(employeeId)) {
      return context.json({ message: '数字员工不存在。' }, 404);
    }
    const id = createHash('sha256').update(JSON.stringify([employeeId, kind, name, content])).digest('hex');
    const path = id + (name.toLowerCase().endsWith('.txt') ? '.txt' : '.md');
    if (database.prepare(`SELECT 1 FROM (SELECT json_extract(j.value,'$.id') AS id,o.id AS employee_id,json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.name') AS name,json_extract(j.value,'$.relative_path') AS relative_path,json_extract(j.value,'$.created_at') AS created_at FROM cfg_digital_employee o,json_each(o.files_json) j WHERE 1) WHERE id=?`).get(id)) return context.json({ id });
    let written = false;
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (realpathSync(directory) !== directory) throw new Error('Invalid employee storage');
      writeFileSync(resolve(directory, path), content, { flag: 'wx', mode: 0o600 });
      written = true;
      database.prepare(`WITH input_row(id,employee_id,kind,name,relative_path,created_at) AS (VALUES (?,?,?,?,?,?))
UPDATE cfg_digital_employee SET files_json=json_insert(files_json,'$[#]',json_object('id',(SELECT id FROM input_row),'kind',(SELECT kind FROM input_row),'name',(SELECT name FROM input_row),'relative_path',(SELECT relative_path FROM input_row),'created_at',(SELECT created_at FROM input_row))) WHERE id=(SELECT employee_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT json_extract(j.value,'$.id') AS id,o.id AS employee_id,json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.name') AS name,json_extract(j.value,'$.relative_path') AS relative_path,json_extract(j.value,'$.created_at') AS created_at FROM cfg_digital_employee o,json_each(o.files_json) j WHERE 1) WHERE id IS (SELECT id FROM input_row))`).run(id, employeeId, kind, name, path, Date.now());
      return context.json({ id }, 201);
    } catch {
      if (written) rmSync(resolve(directory, path), { force: true });
      return context.json({ message: '文件未能登记，请重试。' }, 409);
    }
  });
}
