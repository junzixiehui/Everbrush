import { mkdirSync, copyFileSync, readFileSync, realpathSync } from 'node:fs';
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

test('第二版知识库通过代理完成收集、审核和知识文档回读', async (t) => {
  const root = realpathSync(mkdtempSync(join(testRoot, 'knowledge-frontend-')));
  const cwd = process.cwd(),
    home = process.env.HOME;
  const directory = join(root, '.agents', 'skills', 'goal-observer');
  mkdirSync(directory, { recursive: true });
  const file = join(directory, 'SKILL.md');
  copyFileSync(join(cwd, '.agents/skills/goal-observer/SKILL.md'), file);
  process.env.HOME = root;
  process.chdir(root);
  t.after(() => {
    process.chdir(cwd);
    process.env.HOME = home;
  });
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

  const read = '/api/studio/knowledge-cards',
    write = '/api/commands/knowledge-cards';
  assert.equal((await call(write + '/directory', { name: '写作' }, 'http://127.0.0.1:4318')).status, 403);
  const dir = await ok(write + '/directory', { name: '迁移验证' });
  assert.equal((await call(write + '/directory', { name: '迁移验证' })).status, 409);
  const document = read + '/document?directory=' + dir.id + '&kind=method';
  const payload = {
    kind: 'method',
    title: '回读交付',
    body: '用相同版本核对结果',
    source: '隔离验证',
    reference: '验收步骤',
    applicability: '知识库',
    requestId: randomUUID(),
  };
  const { id } = await ok(write, payload);
  assert.equal((await ok(write, payload)).id, id);
  assert.ok((await ok(read)).cards.some((c) => c.id === id));
  assert.equal((await ok(document)).count, 0);
  const review = write + '/' + id + '/review';
  await ok(review, { ...payload, decision: 'returned' });
  assert.equal((await ok(read)).cards.find((c) => c.id === id).status, 'returned');
  await ok(review, { ...payload, decision: 'accepted', directoryId: dir.id });
  assert.equal(
    (await ok(read)).cards.some((c) => c.id === id),
    false,
  );
  const doc = await ok(document);
  assert.equal(doc.count, 1);
  assert.ok(doc.path.startsWith(root + '/'));
  assert.equal(readFileSync(doc.path, 'utf8'), doc.content);
  assert.ok(doc.content.includes(payload.body));
  const direct = { ...payload, title: '直接写入', directoryId: dir.id, requestId: randomUUID() };
  await ok(write, direct);
  await ok(write, direct);
  assert.equal((await ok(document)).count, 2);
  const extra = await ok(write, { ...payload, requestId: randomUUID() });
  await ok(write + '/' + extra.id + '/review', { ...payload, decision: 'rejected' });
  await ok(write + '/' + extra.id + '/close', {});
  assert.equal(
    (await ok(read)).cards.some((c) => c.id === extra.id),
    false,
  );
  assert.ok(Array.isArray((await ok(read + '/usage?directory=' + dir.id + '&kind=method')).skills));
  assert.ok((await ok(read + '/sources')).some((s) => s.path === file));
  assert.equal((await call(write + '/collect-skill', { path: file + '.missing' })).status, 404);
  assert.ok(Array.isArray((await ok('/api/v2/learning?status=approved&kind=knowledge')).items));
});
