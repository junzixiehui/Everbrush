import { testRoot } from '../tests/paths.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { createApplication } from '../../brush-adaptor/api/http.ts';
import { receiveSignal } from '../../brush-engine/signal/ingress/legacy.js';
import { hashText } from '../../brush-infrastructure/observability/events.js';
import { codexWeek } from '../../brush-infrastructure/outadaptor/runtime/codex-dispatch.js';
import { validateRoutingDecision } from '../../brush-engine/triage/routing/webhook-routing.js';

test('Codex 周会话以北京时间周一 00:00 换周', () => {
  assert.equal(codexWeek(new Date('2026-11-22T15:59:59Z')), '2026-11-16');
  assert.equal(codexWeek(new Date('2026-11-22T16:00:00Z')), '2026-11-23');
});

test('真实 SQLite 文件迁移、重开和约束', () => {
  const directory = mkdtempSync(testRoot + '/verify-');
  let database = openDatabase(`${directory}/test.sqlite`);
  assert.equal(database.prepare('SELECT max(version) AS version FROM sys_schema_migration').get().version,12);
  assert.equal(database.prepare(`SELECT employee_id FROM (SELECT o.id AS employee_id,j.value AS workflow_id FROM cfg_digital_employee o,json_each(o.workflow_ids) j WHERE 1) WHERE workflow_id='discover-work'`).get().employee_id, 'office');
  assert.deepEqual(database.prepare(`SELECT workflow_version_id,employee_id FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1)
    WHERE workflow_version_id IN ('delivery-document-v1','meeting-review-v1','meeting-v2') ORDER BY workflow_version_id`).all()
    .map(row => [row.workflow_version_id, row.employee_id]),
  [['delivery-document-v1', 'followup'], ['meeting-review-v1', 'office'], ['meeting-v2', 'office']]);
  assert.ok(database.prepare("SELECT name FROM pragma_table_info('cfg_skill') WHERE name='toolbox_id'").get());
  const evolutionAgent = database.prepare(`SELECT agent.instructions FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') version
    JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') agent ON agent.id=json_extract(version.definition_json,'$.steps[2].agentVersionId')
    WHERE version.id='self-evolution-v1' AND agent.id='self-evolution-v2'`).get();
  assert.match(evolutionAgent.instructions, /^# Everbrush 自进化协调 Agent 职责/);
  const controller = database.prepare(`SELECT agent.instructions FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) binding
    JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') version ON version.id=binding.workflow_version_id
    JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') agent ON agent.id=json_extract(version.definition_json,'$.steps[0].agentVersionId')
    WHERE binding.employee_id='work-manager' AND version.id='work-routing-v4'`).get();
  assert.match(controller.instructions, /^# 总管数字员工职责/);
  assert.match(controller.instructions, /need_handle/);
  const executor = database.prepare(`SELECT agent.id,agent.instructions FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') version
    JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') agent ON agent.id=json_extract(version.definition_json,'$.steps[0].agentVersionId')
    WHERE version.id='project-delegation-v1'`).get();
  assert.equal(executor.id, 'project-executor-v4');
  assert.match(executor.instructions, /requiresHumanAcceptance/);
  assert.doesNotMatch(executor.instructions, /沿用项目 Codex 的本地权限/);
  assert.match(executor.instructions, /^# 项目执行 Agent 职责/);
  const staff = database.prepare('SELECT * FROM cfg_digital_employee').all();
  assert.equal(staff.length,7);
  for (const employee of staff) {
    assert.equal(employee.retired_at,null);
    for (const id of JSON.parse(employee.workflow_version_ids))
      assert.ok(database.prepare('SELECT 1 FROM sys_object_version WHERE workflow_id=?').get(id),id);
  }
  for (const row of database.prepare('SELECT snapshot_json,content_hash FROM sys_object_version').all())
    assert.equal(hashText(row.snapshot_json),row.content_hash);
  assert.equal(database.prepare(`SELECT count(*) AS n FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') ON workflow_version_id=id WHERE employee_id='work-manager' AND workflow_key='work-routing'`).get().n,1);
  assert.equal(database.prepare(`SELECT count(*) AS count FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) WHERE employee_id='followup' AND workflow_version_id IN ('delivery-v2','delivery-schedule-v1','delivery-engineering-v1','test-handoff-v2')`).get().count, 4);
  const gates = database.prepare(`SELECT workflow_id,human_gate_kind,executor_kind FROM (SELECT o.id AS workflow_id,json_extract(j.value,'$.node_key') AS node_key,json_extract(j.value,'$.name') AS name,json_extract(j.value,'$.node_type') AS node_type,json_extract(j.value,'$.business_task_id') AS business_task_id,json_extract(j.value,'$.executor_kind') AS executor_kind,json_extract(j.value,'$.agent_version_id') AS agent_version_id,json_extract(j.value,'$.executor_ref') AS executor_ref,json_extract(j.value,'$.sub_workflow_id') AS sub_workflow_id,json_extract(j.value,'$.input_mapping_json') AS input_mapping_json,json_extract(j.value,'$.config_json') AS config_json,json_extract(j.value,'$.agent_capability') AS agent_capability,json_extract(j.value,'$.human_gate_kind') AS human_gate_kind,json_extract(j.value,'$.human_gate_instruction') AS human_gate_instruction FROM cfg_workflow o,json_each(o.nodes_json) j WHERE 1)
    WHERE workflow_id IN ('delivery','test-handoff') AND human_gate_kind IS NOT NULL ORDER BY workflow_id,human_gate_kind`)
    .all().map(node => [node.workflow_id, node.human_gate_kind, node.executor_kind]);
  assert.deepEqual(gates, [['delivery', 'acceptance', 'agent'], ['delivery', 'review', 'agent'],
    ['test-handoff', 'acceptance', 'agent'], ['test-handoff', 'review', 'agent']]);
  assert.equal(database.prepare(`SELECT count(*) AS n FROM cfg_workflow w,json_each(nodes_json) n
    WHERE json_extract(n.value,'$.human_gate_kind')='review' AND coalesce(trim(json_extract(n.value,'$.human_gate_instruction')),'')=''`).get().n,0);
  assert.equal(database.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
  assert.throws(()=>database.exec("INSERT INTO run_checkpoint(consumer,consumer_id,position) VALUES ('event','absent',-1)"),/FOREIGN KEY/);
  database.prepare("INSERT INTO cfg_signal_source(id,name,skill_path,external_scope,credential_ref,enabled) VALUES (?,?,?,?,?,?)").run('local-conversation', '本次指令回放验证', 'none:local-verification', 'current-conversation', null, 1);
  const payload = { sourceId: 'local-conversation', messageId: 'mvp-implementation-request', sender: 'local-user',
    content: '可以拿 处理一个 单测不通过的消息为例，消息订阅任务触发后，会调用你的接口收集信号。走后续流程' };
  const receipt = receiveSignal(database, payload);
  assert.equal(receipt.duplicate, false);
  assert.deepEqual(receiveSignal(database, payload), { signalId: receipt.signalId, duplicate: true });
  assert.equal(database.prepare("SELECT count(*) n FROM log_timeline WHERE stream='domain' AND type='signal.received' AND subject_id=?").get(receipt.signalId).n,1);
  assert.throws(() => receiveSignal(database, { ...payload, sourceId: 'unregistered' }), /SOURCE_NOT_REGISTERED/);
  assert.equal(database.prepare("SELECT count(*) n FROM log_timeline WHERE stream='domain' AND type='signal.received'").get().n,1);
  assert.equal(database.prepare("SELECT count(*) AS count FROM log_audit").get().count, 1);
  database.close();
  database = openDatabase(`${directory}/test.sqlite`);
  assert.equal(database.prepare("SELECT max(version) AS version FROM sys_schema_migration").get().version,12);
  assert.equal(database.prepare(`SELECT payload_json FROM (SELECT id AS signal_id,json_extract(snapshot_json,'$.content.data') AS payload_json FROM run_signal WHERE external_event_id IS NOT NULL) WHERE signal_id=?`).get(receipt.signalId).payload_json, JSON.stringify(payload));
  database.close();
  rmSync(directory, { recursive: true });
});

test('真实 HTTP 服务鉴权、入口校验与静态文件隔离', async () => {
  const database = openDatabase(':memory:');
  const token = randomBytes(32).toString('hex');
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const server = createApplication({ database, token, root });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: `Bearer ${token}` };
  try {
    assert.equal((await fetch(base+'/api/health')).status,200);
    assert.equal((await fetch(`${base}/.everbrush/database/everbrush.sqlite`)).status, 404);
    assert.equal((await fetch(`${base}/server/main.js`)).status, 404);
    assert.equal((await fetch(`${base}/api/signals`)).status, 200);
    assert.equal((await fetch(`${base}/api/signals`, { headers: { origin: 'https://example.org' } })).status, 403);
    const command = { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } };
    assert.equal((await fetch(`${base}/api/commands/register-studio`, command)).status, 401);
    assert.equal((await fetch(base+'/api/commands/unknown', { ...command, headers: { ...command.headers, origin: base } })).status, 404);
    assert.equal((await fetch(`${base}/api/commands/register-studio`, { ...command, headers: { ...command.headers, origin: 'https://example.org' } })).status, 403);
    assert.equal((await fetch(`${base}/api/commands/register-studio`, { ...command, headers: { ...command.headers, origin: base } })).status, 409);
    assert.equal((await fetch(`${base}/api/health`, { headers })).status, 200);
    assert.equal((await fetch(`${base}/api/signals/webhook`, { method: 'POST', headers, body: '{}' })).status, 400);
    assert.equal((await fetch(`${base}/api/signals/webhook`, { method: 'POST', headers, body: '[' })).status, 400);
    assert.equal((await fetch(`${base}/api/signals/webhook`, { method: 'POST', headers, body: 'x'.repeat(65537) })).status, 413);
    assert.deepEqual(await (await fetch(`${base}/api/signals`, { headers })).json(), []);
    database.prepare(`INSERT INTO biz_project(id,name,purpose,owner,rules_json,version,archived_at,created_at) VALUES (?,?,?,?,?,1,NULL,?)`)
      .run('demo', 'DEMO', '诊断单测结果', 'local-user', '{}', Date.now());
    const evolutionRequest = { method: 'POST', headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ projectId: 'demo', request: '执行失败触发自进化检查，原任务不用重试。' }) };
    const manualResponse = await fetch(`${base}/api/commands/evolution-start`, evolutionRequest);
    assert.equal(manualResponse.status,404);
    assert.equal(database.prepare(`SELECT count(*) AS count FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL)`).get().count, 0);
    database.prepare("INSERT INTO cfg_signal_source(id,name,skill_path,external_scope,enabled) VALUES('sample','示例','webhook','sample',1)").run();
    const candidateProjects = [{ id: 'demo', projectPath: '' }];
    const decision = { action: 'need_handle', projectId: 'demo', projectPath: '', title: '单测失败核查', reason: '属于 DEMO', signalTitle: '单测失败' };
    assert.doesNotThrow(() => validateRoutingDecision(database, candidateProjects, decision));
    database.prepare(`INSERT INTO biz_resource(id,kind,canonical_uri,local_path,created_at) VALUES ('verified-demo-directory','directory',?,?,?)`)
      .run(import.meta.url, process.cwd(), Date.now());
    database.prepare(`UPDATE biz_resource SET project_id='demo',purpose='核查',allowed_actions_json='[]' WHERE id='verified-demo-directory'`).run();
    assert.throws(() => validateRoutingDecision(database, candidateProjects, decision), /登记路径不匹配/);
    assert.doesNotThrow(() => validateRoutingDecision(database, [{ id: 'demo', projectPath: process.cwd() }],
      { ...decision, projectPath: process.cwd() }));
    const message = {schemaVersion:1,triggerType:'subscription',sourceId:'sample',externalSourceId:'sample',
      messageId:'event-1',taskId:'scan-1',sender:'测试平台',content:'构建需要复核',links:[]};
    const deliver = (payload) => fetch(`${base}/api/signals/webhook`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    assert.equal((await deliver({ content: '缺少事件编号和发送方' })).status,400);
    const readPayload = (id) => JSON.parse(database.prepare(
      `SELECT payload_json FROM (SELECT id AS signal_id,json_extract(snapshot_json,'$.content.data') AS payload_json FROM run_signal WHERE external_event_id IS NOT NULL) WHERE signal_id=?`
    ).get(id).payload_json);
    const titledSignal={...message,title:'构建结果',messageId:'event-2'};
    const unknownSource={...message,sourceId:undefined,externalSourceId:'sample-team',messageId:'event-3'};
    const unknownResponse=await deliver(unknownSource);
    assert.equal(unknownResponse.status,202);
    const unknownReceipt=await unknownResponse.json();
    assert.equal(readPayload(unknownReceipt.signalId).externalSourceId,'sample-team');
    assert.deepEqual(await (await deliver(unknownSource)).json(),{...unknownReceipt,duplicate:true});
    const routingEvents = database.prepare(`SELECT count(*) AS count FROM (SELECT coalesce(legacy_sequence,sequence) AS sequence,event_key,work_item_id,invocation_id,type AS event_type,payload_json,occurred_at FROM log_timeline WHERE stream='application') WHERE event_key=? AND event_type='signal.routing.requested'`);
    const createManual = (body, commandHeaders = headers) => fetch(`${base}/api/commands/create-signal`, {
      method: 'POST', headers: { ...commandHeaders, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const manualInput = { requestId: '16e0306e-798e-400c-a81f-a983c81fa690', title: '手动信号', content: '  项目进度同步  ' };
    assert.equal((await createManual(manualInput, {})).status, 401);
    assert.equal((await createManual({ ...manualInput, content: '   ' })).status, 400);
    assert.equal((await deliver({ ...titledSignal, triggerType: 'manual' })).status, 400);
    const manualSignalResponse = await createManual(manualInput);
    assert.equal(manualSignalResponse.status, 202);
    const manualSignalReceipt = await manualSignalResponse.json();
    assert.deepEqual(await (await createManual(manualInput)).json(), { ...manualSignalReceipt, duplicate: true });
    assert.equal(routingEvents.get('webhook-routing:' + manualSignalReceipt.signalId).count, 1);
    assert.equal(readPayload(manualSignalReceipt.signalId).content, '项目进度同步');
    const manualSignal = (await (await fetch(`${base}/api/overview`, { headers })).json()).signals
      .find(signal => signal.id === manualSignalReceipt.signalId);
    assert.equal(manualSignal.source_name, '手动新增');
    assert.equal(manualSignal.title, manualInput.title);
    assert.equal(routingEvents.get('webhook-routing:' + unknownReceipt.signalId).count, 1);
    const groupResponse=await deliver({...titledSignal,sourceId:undefined,externalSourceId:'example-group',messageId:'group-delegation'});
    assert.equal(groupResponse.status, 202);
    const { signalId: groupSignalId } = await groupResponse.json();
    assert.equal(readPayload(groupSignalId).sourceId, undefined);
    assert.equal(routingEvents.get('webhook-routing:' + groupSignalId).count, 1);
    const retry = await fetch(`${base}/api/commands/retry-webhook-routing`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ signalId: groupSignalId }),
    });
    assert.equal(retry.status, 202);
    assert.equal(routingEvents.get('webhook-routing:' + groupSignalId).count, 1);
    assert.equal((await deliver({ ...message, links: ['file:///local'] })).status, 400);
    const subscribed = await deliver(message);
    assert.equal(subscribed.status, 202);
    const receipt = await subscribed.json();
    assert.deepEqual(await (await deliver({ ...message, taskId: 'replay:' + message.taskId })).json(),
      { signalId: receipt.signalId, duplicate: true });
    database.prepare(`INSERT INTO cfg_signal_source(id,name,skill_path,external_scope,credential_ref,enabled) VALUES ('demo-custom-contract','DEMO 自定义回放','webhook-inbound','demo-replay',NULL,1)`).run();
    const custom = await deliver({ ...message, triggerType: 'custom', sourceId: 'demo-custom-contract',
      externalSourceId: 'demo-replay', sender: 'DEMO 自定义回放' });
    assert.equal(custom.status, 202);
    assert.notEqual((await custom.json()).signalId, receipt.signalId);
  } finally {
    await new Promise(resolve => server.close(resolve));
    database.close();
  }
});
