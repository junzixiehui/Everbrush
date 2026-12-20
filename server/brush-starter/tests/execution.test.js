import {routeMatters} from '../../brush-engine/triage/routing/matters.ts';
import {transaction} from '../../brush-infrastructure/persistence/sqlite/transaction.ts';
import {receiveInput} from '../../brush-infrastructure/outadaptor/repository/execution.ts';
import {SignalMatters} from '../../brush-domain/workitem/entity/SignalMatters.ts';
import {emit} from '../../brush-infrastructure/events/record.js';
import {directAssessment} from '../../brush-engine/triage/routing/direct.ts';
import {EvidenceRequest} from '../../brush-domain/execution/valueobject/EvidenceRequest.ts';
import {adoptPlan} from '../../brush-engine/execution/orchestration/planner.ts';
import {currentReference} from '../../brush-infrastructure/outadaptor/repository/execution.ts';
const reference='https://example.org/log/1';
import { testRoot } from '../tests/paths.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileChecksum } from '../../brush-infrastructure/skills/registry.ts';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { createApplication } from '../../brush-adaptor/api/http.ts';
import { createUnifiedStorage } from '../../brush-infrastructure/persistence/sqlite/storage.ts';
import { validatePlan } from '../../brush-engine/execution/runtime/contracts.ts';
import { validateAssessment } from '../../brush-engine/signal/processing/contracts.ts';
import { applyAssessment } from '../../brush-engine/triage/assessment/assessment.ts';
import { drainEvents } from '../../brush-infrastructure/events/subscriber.ts';
import { supervisionSubscriber } from '../../brush-engine/supervision/subscriber.ts';
import { enqueueConversation, saveCandidates } from '../../brush-engine/evolution/learning.ts';
import { applyNextPlacement } from '../../brush-engine/evolution/placement.ts';
import { ExecutionExecutors, codexAnalysisExecutor } from '../../brush-engine/execution/runtime/executors.ts';

