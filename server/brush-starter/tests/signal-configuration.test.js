import { testRoot } from '../tests/paths.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, renameSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { createApplication } from '../../brush-adaptor/api/http.ts';

async function withConfiguration(run) {
  const root = mkdtempSync(testRoot + '/configuration-test-');
  mkdirSync(join(root, '.runtime'));
  const database = openDatabase(join(root, '.runtime/work-os.sqlite'));
  database.exec('CREATE TEMP TABLE preserved(id TEXT); INSERT INTO preserved VALUES (\'original\')');
  const server = createApplication({ database, root, token: 'isolated-signal-configuration-test-token' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async path => { const response = await fetch(base + '/api/v2/signal-configuration' + path); return [response.status, await response.json()]; };
  const post = async command => {
    const response = await fetch(base + '/api/commands/v2/signal-configuration', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(command) });
    return [response.status, await response.json()];
  };
  try { await run({ get, post, database, base }); }
  finally {
    await new Promise(resolve => server.close(resolve)); database.close();
    const filename = join(root, '.runtime/work-os.sqlite');
    if (existsSync(filename)) renameSync(filename, testRoot + '/latest-test.sqlite');
    rmSync(root, { recursive: true, force: true });
  }
}

test('健康检查只声明仍在服务的 Webhook 和登记回放路由', async () => withConfiguration(async ({ base }) => {
  const response = await fetch(base + '/api/health');
  assert.equal(response.status, 200);
  const health = await response.json();
  assert.equal(health.routingEnabled, true);
  assert.equal(health.routingMode, 'webhook-and-registered-replay');
}));

function sourceInput(integration) {
  const { sourceType, connectorRef, adapterRef, systemKey, namespaceKey, resourceType, resourceIds, eventTypes } = integration;
  return { name: '本机人工录入', sourceType, connectorRef, adapterRef, receiveMode: 'manual', ingestionMode: 'live',
    listenScope: { systemKey, namespaceKey, resourceType, resourceIds, eventTypes }, credentialRef: null, collectionSkillRef: null, projectHints: [] };
}

test('真实来源配置保存、去重、修订、冲突、人工接入启用和归档；旧库不变', async () => withConfiguration(async ({ get, post, database }) => {
  const [status, configuration] = await get('');
  assert.equal(status, 200);
  const input = sourceInput(configuration.catalog.integrations[0]);
  const command = { operationKey: crypto.randomUUID(), kind: 'sources', action: 'create', input };
  const [createdStatus, created] = await post(command);
  assert.equal(createdStatus, 200);
  assert.equal(created.record.revision, 1);
  assert.equal(created.record.status, 'draft');
  assert.deepEqual((await post(command))[1], created);
  assert.deepEqual((await post({ ...command, input: { ...input, name: ` ${input.name} ` } }))[1], created);
  assert.equal((await post({ ...command, input: { ...input, name: '不同请求' } }))[0], 409);
  const id = created.record.id;
  assert.equal(created.record.ownerRef.id, 'local-user');
  assert.equal((await post({ ...command, operationKey: crypto.randomUUID(), action: 'update', id, expectedRevision: 1, input: { ...input, ingestionMode: 'replay' } }))[0], 400);
  assert.deepEqual((await get('/operations/' + command.operationKey))[1], created);
  const update = { operationKey: crypto.randomUUID(), kind: 'sources', action: 'update', id, expectedRevision: 1, input: { ...input, name: '已修改' } };
  assert.equal((await post(update))[1].record.revision, 2);
  const concurrent = await Promise.all([3, 4].map(index => post({ ...update, operationKey: crypto.randomUUID(), expectedRevision: 2, input: { ...input, name: `并发修改${index}` } })));
  assert.deepEqual(concurrent.map(([status]) => status).sort(), [200, 409]);
  assert.equal((await post({ ...update, operationKey: crypto.randomUUID() }))[0], 409);
  assert.equal((await get(`/sources/${id}/revisions`))[1].revisions.length, 3);
  const act = (action, expectedRevision = 3) => post({ operationKey: crypto.randomUUID(), kind: 'sources', action, id, expectedRevision });
  assert.equal((await act('enable'))[0], 200);
  assert.equal((await act('validate', 4))[1].validation.valid, true);
  assert.equal((await get(''))[1].sources[0].revision, 4);
  assert.equal((await act('archive', 4))[0], 409);
  assert.equal((await act('disable', 4))[1].record.status, 'disabled');
  assert.equal((await act('archive', 5))[1].record.status, 'archived');
  assert.equal((await post({ ...update, expectedRevision: 6, operationKey: crypto.randomUUID() }))[0], 409);
  assert.deepEqual(database.prepare('SELECT id FROM preserved').all().map(row => row.id), ['original']);
  assert.equal(database.prepare("SELECT count(*) AS total FROM sqlite_master WHERE name='run_signal' AND type='table'").get().total, 1);
}));

test('无效引用、秘密文本、空范围与伪造订阅入口不能保存', async () => withConfiguration(async ({ get, post }) => {
  const [, configuration] = await get('');
  const input = sourceInput(configuration.catalog.integrations[0]);
  const create = input => post({ operationKey: crypto.randomUUID(), kind: 'sources', action: 'create', input });
  assert.equal((await create({ ...input, listenScope: { ...input.listenScope, eventTypes: [] } }))[0], 400);
  assert.equal((await create({ ...input, connectorRef: 'missing' }))[0], 400);
  assert.equal((await create({ ...input, credentialRef: 'Bearer private-secret' }))[0], 400);
  const result = await post({ operationKey: crypto.randomUUID(), kind: 'subscriptions', action: 'create', input: {
    kind: 'standing', subscriberRef: { kind: 'system', id: configuration.catalog.instanceId }, targetRef: 'fake-target', authorityRef: 'fake-authority',
    deliveryPurpose: 'assess', match: { sourceIds: ['missing'], threadIds: [], subjectRefs: [], signalTypes: ['user_request'], ingestionModes: ['live'] },
    waitConditionRef: null, effectiveFrom: null, expiresAt: null, historyPolicy: { mode: 'none', sinceReceivedAt: null }
  } });
  assert.equal(result[0], 400);
  assert.equal((await get(''))[1].subscriptions.length, 0);
}));
