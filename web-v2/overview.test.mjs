import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createApplication } from '../server/brush-adaptor/api/http.ts';
import { openDatabase } from '../server/brush-infrastructure/persistence/database.js';
import { testRoot } from '../server/brush-starter/tests/paths.js';
import { frontend } from './server.mjs';

test('总览偏好持久化、恢复与交办去重', async (t) => {
  const root = mkdtempSync(join(testRoot, 'overview-'));
  const database = openDatabase(join(root, 'everbrush.sqlite'));
  const backend = createApplication({ database, root, token: randomUUID() });
  const app = createServer((req, res) => frontend(req, res, backend.address().port));
  t.after(async () => {
    for (const server of [app, backend]) await new Promise((resolve) => server.close(resolve));
    database.close();
    rmSync(root, { recursive: true, force: true });
  });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const host = '127.0.0.1:4397';
  function call(path, body, origin = 'http://' + host) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port: app.address().port,
          path,
          method: body ? 'POST' : 'GET',
          headers: { host, origin, 'content-type': 'application/json' },
        },
        async (res) => {
          let text = '';
          for await (const chunk of res) text += chunk;
          resolve({ status: res.statusCode, data: JSON.parse(text) });
        },
      );
      req.on('error', reject);
      req.end(body && JSON.stringify(body));
    });
  }
  async function ok(path, body) {
    const { status, data } = await call(path, body);
    assert.ok(status >= 200 && status < 300, path + ' ' + JSON.stringify(data.error ?? data.message));
    return data;
  }

  const prefs = '/api/project-overview/preferences';
  const save = '/api/commands/project-overview-preference';
  assert.deepEqual(await ok(prefs), []);
  for (const kind of ['follow', 'hidden', 'dismissed-decisions']) {
    const row = { kind, title: '隔离项目', selected: true };
    assert.equal((await call(save, row, 'https://example.org')).status, 403);
    await ok(save, row);
    assert.deepEqual(await ok(prefs), [row]);
    await ok(save, { ...row, selected: false });
    assert.deepEqual(await ok(prefs), []);
  }
  database
    .prepare(
      'INSERT INTO biz_project(id,name,purpose,owner,rules_json,version,archived_at,created_at) VALUES (?,?,?,?,?,1,NULL,?)',
    )
    .run('ai-work-os', '隔离验证', '验证交办', 'local-user', '{}', Date.now());
  database
    .prepare(
      'INSERT INTO biz_resource(id,kind,canonical_uri,local_path,created_at,project_id,purpose,allowed_actions_json) VALUES (?,?,?,?,?,?,?,?)',
    )
    .run('local', 'directory', '隔离项目', root, Date.now(), 'ai-work-os', '验证', '[]');
  const input = {
    projectId: 'ai-work-os',
    requestId: randomUUID(),
    description: '请评估隔离项目并给下一步建议，不发布或部署：检查台账',
  };
  const url = '/api/commands/delegate';
  const receipt = await ok(url, input);
  assert.equal(receipt.id, input.requestId);
  assert.equal((await ok(url, input)).id, receipt.id);
  assert.equal(database.prepare('SELECT count(*) AS n FROM biz_work_item WHERE id=?').get(input.requestId).n, 1);
});
