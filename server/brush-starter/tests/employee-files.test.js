import { testRoot } from '../tests/paths.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { Hono } from 'hono';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { createUnifiedStorage } from '../../brush-infrastructure/persistence/sqlite/storage.ts';
import { registerEmployeeFiles } from '../../brush-adaptor/api/employee-files.ts';

test('员工文件落盘、去重、独立归属及失效路径', async () => {
  const root = realpathSync(mkdtempSync(testRoot + '/employee-files-test-'));
  const database = openDatabase(':memory:');
  createUnifiedStorage(database);
  const app = new Hono();
  registerEmployeeFiles(app, database, root);
  const input = { employeeId: 'followup', name: '协作规范.md', kind: 'knowledge', content: '# 工作约定\n' };
  const add = body => app.request('/api/commands/import-employee-file', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const docs = '/api/studio/employees/followup/documents';
    const save = body => app.request('/api/commands/employees/followup/documents',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    });
    assert.deepEqual(await (await app.request(docs)).json(),['AGENT.md','KNOWLEDGE.md','MEMORY.md','SKILL.md']);
    const initial = await (await app.request(docs+'?file=AGENT.md')).json();
    assert.equal(initial.content,'');
    assert.equal((await save({file:'AGENT.md',content:'# 指令',version:initial.version})).status,200);
    assert.equal((await save({file:'AGENT.md',content:'旧稿',version:initial.version})).status,409);
    assert.equal((await (await app.request(docs+'?file=AGENT.md')).json()).content,'# 指令');
    for (const folder of ['knowledge','memory','skills']) {
      const file=folder+'/示例.md';
      assert.equal((await save({file,content:''})).status,200);
      assert.equal((await save({file,content:'覆盖'})).status,409);
      assert.ok((await (await app.request(docs)).json()).includes(file));
    }
    assert.equal((await save({file:'memory/../AGENT.md',content:''})).status,409);
    assert.equal((await (await app.request('/api/studio/employees/office/documents?file=AGENT.md')).json()).content,'');
    const response = await add(input);
    assert.equal(response.status, 201);
    const { id } = await response.json();
    assert.equal((await add(input)).status, 200);
    const entry = database.prepare(`SELECT * FROM (SELECT json_extract(j.value,'$.id') AS id,o.id AS employee_id,json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.name') AS name,json_extract(j.value,'$.relative_path') AS relative_path,json_extract(j.value,'$.created_at') AS created_at FROM cfg_digital_employee o,json_each(o.files_json) j WHERE 1) WHERE id=?`).get(id);
    assert.equal(entry.employee_id, 'followup');
    assert.equal(readFileSync(root + '/.everbrush/capabilities/employees/attachments/' + entry.relative_path, 'utf8'), input.content);
    assert.deepEqual(await (await app.request('/api/studio/employees/followup/files')).json(), [
      { id, kind: 'knowledge', name: input.name },
    ]);
    const url = '/api/studio/employees/followup/files/' + id;
    assert.equal((await (await app.request(url)).json()).content, input.content);
    assert.equal((await app.request('/api/studio/employees/office/files/' + id)).status, 404);
    assert.equal((await add({ ...input, name: '../越界.md' })).status, 400);
    assert.equal((await add({ ...input, kind: 'memory' })).status, 201);
    rmSync(root + '/.everbrush/capabilities/employees/attachments/' + entry.relative_path);
    assert.equal((await app.request(url)).status, 409);
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});