test('真实HTTP接收后建立持久研判输入；重复准入不会重复排队，未执行不伪造成功', async t => {
  const root = mkdtempSync(testRoot + '/execution-test-'), filename = join(root, 'everbrush.sqlite');
  const database = openDatabase(filename), storage = createUnifiedStorage(database);
  const server = createApplication({ database, root, token: 'x'.repeat(32), v2Storage: storage });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async path => { const response = await fetch(base + path); return [response.status, await response.json()]; };
  const post = async (path, body) => { const response = await fetch(base + path, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return [response.status, await response.json()]; };
  try {
    const configuration = (await get('/api/v2/signal-configuration'))[1], integration = configuration.catalog.integrations.find(item => item.sourceType === 'manual_input');
    const { sourceType, connectorRef, adapterRef, systemKey, namespaceKey, resourceType, resourceIds, eventTypes } = integration;
    const source = (await post('/api/commands/v2/signal-configuration', { operationKey: randomUUID(), kind: 'sources', action: 'create', input: { name: '信号模块本机验收', sourceType, connectorRef, adapterRef, receiveMode: 'manual', ingestionMode: 'live',
      listenScope: { systemKey, namespaceKey, resourceType, resourceIds, eventTypes }, credentialRef: null, collectionSkillRef: null, projectHints: [] } }))[1].record;
    assert.equal((await post('/api/commands/v2/signal-configuration', { operationKey: randomUUID(), kind: 'sources', action: 'enable', id: source.id, expectedRevision: 1 }))[0], 200);
    const receipt = (await post('/api/commands/v2/signals', { sourceId: source.id, submissionKey: randomUUID(), text: '我需要用真实的消息去生成全景这个页面。' }))[1];
    const command = { action: 'assess', operationKey: randomUUID(), signalId: receipt.signalId, origin: 'module' };
    const result = await post('/api/commands/v2/execution', command);
    assert.equal(result[0], 200); assert.deepEqual(await post('/api/commands/v2/execution', command), result);
    assert.equal((await post('/api/commands/v2/execution', { ...command, signalId: randomUUID() }))[0], 422);
    const second = await post('/api/commands/v2/execution', { ...command, operationKey: randomUUID() }); assert.equal(second[1].inputId, result[1].inputId);
    const view = (await get('/api/v2/panorama/' + result[1].inputId))[1];
    assert.equal(view.input.snapshot.text, '我需要用真实的消息去生成全景这个页面。');
    assert.equal(view.jobs.length, 1); assert.equal(view.jobs[0].status, 'queued'); assert.deepEqual(view.attempts, []); assert.equal(view.work, undefined);
    assert.equal((await post('/api/commands/v2/execution', { operationKey: randomUUID(), action: 'retry', jobId: view.jobs[0].id, expectedRevision: view.jobs[0].revision }))[0], 422);
    assert.equal((await get('/api/v2/panorama'))[1].inputs.length, 1);
    storage.close(); assert.equal(storage.readBootstrap().schemaVersion, 19);
    storage.withDatabase(connection => {
      const tables = connection.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('log_timeline','run_operation') ORDER BY name").all();
      assert.deepEqual(tables.map(row => row.name), ['log_timeline','run_operation']);
    });
    assert.equal((await get('/api/v2/panorama/' + result[1].inputId))[1].jobs[0].status, 'queued');
    const question = '你希望导出静态画布，还是随运行更新？';
    storage.withDatabase(connection => applyAssessment(connection, view.jobs[0], { outcome: 'clarify', reason: '缺少交付形式', question }));
    assert.throws(() => drainEvents(storage, { ...supervisionSubscriber, consume(db, event) {
      supervisionSubscriber.consume(db, event);
      if (event.type === 'assessment.waiting') throw new Error('simulated listener failure');
    } }), /listener failure/);
    assert.deepEqual((await get('/api/v2/supervision'))[1], { cursor: 0, items: [] });
    assert.equal(drainEvents(storage, supervisionSubscriber), 2);
    const [observed] = (await get('/api/v2/supervision'))[1].items;
    assert.equal(observed.jobId, view.jobs[0].id);
    assert.equal(observed.status, 'waiting');
    storage.close();
    assert.equal(drainEvents(storage, supervisionSubscriber), 0);
    const signals = [];
    assert.equal(drainEvents(storage, { id: 'test.signal@1', types: ['signal.received'], consume: (_, event) => signals.push(event.subject_id) }), 1);
    assert.deepEqual(signals, [receipt.signalId]);
    storage.withDatabase(connection => {
      const turn = { threadId: 'fixture-thread', turnId: 'fixture-turn', occurredAt: Date.now(), messages: [{ role: 'user', text: '验证前先核对版本。' }] };
      enqueueConversation(connection, turn);
      enqueueConversation(connection, turn);
      assert.equal(connection.prepare(`SELECT count(*) AS count FROM (SELECT e.source_id AS id,e.source_kind AS kind,e.evidence AS reference_json, j.request_json AS pending_json,coalesce(j.status,'done') AS status,e.created_at FROM log_evolution_occurrence e LEFT JOIN run_job j ON j.id='reflection:'||e.source_id WHERE e.source_id IS NOT NULL)`).get().count, 1);
      saveCandidates(connection, 'chat:fixture-thread:fixture-turn', null, { candidates: [
        { kind: 'experience', title: '核对版本', content: '先核对被验证的实际版本。', applicability: '验收代码改动', verification: '对比验收结果与检出提交' },
        { kind: 'prompt', title: '复核提示词', content: '请列出证据与未核实的事实。', applicability: '核验结果', verification: '逐项核对证据' },
        { kind: 'knowledge', title: '全局验证约定', content: '按最终版本验收。', applicability: '所有项目', verification: '回读实际生效版本' },
      ] });
    });
    const { items: candidates } = (await get('/api/v2/learning'))[1];
    const candidate = candidates.find(item => item.kind === 'experience');
    assert.equal(candidate.kind, 'experience');
    assert.deepEqual((await get('/api/v2/learning?status=approved'))[1].items, []);
    const approval = { id: candidate.id, action: 'approve', scope: 'personal', medium: 'fragment',
      scopeKind: 'capability', scopeLabel: '代码验收', location: '研发/验收' };
    assert.equal((await post('/api/commands/v2/learning', { id: candidate.id, action: 'approve' }))[0], 422);
    assert.equal((await post('/api/commands/v2/learning', approval))[0], 200);
    assert.equal((await post('/api/commands/v2/learning', approval))[0], 200);
    assert.deepEqual((await get('/api/v2/learning?status=approved'))[1].items, []);
    await applyNextPlacement(storage, database, root);
    assert.equal((await post('/api/commands/v2/learning', { ...approval, action: 'dismiss' }))[0], 422);
    assert.equal((await get('/api/v2/learning?status=approved'))[1].items[0].id, candidate.id);
    const saved = storage.withDatabase(connection => connection.prepare(`SELECT * FROM (SELECT candidate_id,nature,scope_kind,scope_label,lifecycle,owner,access_scope,library_id,medium,location,content_hash,version FROM (SELECT json_extract(snapshot_json,'$.candidate_id') AS candidate_id,json_extract(snapshot_json,'$.approved_by') AS approved_by,json_extract(snapshot_json,'$.approved_at') AS approved_at,json_extract(snapshot_json,'$.nature') AS nature,json_extract(snapshot_json,'$.scope_kind') AS scope_kind,json_extract(snapshot_json,'$.scope_label') AS scope_label,json_extract(snapshot_json,'$.lifecycle') AS lifecycle,json_extract(snapshot_json,'$.owner') AS owner,json_extract(snapshot_json,'$.access_scope') AS access_scope,json_extract(snapshot_json,'$.library_id') AS library_id,json_extract(snapshot_json,'$.medium') AS medium,json_extract(snapshot_json,'$.location') AS location,json_extract(snapshot_json,'$.content_hash') AS content_hash,json_extract(snapshot_json,'$.version') AS version FROM sys_object_version WHERE object_type='knowledge') WHERE version IS NOT NULL) WHERE candidate_id=?`).get(candidate.id));
    assert.equal(saved.medium, 'fragment');
    assert.equal(saved.nature, 'experience');
    assert.equal(saved.lifecycle, 'candidate');
    assert.ok(saved.location.startsWith('sqlite:knowledge/'));
    const fragment = storage.withDatabase(db => db.prepare(`SELECT artifact_text FROM (SELECT p.id AS candidate_id,p.decision_actor AS actor,p.decision_json, o.result_json AS receipt_json,json_extract(j.result_json,'$.body') AS artifact_text,j.status,j.reason,p.decision_at AS decided_at FROM biz_improvement_proposal p JOIN run_job j ON j.id='placement:'||p.id LEFT JOIN run_operation o ON o.domain='learning.save' AND o.operation_key=p.id) WHERE candidate_id=?`).get(candidate.id));
    assert.match(fragment.artifact_text, /核对被验证的实际版本/);
    assert.equal((await fetch(base + '/api/v2/learning/' + candidate.id + '/file')).status, 200);
    const prompt = candidates.find(item => item.kind === 'prompt');
    const document = { id: prompt.id, action: 'approve', scope: 'personal', medium: 'document',
      scopeKind: 'capability', scopeLabel: '提示词示例', location: '案例/复核.md' };
    assert.equal((await post('/api/commands/v2/learning', { ...document, location: '../anything.md' }))[0], 422);
    assert.equal((await post('/api/commands/v2/learning', document))[0], 200);
    await applyNextPlacement(storage, database, root);
    const documentResult = storage.withDatabase(connection => connection.prepare(`SELECT * FROM (SELECT candidate_id,nature,scope_kind,scope_label,lifecycle,owner,access_scope,library_id,medium,location,content_hash,version FROM (SELECT json_extract(snapshot_json,'$.candidate_id') AS candidate_id,json_extract(snapshot_json,'$.approved_by') AS approved_by,json_extract(snapshot_json,'$.approved_at') AS approved_at,json_extract(snapshot_json,'$.nature') AS nature,json_extract(snapshot_json,'$.scope_kind') AS scope_kind,json_extract(snapshot_json,'$.scope_label') AS scope_label,json_extract(snapshot_json,'$.lifecycle') AS lifecycle,json_extract(snapshot_json,'$.owner') AS owner,json_extract(snapshot_json,'$.access_scope') AS access_scope,json_extract(snapshot_json,'$.library_id') AS library_id,json_extract(snapshot_json,'$.medium') AS medium,json_extract(snapshot_json,'$.location') AS location,json_extract(snapshot_json,'$.content_hash') AS content_hash,json_extract(snapshot_json,'$.version') AS version FROM sys_object_version WHERE object_type='knowledge') WHERE version IS NOT NULL) WHERE candidate_id=?`).get(prompt.id));
    assert.equal(documentResult.nature, 'case');
    assert.equal(documentResult.medium, 'document');
    assert.equal(documentResult.location, resolve(root, '.everbrush/capabilities/knowledge/personal/案例/复核.md'));
    const file = await fetch(base + '/api/v2/learning/' + prompt.id + '/file');
    assert.equal(file.status, 200);
    assert.match(await file.text(), /请列出证据/);
    const globalKnowledge = candidates.find(item => item.kind === 'knowledge');
    assert.equal((await post('/api/commands/v2/learning', { id: globalKnowledge.id, action: 'approve', scope: 'global',
      medium: 'document', nature: 'standard', scopeKind: 'global', scopeLabel: '全局', location: '研发/验收.md' }))[0], 200);
    const globalDecision = storage.withDatabase(connection => connection.prepare(`SELECT decision_json FROM (SELECT p.id AS candidate_id,p.decision_actor AS actor,p.decision_json, o.result_json AS receipt_json,json_extract(j.result_json,'$.body') AS artifact_text,j.status,j.reason,p.decision_at AS decided_at FROM biz_improvement_proposal p JOIN run_job j ON j.id='placement:'||p.id LEFT JOIN run_operation o ON o.domain='learning.save' AND o.operation_key=p.id) WHERE candidate_id=?`).get(globalKnowledge.id));
    assert.equal(JSON.parse(globalDecision.decision_json).location, join(homedir(), '.knowledge', '研发', '验收.md'));
    const [attentionStatus, { items }] = await get('/api/v2/attention');
    assert.equal(attentionStatus, 200);
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, 'clarification');
    assert.equal(items[0].job.reason, question);
    const answer = { action: 'answer', operationKey: randomUUID(), jobId: items[0].job.id, expectedRevision: items[0].job.revision, content: '随运行更新' };
    const answered = await post('/api/commands/v2/execution', answer);
    assert.equal(answered[0], 200);
    assert.deepEqual(await post('/api/commands/v2/execution', answer), answered);
    assert.deepEqual((await get('/api/v2/attention'))[1].items, []);
    assert.equal(drainEvents(storage, supervisionSubscriber), 1);
    assert.deepEqual((await get('/api/v2/supervision'))[1].items, []);
    const resumed = (await get('/api/v2/panorama/' + result[1].inputId))[1];
    assert.equal(resumed.jobs[0].id, answer.jobId);
    assert.equal(resumed.jobs[0].status, 'queued');
    assert.deepEqual(resumed.responses.map(response => response.content), ['随运行更新']);
    storage.withDatabase(connection => {
      const project = {
        id: randomUUID(), name: '画布项目', resourceBindings: ['/example/web', '/example/api'].map(location => ({ resourceRef: { kind: 'repository', location } })),
      };
      connection.prepare(`WITH input_row(project_id,revision,snapshot_json,actor_ref,changed_at,change_reason) AS (VALUES (?,1,?,?,?,?))
INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,change_reason,content_hash) VALUES('project',(SELECT project_id FROM input_row),(SELECT revision FROM input_row),json_object('project_id',(SELECT project_id FROM input_row),'revision',(SELECT revision FROM input_row),'snapshot_json',(SELECT snapshot_json FROM input_row),'actor_ref',(SELECT actor_ref FROM input_row),'changed_at',(SELECT changed_at FROM input_row),'change_reason',(SELECT change_reason FROM input_row)),(SELECT changed_at FROM input_row),(SELECT actor_ref FROM input_row),(SELECT change_reason FROM input_row),everbrush_hash(json_object('project_id',(SELECT project_id FROM input_row),'revision',(SELECT revision FROM input_row),'snapshot_json',(SELECT snapshot_json FROM input_row),'actor_ref',(SELECT actor_ref FROM input_row),'changed_at',(SELECT changed_at FROM input_row),'change_reason',(SELECT change_reason FROM input_row))))`)
        .run(project.id, JSON.stringify(project), 'test', Date.now(), '验证执行目标选择');
      applyAssessment(connection, resumed.jobs[0], { outcome: 'create', reason: '交付明确', title: '更新画布', completionCriteria: ['展示画布'] });
    });
    const { items: [target] } = (await get('/api/v2/attention'))[1];
    assert.equal(target.kind, 'target');
    assert.equal(target.options.length, 2);
    const choose = { action: 'select_target', operationKey: randomUUID(), jobId: target.job.id, expectedRevision: target.job.revision };
    assert.equal((await post('/api/commands/v2/execution', { ...choose, targetKey: 'unknown' }))[0], 422);
    const selected = { ...choose, targetKey: target.options[0].key };
    const selection = await post('/api/commands/v2/execution', selected);
    assert.equal(selection[0], 200);
    assert.deepEqual(await post('/api/commands/v2/execution', selected), selection);
    const admitted = (await get('/api/v2/panorama/' + result[1].inputId))[1];
    assert.equal(admitted.jobs.find(job => job.id === choose.jobId).status, 'succeeded');
    assert.deepEqual(JSON.parse(admitted.jobs.find(job => job.kind === 'planning').request_json).target, target.options[0]);
    storage.withDatabase(connection => { assert.equal(connection.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); assert.deepEqual(connection.prepare('PRAGMA foreign_key_check').all(), []); });
  } finally {
    await new Promise(resolve => server.close(resolve)); storage.close(); database.close(); renameSync(filename, testRoot + '/latest-test.sqlite'); rmSync(root, { recursive: true, force: true });
  }
});

