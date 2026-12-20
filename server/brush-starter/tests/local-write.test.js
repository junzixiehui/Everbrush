import {writeRows} from '../../brush-infrastructure/outadaptor/repository/changes.js';
import {jobChanged} from '../../brush-infrastructure/events/record.js';
import { testRoot, sourceDatabase } from '../tests/paths.js';

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { processMayBeAlive, testLocalWrite } from '../../brush-engine/execution/runtime/local-write.ts';
import { createUnifiedStorage } from '../../brush-infrastructure/persistence/sqlite/storage.ts';
import { receiveInput } from '../../brush-infrastructure/outadaptor/repository/execution.ts';
import { ExecutionService } from '../../brush-engine/execution/runtime/service.ts';
import { applyAssessment } from '../../brush-engine/triage/assessment/assessment.ts';
import { adoptPlan } from '../../brush-engine/execution/orchestration/planner.ts';
import { createApplication } from '../../brush-adaptor/api/http.ts';
import { startEventListener } from '../../brush-infrastructure/events/subscriber.ts';
import { supervisionSubscriber } from '../../brush-engine/supervision/subscriber.ts';
import { startRecovery } from '../../brush-engine/supervision/recovery.ts';
import { drainEvents } from '../../brush-infrastructure/events/subscriber.ts';
import { evolutionSubscriber } from '../../brush-engine/evolution/learning.ts';
import { saveCandidates, enqueueConversation } from '../../brush-engine/evolution/learning.ts';
import { applyNextPlacement, decidePlacement, readPlacementFile } from '../../brush-engine/evolution/placement.ts';

const fixtures = testRoot;
function fixture(t) {
  mkdirSync(fixtures, { recursive: true });
  const root = mkdtempSync(join(fixtures, 'local-write-test-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(repo, 'init', '-q');
  writeFileSync(join(repo, 'value.mjs'), 'export const answer = 1;\n');
  writeFileSync(join(repo, 'value.test.mjs'), "import assert from 'node:assert/strict';\nimport { answer } from './value.mjs';\nassert.equal(answer, 2);\nif (process.env.AI_WORK_OS_TEST_HOLD) await new Promise(resolve => setTimeout(resolve, 30000));\n");
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'fixture');
  t.after(() => rmSync(root, { force: true, recursive: true }));
  return { root, repo, git };
}

async function until(fn, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = fn();
    if (result) return result;
    await pause(60);
  }
  assert.fail('等待真实运行状态超时');
}

test('中断恢复核对批准改动的摘要和实际测试，拒绝额外改动', async t => {
  const { root, repo, git } = fixture(t);
  const workspace = join(root, 'worktree'), base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'worktree', 'add', '--detach', workspace, base);
  const file = 'value.mjs', replacement = 'export const answer = 2;\n';
  writeFileSync(join(workspace, file), replacement);
  const facts = { workspace, base, file, test: 'value.test.mjs', expectedHash: createHash('sha256').update(replacement).digest('hex') };
  const result = await testLocalWrite(facts);
  assert.equal(result.receipt.exitCode, 0);
  assert.match(result.evidence[1], /answer = 2/);
  await assert.rejects(testLocalWrite({ ...facts, expectedHash: 'invalid' }), /修改回执/);
  writeFileSync(join(workspace, 'unexpected.txt'), 'extra');
  await assert.rejects(testLocalWrite(facts), /工作树变化和授权不一致/);
});

