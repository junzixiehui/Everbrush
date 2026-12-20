import {writeRows} from '../../brush-infrastructure/outadaptor/repository/changes.js';
import {signalRouted} from '../../brush-infrastructure/events/record.js';
import { testRoot } from '../tests/paths.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, existsSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { createApplication } from '../../brush-adaptor/api/http.ts';
import { createUnifiedStorage } from '../../brush-infrastructure/persistence/sqlite/storage.ts';
import { SignalRegistry } from '../../brush-engine/signal/ingress/registry.ts';
import { SignalService } from '../../brush-engine/signal/processing/service.ts';
import { DurableSignalInbox } from '../../brush-engine/signal/ingress/inbox.ts';

// Real SQLite, HTTP and signed input. Local processing intents below are durable contract-test work, not invented business outcomes.
async function withSignals(run, unified=false) {
  const root = mkdtempSync(testRoot + '/signals-test-');
  const filename = join(root, 'v2.sqlite'), legacyFilename = join(root, 'v1.sqlite');
  const database = new DatabaseSync(legacyFilename);
  database.exec("CREATE TABLE preserved(id TEXT); INSERT INTO preserved VALUES ('original')");
  const applicationDB=openDatabase(filename);
  const storage = createUnifiedStorage(applicationDB);
  const inputDirectory = join(root, 'signal-inputs');
  const registry = new SignalRegistry({ inputDirectory });
  const service = new SignalService(storage, registry);
  const server = createApplication({ database, root, token: randomBytes(32).toString('hex'), v2Storage: storage, signalRegistry: registry });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async path => { const result = await fetch(base + path); return [result.status, await result.json()]; };
  const post = async (path, input, headers = {}) => {
    const result = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: typeof input === 'string' ? input : JSON.stringify(input) });
    return [result.status, await result.json()];
  };
  const command = input => post('/api/commands/v2/signal-configuration', { operationKey: randomUUID(), ...input });
  async function source(mode = 'manual', credentialRef = null, beforeEnable) {
    const [, directory] = await get('/api/v2/signal-configuration');
    const integration = directory.catalog.integrations.find(entry => entry.receiveModes.includes(mode));
    const { sourceType, connectorRef, adapterRef, systemKey, namespaceKey, resourceType, resourceIds, eventTypes } = integration;
    const [status, created] = await command({ kind: 'sources', action: 'create', input: { name: '信号模块本机验收', sourceType, connectorRef, adapterRef,
      receiveMode: mode, ingestionMode: 'live', listenScope: { systemKey, namespaceKey, resourceType, resourceIds, eventTypes }, credentialRef, collectionSkillRef: null, projectHints: [] } });
    assert.equal(status, 200, JSON.stringify(created));
    await beforeEnable?.(created.record);
    const [enabledStatus, enabled] = await command({ kind: 'sources', action: 'enable', id: created.record.id, expectedRevision: 1 });
    assert.equal(enabledStatus, 200, JSON.stringify(enabled));
    return enabled.record;
  }
  try { await run({ get, post, command, source, storage, registry, service, database, filename, legacyFilename, inputDirectory }); }
  finally {
    service.stop(); await new Promise(resolve => server.close(resolve)); storage.close(); database.close(); applicationDB?.close();
    if (existsSync(filename)) renameSync(filename, testRoot + '/latest-test.sqlite');
    rmSync(root, { recursive: true, force: true });
  }
}

test('人工信号真实接收、原文保留、请求回读、并发去重和旧库隔离', () => withSignals(async ({ source, post, get, storage, database }) => {
  const configured = await source();
  const input = { sourceId: configured.id, submissionKey: randomUUID(), text: '开始写代码\n信号模块' };
  const [status, receipt] = await post('/api/commands/v2/signals', input);
  assert.equal(status, 200);
  assert.equal(receipt.duplicate, false);
  const [, detail] = await get('/api/v2/signals/' + receipt.signalId);
  assert.equal(detail.signal.content.text, input.text);
  assert.equal(detail.signal.actorRef.key, 'local-user');
  assert.equal(detail.signal.occurredAt, null);
  assert.deepEqual(detail.deliveries, []);
  const repeats = await Promise.all([post('/api/commands/v2/signals', input), post('/api/commands/v2/signals', input)]);
  assert.deepEqual(repeats.map(result => result[1]), [receipt, receipt]);
  assert.equal((await post('/api/commands/v2/signals', { ...input, text: '不同原文' }))[0], 409);
  assert.equal((await get('/api/v2/signals'))[1].signals.length, 1);
  assert.deepEqual((await get('/api/v2/signals/receipts/' + receipt.receiptId))[1], receipt);
  storage.withDatabase(connection => assert.throws(() => connection.prepare("UPDATE run_signal SET content_hash='different'").run(), /authoriz|prohibited/i));
  assert.deepEqual(database.prepare('SELECT id FROM preserved').all().map(row => row.id), ['original']);
  assert.equal(database.prepare("SELECT count(*) AS total FROM sqlite_master WHERE name='signals'").get().total, 0);
}));

