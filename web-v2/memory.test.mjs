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

test('自进化工作区通过本地代理读取、查重并限制写入来源', async (t) => {
  const root = mkdtempSync(join(testRoot, 'memory-'));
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

  const feed = await ok('/api/evolution/workbench');
  assert.ok(Array.isArray(feed.health.people));
  assert.ok(Array.isArray(await ok('/api/evolution/candidates')));
  const payload = { requestId: randomUUID(), request: '产品进化员工：核对进化工作台隔离验收' };
  const url = '/api/commands/evolution-preview';
  assert.equal((await call(url, payload, 'https://example.org')).status, 403);
  const preview = await ok(url, payload);
  assert.ok(preview.id);
  assert.equal(preview.request, payload.request);
  assert.deepEqual((await ok('/api/evolution/workbench')).issues, feed.issues);
  assert.equal((await call('/api/commands/evolution-unknown', payload)).status, 403);
});