test('真实 Codex 生成修改，独立工作树应用并运行真实测试', { skip: !process.env.AI_WORK_OS_REAL_LOCAL_WRITE }, async t => {
  const { root, repo } = fixture(t);
  const source = new DatabaseSync(sourceDatabase, { readOnly: true });
  const model = source.prepare("SELECT default_model FROM sys_setting WHERE id=1").get().default_model;
  source.close();
  const legacyFilename = join(root, 'legacy.sqlite');
  const database = openDatabase(legacyFilename);
  t.after(() => database.close());
  database.prepare("UPDATE sys_setting SET default_model=? WHERE id=1").run(model);
  const storage = createUnifiedStorage(database);
  t.after(() => storage.close());
  const service = new ExecutionService(storage, database, root);
  storage.withDatabase(connection => {
    const project = { id: 'local-write-fixture', name: '本地写入样例', resourceBindings: [{ resourceRef: { kind: 'repository', location: repo } }] };
    connection.prepare(`WITH input_row(project_id,revision,snapshot_json,actor_ref,changed_at,change_reason) AS (VALUES (?,1,?,?,?,?))
INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,change_reason,content_hash) VALUES('project',(SELECT project_id FROM input_row),(SELECT revision FROM input_row),json_object('project_id',(SELECT project_id FROM input_row),'revision',(SELECT revision FROM input_row),'snapshot_json',(SELECT snapshot_json FROM input_row),'actor_ref',(SELECT actor_ref FROM input_row),'changed_at',(SELECT changed_at FROM input_row),'change_reason',(SELECT change_reason FROM input_row)),(SELECT changed_at FROM input_row),(SELECT actor_ref FROM input_row),(SELECT change_reason FROM input_row),everbrush_hash(json_object('project_id',(SELECT project_id FROM input_row),'revision',(SELECT revision FROM input_row),'snapshot_json',(SELECT snapshot_json FROM input_row),'actor_ref',(SELECT actor_ref FROM input_row),'changed_at',(SELECT changed_at FROM input_row),'change_reason',(SELECT change_reason FROM input_row))))`)
      .run(project.id, JSON.stringify(project), 'test', Date.now(), '本地执行验收');
  });
  const createWork = criteria => storage.withDatabase(connection => {
    const id = receiveInput(connection, 'module', randomUUID(), { text: '本地写入样例，把 answer 改成 2' });
    const assessment = connection.prepare(`SELECT * FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE input_id=? AND kind='assessment'`).get(id);
    applyAssessment(connection, assessment, { outcome: 'create', reason: '交付明确', title: '修改样例', completionCriteria: criteria });
    const planning = connection.prepare(`SELECT * FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE input_id=? AND kind='planning'`).get(id);
    adoptPlan(connection, planning, { summary: '改动并验证', tasks: [{
      key: 'update', title: '更新数值', instruction: '只把 answer 的数值从 1 改成 2，保留导出。',
      outputRequirement: 'answer 导出值为 2。', effect: 'write', dependsOn: [],
    }] });
    writeRows(connection, connection.prepare(`UPDATE run_job SET status='succeeded' WHERE input_id=? AND kind IN ('assessment','planning') RETURNING *`), [id], jobChanged);
    return id;
  });
  const inputId = createWork(['仅修改授权文件', '指定测试通过', '人工核对可读性']);
  const [attention] = service.attention();
  assert.equal(attention.kind, 'write_grant');
  const command = { action: 'grant_write', operationKey: randomUUID(), jobId: attention.job.id, expectedRevision: attention.job.revision,
    file: 'value.mjs', test: 'value.test.mjs', autoAccept: true };
  await assert.rejects(service.command({ ...command, file: '../outside.mjs' }), /相对路径/);
  const authorization = await service.command(command);
  assert.deepEqual(await service.command(command), authorization);
  const worker = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { openDatabase } from './server/brush-infrastructure/persistence/database.js';
    import { createUnifiedStorage } from './server/brush-infrastructure/persistence/sqlite/storage.ts';
    import { ExecutionService } from './server/brush-engine/execution/runtime/service.ts';
    const [root, legacyFilename] = process.argv.slice(1);
    const db = openDatabase(legacyFilename);
    const storage = createUnifiedStorage(db);
    await new ExecutionService(storage, db, root).engine.tick();
    storage.close();
    db.close();
  `, root, legacyFilename], { cwd: resolve('.'), env: { ...process.env, AI_WORK_OS_TEST_HOLD: '1' }, stdio: 'ignore' });
  const stopped = once(worker, 'exit');
  t.after(() => { if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL'); });
  const interrupted = await until(() => {
    const attempt = service.detail(inputId).attempts.find(item => item.job_id === command.jobId);
    if (!attempt) return;
    assert.equal(attempt.status, 'running', attempt.reason ?? '写入尝试在进入测试前结束');
    const facts = JSON.parse(attempt.request_json);
    return facts.testProcess > 0 && { attempt, facts };
  }, 135_000); // The real model call permits 120 seconds before starting the test process.
  assert.match(readFileSync(join(interrupted.facts.localWrite.workspace, 'value.mjs'), 'utf8'), /answer = 2/);
  worker.kill('SIGKILL');
  assert.deepEqual(await stopped, [null, 'SIGKILL']);
  if (processMayBeAlive(interrupted.facts.testProcess)) process.kill(interrupted.facts.testProcess, 'SIGKILL');
  await until(() => !processMayBeAlive(interrupted.facts.testProcess));
  storage.close();
  service.engine.recoverInterruptedWorkers();
  const stopEvents = startEventListener(storage, [supervisionSubscriber]);
  const stopRecovery = startRecovery(storage, service.engine);
  try {
    await until(() => service.detail(inputId).events.some(event => event.kind === 'recovery_completed'));
  } finally { stopRecovery(); stopEvents(); }
  const view = service.detail(inputId);
  const job = view.jobs.find(item => item.id === command.jobId);
  assert.equal(job.status, 'succeeded', job.reason);
  const turn = view.attempts.find(item => item.job_id === job.id);
  const result = JSON.parse(job.result_json);
  assert.equal(turn.id, interrupted.attempt.id);
  assert.equal(view.attempts.length, 1);
  assert.deepEqual(view.events.filter(event => event.kind.startsWith('recovery_')).map(event => event.kind), [
    'recovery_interrupted', 'recovery_checking', 'recovery_turn_confirmed', 'recovery_test_resumed', 'recovery_completed',
  ]);
  assert.equal(turn.model, model);
  assert.ok(turn.turn_id && turn.thread_id && JSON.parse(turn.request_json).localWrite.expectedHash);
  assert.equal(view.work.status, 'awaiting_acceptance');
  assert.equal(result.receipt.exitCode, 0);
  assert.match(readFileSync(join(result.receipt.workspace, 'value.mjs'), 'utf8'), /answer = 2/);
  assert.match(readFileSync(join(repo, 'value.mjs'), 'utf8'), /answer = 1/);
  storage.withDatabase(connection => {
    writeRows(connection, connection.prepare(`UPDATE run_job SET status='unknown',result_json=NULL WHERE id=? RETURNING *`), [job.id], jobChanged);
    connection.prepare("UPDATE run_attempt SET status='unknown',result_json=NULL WHERE channel='task' AND  id=?").run(turn.id);
  });
  const [inspection] = service.attention();
  assert.equal(inspection.kind, 'inspect');
  await service.command({ action: 'inspect', operationKey: randomUUID(), jobId: job.id, expectedRevision: inspection.job.revision });
  const recovered = service.detail(inputId);
  assert.equal(recovered.attempts.length, 1);
  assert.equal(recovered.attempts[0].id, turn.id);
  assert.equal(recovered.attempts[0].status, 'succeeded');
  assert.equal(recovered.work.status, 'awaiting_acceptance');
  assert.equal(recovered.deliveries.length, 1);
  const feedback = { action: 'return_delivery', operationKey: randomUUID(), workId: recovered.work.id,
    jobId: job.id, deliveryVersion: 1, expectedRevision: recovered.work.revision, content: '保留 answer = 2。在上方添加一行注释，精确写为 // reviewed' };
  const returned = await service.command(feedback);
  assert.deepEqual(await service.command(feedback), returned);
  assert.equal(service.detail(inputId).deliveries[0].status, 'returned');
  await service.engine.tick();
  const repaired = service.detail(inputId);
  assert.equal(repaired.work.id, recovered.work.id);
  assert.equal(repaired.jobs.find(item => item.id === job.id).status, 'succeeded', repaired.jobs.find(item => item.id === job.id).reason);
  assert.equal(repaired.work.status, 'awaiting_acceptance');
  assert.deepEqual(repaired.deliveries.map(item => [item.version, item.status]), [[2, 'pending'], [1, 'returned']]);
  assert.equal(repaired.deliveries[1].evidence_json, recovered.deliveries[0].evidence_json);
  const latestEvidence = JSON.parse(repaired.deliveries[0].evidence_json);
  assert.match(latestEvidence.tasks[0].result.evidence[1], /\/\/ reviewed/);
  const accept = { action: 'accept', operationKey: randomUUID(), workId: repaired.work.id, expectedRevision: repaired.work.revision, content: '人工核对通过' };
  await assert.rejects(service.command({ ...accept, deliveryVersion: 1 }), /交付版本已变化/);
  if (process.env.AI_WORK_OS_VERIFY_DELIVERY_UI) {
    const server = createApplication({ database, root: resolve('.'), token: 'x'.repeat(32), v2Storage: storage });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = (...args) => promisify(execFile)('agent-browser', ['--session', 'delivery-test', ...args], { timeout: 15000 });
    try {
      await browser('open', base + '/#/now');
      await browser('wait', '--text', '交付第 2 版');
      await browser('eval', `(() => {
        const button = [...document.querySelectorAll('button')].find(node => node.textContent === '确认验收通过');
        button.form.querySelector('textarea').value = '人工核对通过';
        button.click();
      })()`);
      await browser('wait', '--fn', `!document.body.innerText.includes('交付第 2 版')`);
      await browser('open', base + '/#/panorama?input=' + inputId);
      await browser('wait', '--text', '交付第 2 版 · 人工验收通过');
      await browser('wait', '--text', '交付第 1 版 · 已退回');
      await browser('wait', '--text', '恢复成功，原测试通过');
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  } else await service.command({ ...accept, deliveryVersion: 2 });
  assert.equal(service.detail(inputId).work.status, 'completed');
  assert.equal(service.detail(inputId).deliveries[0].status, 'accepted');

  const automaticId = createWork(['仅修改授权文件', '指定测试通过']);
  const authorizationCard = service.attention().find(item => item.inputId === automaticId);
  await service.command({ ...command, operationKey: randomUUID(), jobId: authorizationCard.job.id, expectedRevision: authorizationCard.job.revision });
  await service.engine.tick();
  const automatic = service.detail(automaticId);
  assert.equal(automatic.work.status, 'completed');
  assert.equal(automatic.deliveries[0].actor, 'system');
  assert.ok(!service.attention().some(item => item.inputId === automaticId));
  const automaticAttempt = automatic.attempts[0];
  const automaticResult = JSON.parse(automaticAttempt.result_json);
  writeFileSync(join(automaticResult.receipt.workspace, 'unexpected.txt'), '证据冲突样例');
  storage.withDatabase(connection => {
    connection.prepare("UPDATE run_attempt SET status='unknown' WHERE channel='task' AND  id=?").run(automaticAttempt.id);
    writeRows(connection, connection.prepare(`UPDATE run_job SET status='unknown',revision=revision+1 WHERE id=? RETURNING *`), [automaticAttempt.job_id], jobChanged);
  });
  const stopBlockedEvents = startEventListener(storage, [supervisionSubscriber]);
  const stopBlockedRecovery = startRecovery(storage, service.engine);
  try {
    await until(() => service.detail(automaticId).events.some(event => event.kind === 'recovery_blocked'));
  } finally { stopBlockedRecovery(); stopBlockedEvents(); }
  const blockedAttention = service.attention().find(item => item.inputId === automaticId);
  assert.equal(blockedAttention.kind, 'inspect');
  assert.match(blockedAttention.job.reason, /工作树变化和授权不一致/);
  assert.match(blockedAttention.job.reason, /处理后在「此刻」重新核对/);
  assert.ok(!service.detail(automaticId).events.some(event => event.kind === 'recovery_test_resumed'));
  const events = storage.withDatabase(connection => connection.prepare(
    `SELECT type FROM (SELECT sequence,type,version,subject_id,correlation_id,payload_json,occurred_at FROM log_timeline WHERE stream='domain') WHERE correlation_id=? ORDER BY sequence`).all(inputId).map(row => row.type));
  assert.deepEqual(events.filter(type => type.startsWith('delivery.')), [
    'delivery.pending', 'delivery.returned', 'delivery.pending', 'delivery.accepted',
  ]);
  assert.equal(events.filter(type => type === 'task.succeeded').length, 3);
  assert.equal(drainEvents(storage, evolutionSubscriber), 3);
  const learningSources = storage.withDatabase(connection => connection.prepare(
    `SELECT reference_json FROM (SELECT e.source_id AS id,e.source_kind AS kind,e.evidence AS reference_json, j.request_json AS pending_json,coalesce(j.status,'done') AS status,e.created_at FROM log_evolution_occurrence e LEFT JOIN run_job j ON j.id='reflection:'||e.source_id WHERE e.source_id IS NOT NULL) WHERE kind='execution' ORDER BY created_at,id`).all());
  assert.equal(learningSources.length, 3);
  assert.ok(learningSources.some(row => JSON.parse(row.reference_json).eventType === 'delivery.returned'));
  for (const [index, skillAction] of ['create', 'update'].entries()) {
    const candidate = storage.withDatabase(connection => {
      const turnId = 'skill-candidate-' + index;
      enqueueConversation(connection, { threadId: 'test-skill', turnId, occurredAt: Date.now(), messages: [{ role: 'user', text: '生成重试核对技能。' }] });
      const sourceId = 'chat:test-skill:' + turnId;
      saveCandidates(connection, sourceId, null, { candidates: [{ kind: 'skill', title: '核对重试 ' + index,
        content: index ? '追加一步，核对原执行是否结束。' : '核对重试对应原操作标识。', applicability: '本地任务恢复', verification: '验证重复操作不产生额外写入' }] });
      const candidate = connection.prepare("SELECT * FROM biz_improvement_proposal WHERE source_id=?").get(sourceId);
      decidePlacement(connection, candidate, { id: candidate.id, action: 'approve', scope: 'personal', name: 'retry-check', skillAction }, root);
      return candidate;
    });
    await applyNextPlacement(storage, database, root);
    const decision = storage.withDatabase(connection => connection.prepare(`SELECT * FROM (SELECT p.id AS candidate_id,p.decision_actor AS actor,p.decision_json, o.result_json AS receipt_json,json_extract(j.result_json,'$.body') AS artifact_text,j.status,j.reason,p.decision_at AS decided_at FROM biz_improvement_proposal p JOIN run_job j ON j.id='placement:'||p.id LEFT JOIN run_operation o ON o.domain='learning.save' AND o.operation_key=p.id) WHERE candidate_id=?`).get(candidate.id));
    assert.equal(decision.status, 'saved', decision.reason);
    const receipt = JSON.parse(decision.receipt_json);
    assert.equal(receipt.version, index + 1);
    assert.ok(receipt.location.startsWith(join(root, '.everbrush', 'capabilities', 'skill-drafts') + '/'));
    assert.match(await readPlacementFile(root, receipt), /name: retry-check/);
  }
  const versions = storage.withDatabase(connection => connection.prepare("SELECT skill_id,json_extract(snapshot_json,'$.status') AS status FROM sys_object_version WHERE object_type='skill_draft' ORDER BY version").all());
  assert.equal(versions.length, 2);
  assert.equal(versions[0].skill_id, versions[1].skill_id);
  assert.ok(versions.every(version => version.status === 'draft'));
});