test('签名推送验证原始字节、事件版本与数组顺序，错误签名及敏感内容不写事实', () => withSignals(async ({ source, post, get }) => {
  const variable = 'AI_WORK_OS_SIGNAL_TEST_' + randomBytes(5).toString('hex').toUpperCase();
  const secret = randomBytes(32).toString('hex'); process.env[variable] = secret;
  try {
    const configured = await source('push', 'env:' + variable);
    const path = '/api/v2/signals/ingress/' + configured.id;
    const send = value => {
      const raw = JSON.stringify(value);
      return post(path, raw, { 'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex') });
    };
    const event = { eventId: 'current-user-request', event: 'message.received', text: '开始写代码', payload: { steps: ['接收', '投递'] } };
    assert.equal((await post(path, event))[0], 401);
    assert.equal((await get('/api/v2/signals'))[1].signals.length, 0);
    const first = (await send(event))[1];
    const duplicate = (await send({ payload: event.payload, text: event.text, event: event.event, eventId: event.eventId }))[1];
    assert.equal(duplicate.signalId, first.signalId);
    assert.equal((await send({ ...event, payload: { steps: ['投递', '接收'] } }))[1].duplicate, false);
    assert.equal((await send({ ...event, eventId: 'sensitive', payload: { token: secret } }))[0], 422);
    assert.equal((await send({ ...event, payload: { id: Number.MAX_SAFE_INTEGER + 1 } }))[0], 422);
    const versioned = { ...event, eventRevision: '1', text: '开始写代码，先信号模块' };
    const versionSignal = (await send(versioned))[1].signalId;
    const conflictSignal = (await send({ ...versioned, text: '开始写代码，修改处理范围' }))[1].signalId;
    assert.notEqual(versionSignal, conflictSignal);
    assert.equal((await get('/api/v2/signals/' + conflictSignal))[1].diagnostics[0].code, 'EVENT_IDENTITY_CONFLICT');
  } finally { delete process.env[variable]; }
}));

test('来源暂停、入口错配、分页及 JSON 拒绝路径；未接研判不能伪造可用目标', () => withSignals(async ({ source, post, get, command }) => {
  const configured = await source();
  assert.equal((await post('/api/commands/v2/signals', '{'))[0], 400);
  assert.equal((await post('/api/commands/v2/signals', { sourceId: configured.id, text: '开始写代码' }))[0], 422);
  assert.equal((await post('/api/v2/signals/ingress/' + configured.id, {}))[0], 409);
  assert.equal((await get('/api/v2/signals?limit=1000'))[0], 400);
  assert.equal((await post('/api/commands/v2/signals', { sourceId: configured.id, submissionKey: randomUUID(), text: '字'.repeat(40000) }))[0], 413);
  await command({ kind: 'sources', action: 'disable', id: configured.id, expectedRevision: 2 });
  assert.equal((await post('/api/commands/v2/signals', { sourceId: configured.id, submissionKey: randomUUID(), text: '开始写代码' }))[0], 409);
  assert.deepEqual((await get('/api/v2/signal-configuration'))[1].catalog.targets, []);
}));

