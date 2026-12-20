import { testRoot } from '../tests/paths.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, renameSync, existsSync, symlinkSync, linkSync, readFileSync, watch } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createApplication } from '../../brush-adaptor/api/http.ts';
import { goalConfigurationService } from '../../brush-engine/business/goal/configuration.ts';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';

test('对话创建目标原子确认、原话回读和重复提交',()=>withStorageFiles(({filename})=>{
  const db=openDatabase(filename);
  try {
    const goals=goalConfigurationService(createUnifiedStorage(db));
    const command={action:'create',operationKey:'chat-save',reason:'对话创建',conversation:['整理交付报告','包含验收结果'],confirm:true,
      input:{subjectType:'global',purpose:'delivery',contributingProjectRefs:[],dueAt:null,title:'交付报告',objective:'整理交付报告',
        includes:'验收结果',excludes:'部署',deliverable:'报告',constraint:'',criteria:[]}};
    assert.throws(()=>goals.command(command),/验收标准/);
    assert.equal(goals.list().goals.length,0);
    command.input.criteria.push({required:true,requirement:'包含验收结果',method:'回读报告',evidence:'报告正文'});
    const result=goals.command(command);
    assert.equal(result.status,'confirmed');
    assert.equal(goals.command(command).id,result.id);
    assert.deepEqual(goals.journal(result.id).context.map(row=>row.content),[command.conversation.join('\n\n')]);
    assert.equal(goals.command({...command,operationKey:'chat-draft',confirm:false}).status,'draft');
  } finally {db.close()}
}));

test('V2 目标草稿可持久确认，回执去重且历史保留', () => withStorageFiles(({ filename, legacyFilename }) => {
  const db=openDatabase(filename),storage=createUnifiedStorage(db);
  const goals = goalConfigurationService(storage);
  try {
    const create = { action: 'create', operationKey: 'goal-create', reason: '验收', input: {
      subjectType: 'global', purpose: 'delivery', contributingProjectRefs: [], dueAt: null,
      title: '核对交付结果', objective: '回读成果', includes: '交付', excludes: '部署', deliverable: '', constraint: '', criteria: [],
    } };
    const draft = goals.command(create);
    const confirm = { action: 'confirm', operationKey: 'goal-confirm', id: draft.id, expectedRevision: draft.revision, reason: '确认' };
    assert.throws(() => goals.command(confirm), /验收标准/);
    const edited = goals.command({ ...create, action: 'update', operationKey: 'goal-edit', id: draft.id, expectedRevision: draft.revision,
      input: { ...create.input, criteria: [{ requirement: '成果可读', required: true, method: '回读', evidence: '交付凭证' }] } });
    const command = { ...confirm, expectedRevision: edited.revision };
    const confirmed = goals.command(command);
    assert.equal(confirmed.status, 'confirmed');
    assert.deepEqual(goals.command(command), confirmed);
    assert.equal(db.prepare('SELECT title FROM biz_goal WHERE id=?').get(draft.id).title,confirmed.title);
    const policy = {operationKey:'policy',kind:'policy',content:'手动推进',source:'用户',version:confirmed.version};
    goals.record(draft.id,policy);
    assert.equal(goals.record(draft.id,policy).context.length,1);
    assert.throws(() => goals.record(draft.id,{...policy,content:'改变策略'}),/占用/);
    const progress = {...policy,operationKey:'progress',kind:'progress',occurredAt:Date.now(),scenario:'验收',content:'已回读',output:'凭证'};
    assert.equal(goals.record(draft.id,progress).progress[0].output,'凭证');
    const other=openDatabase(filename);
    try{
      const persisted=goalConfigurationService(createUnifiedStorage(other));
      assert.equal(persisted.list().goals[0].status,'confirmed');
      assert.equal(persisted.history(draft.id).revisions.length,3);
      assert.equal(persisted.journal(draft.id).context[0].kind,'policy');
      const revised = persisted.command({...confirm,action:'revise',operationKey:'revision',expectedRevision:confirmed.revision,
        input:{...create.input,title:'调整后',criteria:[{requirement:'重新验收',required:true,method:'回读',evidence:'凭证'}]}});
      assert.equal(revised.version,confirmed.version+1);
      assert.equal(other.prepare('SELECT title FROM biz_goal WHERE id=?').get(draft.id).title,'调整后');
      assert.throws(() => persisted.record(draft.id,{...policy,operationKey:'stale'}),/版本已更新/);
    }finally{other.close()}
  }finally{db.close()}
}));
function withStorageFiles(run) {
  const directory = mkdtempSync(testRoot + '/v2-storage-');
  const filename = join(directory, 'new.sqlite'), legacyFilename = join(directory, 'old.sqlite');
  const legacy = new DatabaseSync(legacyFilename);
  legacy.exec('CREATE TABLE saved_work(id TEXT); INSERT INTO saved_work VALUES (\'original\')');
  legacy.close();
  try { run({ filename, legacyFilename, directory }); }
  finally {
    if (existsSync(filename)) renameSync(filename, testRoot + '/latest-test.sqlite');
    rmSync(directory, { recursive: true, force: true });
  }
}