test('计划拒绝环和不存在的依赖；研判缺少依据或完成标准时不能形成工作', () => {
  const task = { key: 'a', title: '检查', instruction: '检查输入', dependsOn: ['a'], effect: 'analysis', outputRequirement: '说明缺项' };
  assert.throws(() => validatePlan({ summary: '非法自依赖', tasks: [task] }), /依赖存在环/);
  assert.throws(() => validatePlan({ summary: '缺少依赖节点', tasks: [{ ...task, dependsOn: ['missing'] }] }), /依赖存在环/);
  assert.throws(() => validateAssessment({ outcome: 'create', reason: '有请求', title: '检查', completionCriteria: [] }), /完成标准/);
  assert.throws(() => validateAssessment({ outcome: 'clarify', reason: '缺少必要信息', question: '' }), /问题/);
});

test('静态执行插件拒绝重名、不兼容版本及不受支持的写效果', () => {
  const registry = new ExecutionExecutors();
  assert.equal(registry.resolve('builtin:reasoning@1').execute, codexAnalysisExecutor.execute);
  assert.throws(() => registry.register(codexAnalysisExecutor), /标识已存在/);
  assert.throws(() => registry.register({ ...codexAnalysisExecutor, manifest: { ...codexAnalysisExecutor.manifest, id: 'other:reasoning@1', hostContractVersion: 2 } }), /契约/);
  assert.throws(() => registry.resolve('missing:executor@1'), /尚未安装/);
  assert.throws(() => registry.register({ ...codexAnalysisExecutor, manifest: { ...codexAnalysisExecutor.manifest, id: 'other:writer@1', effect: 'write' } }), /契约/);
});