async function registerInbox({ storage, registry }, targetRef = 'system:signal-contract-inbox@1') {
  const instanceId = storage.readBootstrap().instanceId;
  // Persist an actual pending processing event in the approved schema; it is not a fabricated assessment result.
  const inbox = new DurableSignalInbox(storage, targetRef, { enqueue(database, input) {
    const result = database.prepare(`INSERT INTO log_timeline(stream,legacy_sequence,delivery_id,request_key,type,payload_json,occurred_at) VALUES('delivery',NULL,?,?,'consumer_input_pending',?,?)`)
      .run(input.deliveryId, input.deliveryKey, JSON.stringify({ signalId: input.signal.id }), Date.now());
    return { intentKey: Number(result.lastInsertRowid), status: 'pending' };
  } });
  const authorityRef = 'local:contract-input';
  registry.registerConsumer(inbox.consumer({ label: '持久输入交接契约', authorityRefs: [authorityRef], ready: () => true,
    authorized: (authority, subscriber) => authority === authorityRef && subscriber.kind === 'system' && subscriber.id === instanceId }));
  return { inbox, targetRef, authorityRef, instanceId };
}
async function subscribe(context, configured, handler, mode = 'since') {
  const [status, created] = await context.command({ kind: 'subscriptions', action: 'create', input: { kind: 'standing',
    subscriberRef: { kind: 'system', id: handler.instanceId }, targetRef: handler.targetRef, deliveryPurpose: 'assess', authorityRef: handler.authorityRef,
    match: { sourceIds: [configured.id], threadIds: [], subjectRefs: [], signalTypes: ['user_request'], ingestionModes: ['live'] }, waitConditionRef: null,
    effectiveFrom: null, expiresAt: null, historyPolicy: { mode, sinceReceivedAt: mode === 'since' ? 1 : null } } });
  assert.equal(status, 200, JSON.stringify(created));
  const [enabledStatus, enabled] = await context.command({ kind: 'subscriptions', action: 'enable', id: created.record.id, expectedRevision: 1 });
  assert.equal(enabledStatus, 200, JSON.stringify(enabled)); return enabled.record;
}

test('统一库的投递收件、异常与隔离可回读且幂等',()=>withSignals(async context=>{
  const source=await context.source(),handler=await registerInbox(context);
  await subscribe(context,source,handler,'none');
  const [status,receipt]=await context.post('/api/commands/v2/signals',{sourceId:source.id,submissionKey:randomUUID(),text:'验证统一接入'});
  assert.equal(status,200,JSON.stringify(receipt));
  await context.service.tick();
  const delivery=context.service.detail(receipt.signalId).deliveries[0];
  assert.equal(delivery.status,'accepted');
  assert.equal(handler.inbox.inspect(delivery.deliveryKey).outcome,'accepted');
  context.storage.withDatabase(db=>{
    assert.equal(db.prepare("SELECT count(*) n FROM run_signal_delivery WHERE inbox_hash IS NOT NULL").get().n,1);
    db.prepare(`WITH input_row(stage,id,source_id,signal_id,code,message,occurred_at) AS (VALUES('ingress',?,?,?,?,?,?))
INSERT OR IGNORE INTO log_timeline(stream,type,subject_id,correlation_id,issue_signal_id,payload_json,occurred_at)
 VALUES('signal.'||(SELECT stage FROM input_row),(SELECT code FROM input_row),(SELECT id FROM input_row),(SELECT source_id FROM input_row),(SELECT signal_id FROM input_row),
 json_object('revision',NULL,'item',NULL,'hash',NULL,'message',(SELECT message FROM input_row)),(SELECT occurred_at FROM input_row))`).run('i',source.id,receipt.signalId,'TEST','诊断',1);
    for(let i=0;i<2;i++) db.prepare(`WITH input_row(stage,id,source_id,source_revision,item_key,content_hash,code,message,occurred_at) AS (VALUES('poll',?,?,?,?,?,?,?,?))
INSERT OR IGNORE INTO log_timeline(stream,type,subject_id,correlation_id,issue_signal_id,payload_json,occurred_at)
 VALUES('signal.'||(SELECT stage FROM input_row),(SELECT code FROM input_row),(SELECT id FROM input_row),(SELECT source_id FROM input_row),NULL,
 json_object('revision',(SELECT source_revision FROM input_row),'item',(SELECT item_key FROM input_row),'hash',(SELECT content_hash FROM input_row),'message',(SELECT message FROM input_row)),(SELECT occurred_at FROM input_row))`)
      .run('q'+i,source.id,source.revision,'item','hash','TEST','隔离',1);
    assert.equal(db.prepare("SELECT count(*) n FROM log_timeline WHERE stream IN ('signal.poll','signal.ingress')").get().n,2);
  });
  assert.equal(context.service.quarantine(source.id).length,1);
  assert.equal(context.service.detail(receipt.signalId).diagnostics.length,1);
},true));