import { createUnifiedStorage } from '../../brush-infrastructure/persistence/sqlite/storage.ts';
test('统一库 bootstrap 复用同一连接，重复读取及重启保持同一实例', async () => {
  const root = mkdtempSync(testRoot + '/v2-check-');
  mkdirSync(join(root, '.runtime'));
  const legacyFilename = join(root, '.runtime/work-os.sqlite');
  const database = openDatabase(legacyFilename);
  database.exec('CREATE TEMP TABLE original_work(id TEXT PRIMARY KEY); INSERT INTO original_work VALUES (\'preserved\')');
  const server = createApplication({ database, root, token: 'v2-integration-token-for-local-test-only' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(`${base}/api/v2/bootstrap`);
    assert.equal(response.status, 200);
    const first = await response.json();
    assert.equal(first.version, 'v2');
    assert.equal(first.state, 'unconfigured');
    assert.equal(first.schemaVersion, 19);
    assert.match(first.instanceId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(await (await fetch(`${base}/api/v2/bootstrap`)).json(), first);
    assert.deepEqual(database.prepare('SELECT id FROM original_work').all().map(row => row.id), ['preserved']);
    assert.equal(database.prepare("SELECT count(*) AS total FROM sqlite_master WHERE name='sys_metadata'").get().total, 1);
    assert.equal(existsSync(join(root, '.runtime/work-os-v2.sqlite')), false);
    assert.equal(database.prepare('PRAGMA database_list').all().filter(row => row.file).length, 1);
    const reopened = openDatabase(legacyFilename);
    try { assert.deepEqual(createUnifiedStorage(reopened).readBootstrap(), first); } finally { reopened.close(); }
    assert.equal((await fetch(`${base}/api/v2/bootstrap`, { headers: { origin: 'https://outside.example' } })).status, 403);
    assert.equal((await fetch(`${base}/api/v2/missing`)).status, 404);
    assert.equal((await fetch(`${base}/api/v2/bootstrap`, { method: 'POST', headers: { origin: base } })).status, 401);
  } finally {
    await new Promise(resolve => server.close(resolve));
    database.close();
    const filename = legacyFilename;
    if (existsSync(filename)) renameSync(filename, testRoot + '/latest-test.sqlite');
    rmSync(root, { recursive: true, force: true });
  }
});
test('统一库拒绝结构漂移、错误归属和无效版本，保留原数据',()=>withStorageFiles(({filename,legacyFilename})=>{
  assert.throws(()=>openDatabase(legacyFilename),/sys_schema_migration/);
  const other=new DatabaseSync(legacyFilename,{readOnly:true});
  assert.equal(other.prepare('SELECT id FROM saved_work').get().id,'original');
  other.close();
  const db=openDatabase(filename);
  try {
    assert.throws(()=>db.prepare('INSERT INTO sys_metadata VALUES (?,?)').run(null,'x'),/NOT NULL/);
    assert.throws(()=>db.prepare('INSERT INTO sys_metadata VALUES (?,?)').run('empty',' '),/CHECK/);
    assert.throws(()=>db.exec("INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,content_hash) VALUES('signal_source','x',0,'{}','invalid')"),/CHECK/);
    db.exec('ALTER TABLE biz_goal ADD COLUMN drift TEXT');
  }finally{db.close()}
  assert.throws(()=>openDatabase(filename),/validation failed/);
}));

test('并发初始化只建立一个正式实例',async()=>{
 const root=mkdtempSync(testRoot+'/concurrent-');
 const filename=join(root,'everbrush.sqlite');
 const module=new URL('../../brush-infrastructure/persistence/database.js',import.meta.url).href;
 const program=`import {openDatabase} from ${JSON.stringify(module)};const db=openDatabase(process.argv[1]);console.log(db.prepare("SELECT value FROM sys_metadata WHERE key='instance_id'").get().value);db.close();`;
 try {
  const results=await Promise.all([1,2,3].map(()=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['--input-type=module','-e',program,filename]);
    let output='',error='';
    child.stdout.on('data',data=>output+=data);
    child.stderr.on('data',data=>error+=data);
    child.on('close',code=>code?reject(Error(error)):resolve(output.trim()));
  })));
  assert.match(results[0],/^[0-9a-f-]{36}$/);
  assert.equal(new Set(results).size,1);
 }finally{rmSync(root,{recursive:true,force:true})}
});