test('正文不能授权取证，链接不能越界，模型不能指定执行器或副作用',()=>{
  assert.equal(EvidenceRequest.from({text:reference}),undefined);
  const request=EvidenceRequest.from({autoAssess:true,evidenceUrl:reference});
  assert.equal(request.canRecover(1,'same','same'),false);
  assert.equal(request.canRecover(2,'prior','other'),false);
  assert.throws(()=>request.addStep([{key:'a',effect:'write',dependsOn:[]}]),/只读/);
  assert.throws(()=>request.addStep([{key:'source_evidence',effect:'analysis',dependsOn:[]}]),/独立节点/);
});

test('取证只接受单份登记材料，路由须逐项引用原文且不能代替业务确认',()=>{
  const item={title:'发布规范',outcome:'ignore',route:'knowledge',quote:'发布规范',reason:'仅记录',projectId:''};
  const check=second=>new SignalMatters([item,second],'发布规范。讨论评审时间。',new Set(),new Set());
  const follow={...item,title:'评审',quote:'讨论评审时间',route:'followup',outcome:'clarify',question:'时间确定了吗？'};
  assert.equal(check(follow).items.length,2);
  for(const invalid of [item,{...follow,quote:'不存在'},{...follow,projectId:'other'},{...follow,outcome:'create'},{...follow,outcome:'link',existingWorkId:'unknown'}])
    assert.throws(()=>check(invalid));
});