test('订阅激活边界、历史补查和真实持久受理；处理意图及回执不会重复', () => withSignals(async context => {
  const configured = await context.source();
  const handler = await registerInbox(context);
  const send = () => context.post('/api/commands/v2/signals', { sourceId: configured.id, submissionKey: randomUUID(), text: '开始写代码' });
  const oldSignal = (await send())[1].signalId;
  const subscription = await subscribe(context, configured, handler, 'none');
  // No scheduler tick between activation and this input: activation must have captured its boundary inside the config transaction.
  const newSignal = (await send())[1].signalId;
  await context.service.tick();
  assert.deepEqual((await context.get('/api/v2/signals/' + oldSignal))[1].deliveries, []);
  const deliveries = (await context.get('/api/v2/signals/' + newSignal))[1].deliveries;
  assert.equal(deliveries.length, 1); assert.equal(deliveries[0].status, 'accepted');
  assert.equal(handler.inbox.inspect(deliveries[0].deliveryKey).outcome, 'accepted');
  await context.service.tick();
  context.storage.withDatabase(database => assert.equal(database.prepare(`SELECT count(*) AS total FROM (SELECT coalesce(legacy_sequence,sequence) AS sequence,delivery_id,request_key,type AS phase,payload_json AS detail_json,occurred_at FROM log_timeline WHERE stream='delivery') WHERE phase='consumer_input_pending'`).get().total, 1));
  await context.command({ kind: 'subscriptions', action: 'pause', id: subscription.id, expectedRevision: 2 });
  const pausedSignal = (await send())[1].signalId;
  await context.service.tick();
  assert.deepEqual((await context.get('/api/v2/signals/' + pausedSignal))[1].deliveries, []);
  await subscribe(context, configured, handler, 'since');
  await context.service.tick();
  assert.equal((await context.get('/api/v2/signals/' + oldSignal))[1].deliveries[0].status, 'accepted');
}));

