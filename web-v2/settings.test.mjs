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
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

test('设置页的脚本和样式不依赖第一版 web 目录', async () => {
  const { metafile } = await build({
    absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
    entryPoints: ['web-v2/settings.tsx'], bundle: true, write: false,
    outdir: 'dist', metafile: true, jsx: 'automatic', external: ['/assets/*'],
  });
  assert.deepEqual(Object.keys(metafile.inputs).filter(path => path.startsWith('web/')), []);
});

test('设置经过 4497 代理写入隔离库、回读和拒绝越界操作', async (t) => {
  const root = mkdtempSync(join(testRoot, 'settings-'));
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
  const host = '127.0.0.1:4497';
  function call(path, body, origin = 'http://' + host, plain = false) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port: app.address().port,
          path,
          method: body ? 'POST' : 'GET',
          headers: { host, origin, 'content-type': plain ? 'text/plain; charset=UTF-8' : 'application/json' },
        },
        async (res) => {
          let text = '';
          for await (const chunk of res) text += chunk;
          resolve({ status: res.statusCode, data: JSON.parse(text) });
        },
      );
      req.on('error', reject);
      req.end(plain ? body : body && JSON.stringify(body));
    });
  }
  async function ok(path, body) {
    const { status, data } = await call(path, body);
    assert.ok(status >= 200 && status < 300, path + ' ' + JSON.stringify(data.error ?? data.message));
    return data;
  }

  assert.equal((await ok('/api/health')).status, 'ok');
  const model = 'settings-test';
  await ok('/api/commands/default-model', { model });
  assert.equal((await ok('/api/settings/default-model')).model, model);
  assert.equal((await call('/api/commands/default-model', { model }, 'https://example.org')).status, 403);
  const knowledge = '/api/commands/personal-knowledge-settings';
  assert.equal((await call(knowledge, { provider: 'unsupported', location: '1' })).status, 400);
  assert.equal((await call(knowledge, { provider: 'local', location: 'relative' })).status, 400);
  const result = await ok(knowledge, { provider: 'local', location: root });
  assert.equal(result.provider, 'local');
  assert.deepEqual(await ok('/api/settings/personal-knowledge'), result);
  const configuration = '/api/v2/signal-configuration';
  const { sourceType, connectorRef, adapterRef, systemKey, namespaceKey, resourceType, resourceIds, eventTypes } = (
    await ok(configuration)
  ).catalog.integrations[0];
  const operationKey = randomUUID();
  const command = {
    operationKey,
    kind: 'sources',
    action: 'create',
    input: {
      name: '本机人工录入',
      sourceType,
      connectorRef,
      adapterRef,
      receiveMode: 'manual',
      ingestionMode: 'live',
      listenScope: { systemKey, namespaceKey, resourceType, resourceIds, eventTypes },
      credentialRef: null,
      collectionSkillRef: null,
      projectHints: [],
    },
  };
  const created = await ok('/api/commands/v2/signal-configuration', command);
  assert.equal(created.record.status, 'draft');
  assert.deepEqual(await ok(configuration + '/operations/' + operationKey), created);
  assert.equal((await ok(configuration + '/sources/' + created.record.id + '/revisions')).revisions.length, 1);
  assert.equal((await call('/api/commands/webhook-test', { content: 'x' })).status, 403);
  assert.equal((await call('/api/commands/webhook-test', ' ', undefined, true)).status, 403);
  const sourceId = created.record.id;
  await ok('/api/commands/v2/signal-configuration', {
    operationKey: randomUUID(), kind: 'sources', action: 'enable', id: sourceId, expectedRevision: 1,
  });
  const input = { sourceId, submissionKey: randomUUID(), text: '设置联调内容' };
  const receipt = await ok('/api/commands/v2/signals', input);
  assert.equal((await ok('/api/commands/v2/signals', input)).signalId, receipt.signalId);
  assert.equal((await ok('/api/v2/signals/' + receipt.signalId)).signal.content.text, input.text);
});