test('多事项独立受理，任一分支失败整批回滚，同一分支不重复受理',()=>{
  const root=mkdtempSync(testRoot+'/routing-'),db=openDatabase(join(root,'routing.sqlite'));
  try {
    const input=receiveInput(db,'module',randomUUID(),{text:'分析原因。确认范围。记录规范。',data:{autoAssess:true}});
    const job=db.prepare("SELECT * FROM run_job WHERE input_id=?").get(input);
    const first={outcome:'create',route:'work',title:'分析原因',reason:'本人委托',quote:'分析原因',completionCriteria:['说明原因']};
    const second={outcome:'clarify',route:'requirement',title:'确认范围',reason:'范围待定',quote:'确认范围',question:'范围是否已确认？'};
    const third={outcome:'ignore',route:'knowledge',title:'记录规范',reason:'只需记录',quote:'记录规范'};
    const apply=items=>transaction(db,()=>routeMatters(db,job,items,{title:'正文',hash:'original'}));
    const count=()=>db.prepare("SELECT count(*) n FROM run_execution_input WHERE json_extract(snapshot_json,'$.parentInputId')=?").get(input).n;
    assert.throws(()=>apply([first,{...second,outcome:'link',existingWorkId:'missing'}]),/不存在/);
    assert.equal(count(),0);
    apply([first,second,third]);
    assert.equal(count(),2);
    const decisions=JSON.parse(db.prepare("SELECT result_json FROM run_job WHERE id=?").get(job.id).result_json).items;
    assert.equal(decisions[2].inputId,null);
    assert.equal(db.prepare("SELECT count(*) n FROM run_job WHERE input_id=? AND kind='planning'").get(decisions[0].inputId).n,1);
    assert.equal(db.prepare("SELECT status FROM run_job WHERE input_id=?").get(decisions[1].inputId).status,'waiting');
    assert.throws(()=>apply([first,second,third]),/已经受理/);
    assert.equal(count(),2);
    assert.equal(db.prepare("SELECT count(*) n FROM log_timeline WHERE type='matter.routed' AND correlation_id=?").get(input).n,3);
  } finally {db.close();rmSync(root,{recursive:true,force:true});}
});