test('已受理但本地回执丢失时按原键对账，文件重开仍保持唯一输入', () => withSignals(async context => {
  const configured = await context.source(); const handler = await registerInbox(context);
  await subscribe(context, configured, handler);
  const signalId = (await context.post('/api/commands/v2/signals', { sourceId: configured.id, submissionKey: randomUUID(), text: '开始写代码' }))[1].signalId;
  await context.service.tick();
  const delivery = (await context.get('/api/v2/signals/' + signalId))[1].deliveries[0];
  // Fault injection removes only the sender's acceptance acknowledgement; actual receiver input and processing intent stay durable.
  context.storage.withDatabase(database => writeRows(database, database.prepare(`UPDATE run_signal_delivery SET status='unknown',status_reason='回执保存前进程中断',acceptance_json=NULL,accepted_at=NULL,due_at=0,lease_until=NULL,lease_token=NULL WHERE id=? RETURNING *`), [delivery.id], signalRouted));
  const recovery = { operationKey: randomUUID(), action: 'inspect', deliveryId: delivery.id, expectedRevision: delivery.revision };
  const requested = await context.post('/api/commands/v2/signal-deliveries', recovery);
  assert.equal(requested[0], 200);
  assert.deepEqual((await context.post('/api/commands/v2/signal-deliveries', recovery))[1], requested[1]);
  context.storage.close();
  await context.service.tick();
  const recovered = (await context.get('/api/v2/signals/' + signalId))[1].deliveries[0];
  assert.equal(recovered.status, 'accepted'); assert.equal(recovered.id, delivery.id);
  assert.equal((await context.post('/api/commands/v2/signal-deliveries', { operationKey: randomUUID(), action: 'retry', deliveryId: recovered.id, expectedRevision: recovered.revision }))[0], 409);
  context.storage.withDatabase(database => {
    assert.equal(database.prepare(`SELECT count(*) AS total FROM (SELECT coalesce(legacy_sequence,sequence) AS sequence,delivery_id,request_key,type AS phase,payload_json AS detail_json,occurred_at FROM log_timeline WHERE stream='delivery') WHERE phase='consumer_input_pending'`).get().total, 1);
    assert.equal(database.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
  });
}));

test('最近信号逆序分页不重叠；结束待投递输入保留事实及幂等回执', () => withSignals(async context => {
  const configured = await context.source(); const handler = await registerInbox(context);
  await subscribe(context, configured, handler);
  for (let index = 0; index < 3; index++) await context.post('/api/commands/v2/signals', { sourceId: configured.id, submissionKey: randomUUID(), text: '开始写代码' });
  const first = (await context.get('/api/v2/signals?before=0&limit=2'))[1];
  const second = (await context.get('/api/v2/signals?before=' + first.nextCursor + '&limit=2'))[1];
  assert.equal(first.signals.length, 2); assert.equal(second.signals.length, 1);
  assert.ok(first.signals[0].sequence > first.signals[1].sequence);
  assert.ok(first.signals[1].sequence > second.signals[0].sequence);
  assert.equal((await context.get('/api/v2/signals?before=1&after=1'))[0], 400);
  // Keep a real delivery pending by making the actual durable consumer temporarily unavailable.
  context.registry.consumer(handler.targetRef).ready = () => false;
  await context.service.tick();
  const detail = (await context.get('/api/v2/signals/' + first.signals[0].id))[1], delivery = detail.deliveries[0];
  assert.equal(delivery.status, 'pending');
  const command = { operationKey: randomUUID(), deliveryId: delivery.id, expectedRevision: delivery.revision, action: 'cancel', reason: '本次契约检查结束投递，保留接收事实。' };
  const response = await context.post('/api/commands/v2/signal-deliveries', command);
  assert.equal(response[0], 200); assert.equal(response[1].delivery.status, 'cancelled');
  assert.deepEqual((await context.post('/api/commands/v2/signal-deliveries', command))[1], response[1]);
  const after = (await context.get('/api/v2/signals/' + first.signals[0].id))[1];
  assert.equal(after.signal.id, detail.signal.id); assert.equal(after.deliveries[0].status, 'cancelled');
  assert.equal(handler.inbox.inspect(delivery.deliveryKey).outcome, 'absent');
}));

test('仅创建 HTTP 应用不会开启真实根目录的 V2 后台采集', async () => {
  const root = mkdtempSync(testRoot + '/signals-idle-');
  const database = openDatabase(':memory:');
  const server = createApplication({ database, root, token: randomBytes(32).toString('hex') });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const health = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    assert.equal(health.status, 200);
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal(existsSync(join(root, '.runtime/work-os-v2.sqlite')), false);
  } finally { await new Promise(resolve => server.close(resolve)); database.close(); rmSync(root, { recursive: true, force: true }); }
});

test('持久接收事务失败整体回滚，不留下已受理回执或半条处理意图', () => withSignals(async context => {
  const configured = await context.source(); const handler = await registerInbox(context);
  await subscribe(context, configured, handler);
  const signalId = (await context.post('/api/commands/v2/signals', { sourceId: configured.id, submissionKey: randomUUID(), text: '开始写代码' }))[1].signalId;
  await context.service.tick();
  const delivery = (await context.get('/api/v2/signals/' + signalId))[1].deliveries[0];
  const detail = context.service.detail(signalId);
  const input = { deliveryKey: randomUUID(), deliveryId: delivery.id, signal: detail.signal, subscriptionId: delivery.subscriptionId,
    subscriptionRevision: delivery.subscriptionRevision, targetRef: 'system:rollback-contract@1', purpose: 'assess', authorityRef: handler.authorityRef };
  const inbox = new DurableSignalInbox(context.storage, input.targetRef, { enqueue(database) {
    database.prepare(`INSERT INTO log_timeline(stream,legacy_sequence,delivery_id,request_key,type,payload_json,occurred_at) VALUES('delivery',NULL,?,?,'rollback_marker','{}',?)`).run(delivery.id, input.deliveryKey, Date.now());
    throw new Error('Transaction failure injected after a real durable write');
  } });
  assert.throws(() => inbox.accept(input), /Transaction failure/);
  assert.deepEqual(inbox.inspect(input.deliveryKey), { outcome: 'absent', safeToRetry: true });
  context.storage.withDatabase(database => assert.equal(database.prepare(`SELECT count(*) AS total FROM (SELECT coalesce(legacy_sequence,sequence) AS sequence,delivery_id,request_key,type AS phase,payload_json AS detail_json,occurred_at FROM log_timeline WHERE stream='delivery') WHERE phase='rollback_marker'`).get().total, 0));
}));

test('缺失凭据阻断签名来源启用，信号正文中的凭据拒绝入库且不回显', () => withSignals(async ({ get, command, source, post }) => {
  const directory = (await get('/api/v2/signal-configuration'))[1];
  const integration = directory.catalog.integrations.find(entry => entry.sourceType === 'signed_json');
  const { sourceType, connectorRef, adapterRef, systemKey, namespaceKey, resourceType, resourceIds, eventTypes } = integration;
  const draft = (await command({ kind: 'sources', action: 'create', input: { name: '缺密钥接入', sourceType, connectorRef, adapterRef, receiveMode: 'push', ingestionMode: 'live',
    listenScope: { systemKey, namespaceKey, resourceType, resourceIds, eventTypes }, credentialRef: 'env:AI_WORK_OS_SIGNAL_UNCONFIGURED_' + randomBytes(5).toString('hex').toUpperCase(), collectionSkillRef: null, projectHints: [] } }))[1].record;
  assert.equal((await command({ kind: 'sources', action: 'enable', id: draft.id, expectedRevision: 1 }))[0], 409);
  const configured = await source(); const sensitive = 'Bearer ' + randomBytes(32).toString('hex');
  const result = await post('/api/commands/v2/signals', { sourceId: configured.id, submissionKey: randomUUID(), text: sensitive });
  assert.equal(result[0], 422); assert.equal(JSON.stringify(result[1]).includes(sensitive), false);
  assert.equal((await get('/api/v2/signals'))[1].signals.length, 0);
}));

test('插件重名或契约不兼容明确拒绝；既有插件可继续使用', () => {
  const registry = new SignalRegistry();
  const integration = registry.catalog('contract-instance')[0];
  const source = { ...integration, id: randomUUID(), receiveMode: 'manual' };
  const registered = registry.integration(source);
  assert.throws(() => registry.registerIntegration(registered), { code: 'PLUGIN_DUPLICATE' });
  assert.throws(() => registry.registerIntegration({ ...registered, connector: { ...registered.connector, manifest: { ...registered.connector.manifest, hostContractVersion: 2 } } }), { code: 'PLUGIN_INCOMPATIBLE' });
  assert.equal(registry.catalog('contract-instance').length, 2);
});

test('真实本机 JSON 轮询保存坏项隔离后推进游标，重开及追加不重复；改写历史明确阻断', () => withSignals(async context => {
  mkdirSync(context.inputDirectory, { recursive: true });
  const items = [{ eventId: randomUUID(), event: 'local.instruction', text: '开始写代码' }, { event: 'missing.id' },
    { eventId: randomUUID(), event: 'local.instruction', text: '先写信号模块' }];
  let path;
  const configured = await context.source('poll', null, source => {
    path = join(context.inputDirectory, source.id + '.json'); writeFileSync(path, JSON.stringify(items));
  });
  await context.service.tick();
  assert.equal((await context.get('/api/v2/signals'))[1].signals.length, 2);
  assert.equal((await context.get('/api/v2/signals/quarantine/' + configured.id))[1].items.length, 1);
  context.storage.close();
  await context.service.tick();
  assert.equal((await context.get('/api/v2/signals'))[1].signals.length, 2);
  items.push({ eventId: randomUUID(), event: 'local.instruction', text: '保证扩展性与插件性' });
  writeFileSync(path, JSON.stringify(items));
  await context.service.tick();
  assert.equal((await context.get('/api/v2/signals'))[1].signals.length, 3);
  items[0].text = '已修改的历史'; writeFileSync(path, JSON.stringify(items));
  await context.service.tick();
  const diagnostics = (await context.get('/api/v2/signals/diagnostics/' + configured.id))[1].diagnostics;
  assert.equal(diagnostics.some(entry => entry.code === 'FEED_REWRITTEN'), true);
  assert.equal((await context.get('/api/v2/signals'))[1].signals.length, 3);
}));
