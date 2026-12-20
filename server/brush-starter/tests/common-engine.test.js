import { canonicalize } from 'json-canonicalize';
import { Waiting } from '../../brush-domain/execution/entity/Waiting.ts';
import { WaitCondition } from '../../brush-domain/execution/valueobject/WaitCondition.ts';
import { WaitingRepository } from '../../brush-infrastructure/outadaptor/repository/waiting.ts';
import { loadBuiltinSkill } from '../../brush-infrastructure/skills/load.ts';
import { createHash } from 'node:crypto';
import { emit } from '../../brush-infrastructure/events/record.js';
import { drainEvents } from '../../brush-infrastructure/events/subscriber.ts';
import { createUnifiedStorage } from '../../brush-infrastructure/persistence/sqlite/storage.ts';
import { tickDeadlines, waitingSubscriber } from '../../brush-engine/common/waiting/index.ts';
import { recommendEmployees } from '../../brush-engine/common/employee-matching/index.ts';
import { invokeReadSkill } from '../../brush-engine/common/skill/index.ts';
import { pauseTask, tickScheduledTasks } from '../../brush-engine/execution/automation/scheduled-tasks.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testRoot } from './paths.js';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { transaction } from '../../brush-infrastructure/persistence/sqlite/transaction.ts';
import { matchEmployees } from '../../brush-engine/common/employee-matching/index.ts';
import { requestDecision, resolveDecision, requestReview, resolveReview, pendingReviews, supersedeReviews } from '../../brush-engine/common/attention/index.ts';
import { registerWait, restoreWait, cancelWait, pendingDeadlines, wake } from '../../brush-engine/common/waiting/index.ts';

test('公共能力只通过各自入口暴露，引擎不依赖应用用例', () => {
  const root = fileURLToPath(new URL('../../brush-engine/',import.meta.url));
  const names = ['context','memory','knowledge','skill','connector','employee-matching','attention','waiting','artifact','authorization-evidence'];
  assert.deepEqual(readdirSync(join(root,'common')).filter(n=>!n.includes('.')).sort(),names.sort());
  for (const name of names) assert.match(readFileSync(join(root,'common',name,'index.ts'),'utf8'),/export /);
  for (const file of readdirSync(resolve(root,'..'),{recursive:true})) {
    if (!/\.[jt]s$/.test(file)) continue;
    const path = join(root,'..',file);
    const source = readFileSync(path,'utf8');
    if (file.startsWith('brush-engine/common/'))
      assert.doesNotMatch(source,/\.(?:prepare|exec)\s*\(|\b(?:INSERT INTO|UPDATE \w+ SET|DELETE FROM|SELECT .+ FROM)\b/i,file);
    if (file.startsWith('brush-domain/'))
      assert.doesNotMatch(source,/brush-(?:infrastructure|engine|adaptor|application|starter)\/|node:(?:sqlite|fs|net)/,file);
    if (file.startsWith('brush-engine/')) assert.doesNotMatch(source,/brush-(application|adaptor|starter)\/|from 'hono'/,file);
    for (const [,spec] of source.matchAll(/(?:from\s+|import\s*\(?\s*)['"](\.[^'"]+)['"]/g)) {
      const target = resolve(dirname(path),spec);
      if (file.startsWith('brush-engine/common/') && target.startsWith(root))
        assert.ok(target.startsWith(root+'common/'),file);
      if (!target.startsWith(root+'common/')) continue;
      const [name,entry] = target.slice((root+'common/').length).split('/');
      if (!file.startsWith('brush-engine/common/'+name+'/')) assert.match(entry ?? '',/^index(\.ts)?$/,file);
    }
  }
});

test('事件超过一批时保留顺序，同一批次新增的后续事件不会被跨过',t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const storage=createUnifiedStorage(db);
  transaction(db,()=>{
    for (let i=0;i<101;i++) emit(db,'context.acquired',String(i),'batch',{revision:1});
  });
  const subscriber={id:'batch@1',types:['context.acquired','goal.assessed'],consume(database,event){
    if(event.subject_id==='100') emit(database,'goal.assessed','follow','batch',{revision:1});
  }};
  assert.equal(drainEvents(storage,subscriber),100);
  assert.equal(drainEvents(storage,subscriber),1);
  assert.equal(drainEvents(storage,subscriber),1);
  assert.equal(drainEvents(storage,subscriber),0);
});

test('到期扫描不抢占其他调度器的任务',t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  transaction(db,()=>{
    registerWait(db,{key:'custom:1',subject:'a',revision:1,dueAt:10});
    registerWait(db,{key:'global:1',subject:'b',revision:1,dueAt:10});
  });
  assert.equal(tickDeadlines(db,10,['custom:']),1);
  assert.deepEqual(pendingDeadlines(db,10).map(w=>w.key),['custom:1']);
});

test('定时等待数据库重开后仍生效，拒绝提前、过期版本和重复领取', t => {
  const dir = mkdtempSync(join(testRoot,'common-wait-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const path = join(dir,'wait.sqlite');
  const wait = {key:'timer:one',subject:'item',revision:2,dueAt:50};
  const first = openDatabase(path);
  try {
    assert.throws(()=>registerWait(first,wait),/事务/);
    transaction(first,()=>assert.ok(registerWait(first,wait)));
  } finally { first.close(); }
  const db = openDatabase(path);
  t.after(()=>db.close());
  const input = {...wait,receipt:'tick'};
  assert.deepEqual(pendingDeadlines(db,49),[]);
  assert.deepEqual(pendingDeadlines(db,50),[wait]);
  transaction(db,()=>{
    assert.equal(wake(db,input,49),false);
    assert.ok(cancelWait(db,wait));
    assert.equal(wake(db,input,50),false);
    assert.deepEqual(pendingDeadlines(db,51),[]);
    assert.ok(restoreWait(db,wait));
    assert.equal(wake(db,{...input,revision:1},50),false);
    assert.equal(wake(db,{...input,subject:'other'},50),false);
    assert.equal(wake(db,input,50),true);
    assert.equal(restoreWait(db,wait),false);
    assert.equal(wake(db,input,51),false);
  });
  assert.deepEqual(pendingDeadlines(db,51),[]);
});

test('同一审批只登记一次，错误事件不能唤醒，续办失败一起回滚', t => {
  const db = openDatabase(':memory:');
  t.after(()=>db.close());
  db.exec("INSERT INTO biz_goal(id,title,owner,version,status) VALUES('g','目标','user',1,'active')");
  const decision = {id:'d',goalId:'g',kind:'authorization',request:{scope:'local'}};
  transaction(db,()=>{
    assert.ok(requestDecision(db,decision));
    assert.equal(requestDecision(db,decision),false);
    assert.equal(wake(db,{key:'decision:d',subject:'g',revision:1,event:'other',receipt:'x'}),false);
  });
  assert.throws(()=>transaction(db,()=>requestDecision(db,{...decision,request:{scope:'other'}})),/其他事项/);
  assert.throws(()=>transaction(db,()=>resolveDecision(db,'d',1,'other',{})),/不属于/);
  const answer = ()=>resolveDecision(db,'d',1,'user',{choice:'ok'});
  assert.throws(()=>transaction(db,()=>{ answer(); throw Error('续办失败'); }),/续办失败/);
  assert.equal(db.prepare("SELECT status FROM biz_decision WHERE id='d'").get().status,'pending');
  transaction(db,answer);
  assert.throws(()=>transaction(db,answer),/已处理/);
  assert.equal(db.prepare("SELECT status FROM run_operation WHERE operation_key='decision:d'").get().status,'resumed');
});

test('相同验收版本复用，无法改签给其他人或关联错误的快照', t => {
  const db = openDatabase(':memory:');
  t.after(()=>db.close());
  db.exec(`INSERT INTO biz_goal(id,title,owner,version,status) VALUES('g','目标','user',1,'active');
    INSERT INTO biz_submission(channel,id,goal_id,subject_version,manifest_json,created_at) VALUES('snapshot','s','g',1,'{}',1)`);
  const review = {id:'a',goalId:'g',version:1,assignee:'user',now:1,snapshotId:'s'};
  const insert = changes=>transaction(db,()=>requestReview(db,{...review,...changes}));
  assert.equal(insert({}),'a');
  db.exec("UPDATE biz_goal SET status='awaiting_acceptance' WHERE id='g'");
  assert.deepEqual(pendingReviews(db,'other'),[]);
  assert.deepEqual(pendingReviews(db,'user').map(item=>item.id),['a']);
  assert.equal(insert({id:'b'}),'a');
  assert.throws(()=>insert({assignee:'another'}));
  assert.throws(()=>insert({id:'c',version:2}));
  assert.equal(db.prepare("SELECT count(*) n FROM biz_attention WHERE goal_id='g'").get().n,1);
  transaction(db,()=>supersedeReviews(db,{goalId:'g'}));
  assert.deepEqual(pendingReviews(db,'user'),[]);
  assert.equal(db.prepare("SELECT status FROM run_operation WHERE operation_key='review:a'").get().status,'cancelled');
});

test('匹配员工同时校验项目、指定人、工作流和全部技能，禁用时不越权回退', t => {
  const db = openDatabase(':memory:');
  t.after(()=>db.close());
  db.exec(`INSERT INTO biz_project(id,name,purpose,owner,rules_json,created_at,employee_ids)
    VALUES('p','项目','测试','user','{"defaultEmployeeId":"member"}',1,'["member"]');
    INSERT INTO cfg_digital_employee(id,name,responsibility,enabled,skill_ids,workflow_version_ids)
      VALUES('member','员工','测试',1,'["skill"]','["flow"]'),('other','其他','测试',1,'["skill"]','["flow"]');
    INSERT INTO cfg_skill(id,path,name,description,version,scope,sha256,enabled,revision,updated_at)
      VALUES ('skill','/demo','demo','','1','project','hash',1,1,1)`);
  const match = extra=>matchEmployees(db,{projectId:'p',workflow:'flow',requiredSkills:['skill'],...extra}).map(e=>e.id);
  assert.deepEqual(match({}),['member']);
  assert.deepEqual(match({requested:'other'}),[]);
  assert.deepEqual(match({workflow:'unbound'}),[]);
  assert.deepEqual(match({requiredSkills:['skill','missing']}),[]);
  db.exec("UPDATE cfg_skill SET enabled=0 WHERE id='skill'");
  assert.deepEqual(match({}),[]);
  db.exec("UPDATE cfg_digital_employee SET enabled=0 WHERE id='member'");
  assert.deepEqual(match({requiredSkills:[]}),[]);
});

test('自动化重复扫描只产生一个信号，工作流失效时保留待处理结果和下一次排期，暂停后取消等待', t => {
  const db = openDatabase(':memory:');
  t.after(()=>db.close());
  db.exec(`INSERT OR IGNORE INTO cfg_signal_source(id,name,skill_path,external_scope,enabled) VALUES('scheduled-task','定时','','',1);
    INSERT INTO biz_project(id,name,purpose,owner,rules_json,created_at) VALUES('p','项目','测试','user','{}',1);
    INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,content_hash)
      VALUES ('workflow','old',1,'{"id":"old-v1"}','test');
    INSERT INTO cfg_automation(id,title,description,project_id,workflow_version_id,frequency,local_time,timezone,enabled,next_at,created_at)
      VALUES('timer','提醒','定时测试','p','old-v1','daily','08:00','UTC',1,100,1)`);
  tickScheduledTasks(db,100);
  tickScheduledTasks(db,100);
  const signals = db.prepare("SELECT status FROM run_signal WHERE routed_source='scheduled-task'").all();
  assert.deepEqual(signals.map(r=>r.status),['needs_input']);
  const row = db.prepare("SELECT next_at,last_error FROM cfg_automation WHERE id='timer'").get();
  assert.ok(row.last_error && row.next_at>100);
  assert.equal(pendingDeadlines(db,row.next_at).length,1);
  pauseTask(db,'timer');
  assert.equal(pendingDeadlines(db,row.next_at).length,0);
  tickScheduledTasks(db,row.next_at);
  assert.equal(db.prepare("SELECT count(*) n FROM run_signal WHERE routed_source='scheduled-task'").get().n,1);
});

test('验收只能使用当前处理人对相同版本快照的决定，重复验收不再唤醒', t => {
  const db = openDatabase(':memory:');
  t.after(()=>db.close());
  db.exec(`INSERT INTO biz_goal(id,title,owner,version,status) VALUES('g','目标','user',1,'awaiting_acceptance');
    INSERT INTO biz_submission(channel,id,goal_id,subject_version,manifest_json,created_at) VALUES('snapshot','s','g',1,'{}',1);
    INSERT INTO biz_acceptance(id,goal_id,subject_version,verdict,decided_by,reason,decided_at,delivery_snapshot_id)
      VALUES('ok','g',1,'accepted','user','验收',2,'s'),('other','g',1,'accepted','someone','验收',2,'s')`);
  transaction(db,()=>requestReview(db,{id:'a',goalId:'g',version:1,assignee:'user',now:1,snapshotId:'s'}));
  const finish = id=>transaction(db,()=>resolveReview(db,'a',id,2));
  assert.throws(()=>finish('other'));
  finish('ok');
  assert.throws(()=>finish('ok'));
  assert.equal(db.prepare("SELECT json_extract(result_json,'$.receipt') AS receipt_id FROM run_operation WHERE operation_key='review:a'").get().receipt_id,'ok');
});

test('审批事件与原事务共同提交，回滚无事件，重放不重复续办', t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const storage=createUnifiedStorage(db);
  db.exec("INSERT INTO biz_goal(id,title,owner,version,status) VALUES('g','目标','user',1,'active')");
  transaction(db,()=>requestDecision(db,{id:'d',goalId:'g',kind:'authorization',request:{operation:'read'}}));
  const answer=()=>resolveDecision(db,'d',1,'user',{choice:'yes'});
  assert.throws(()=>transaction(db,()=>{answer();throw Error('rollback');}));
  const events=()=>db.prepare("SELECT type FROM log_timeline WHERE stream='domain' ORDER BY sequence").all().map(e=>e.type);
  assert.deepEqual(events(),['decision.requested']);
  transaction(db,answer);
  assert.equal(drainEvents(storage,waitingSubscriber),1);
  assert.equal(drainEvents(storage,waitingSubscriber),0);
  assert.deepEqual(events(),['decision.requested','decision.resolved','waiting.resumed']);
});

test('跨模块事件只唤醒订阅后同对象同版本的等待，消费者失败时游标回滚，到期有且仅有一次',t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const storage=createUnifiedStorage(db);
  const publish=revision=>emit(db,'context.acquired','item','fetch',{revision,receipt:'source'});
  publish(2);
  const wait={key:'read',event:'context.acquired',subject:'item',revision:2};
  transaction(db,()=>{
    registerWait(db,wait);
    registerWait(db,{...wait,key:'timer',dueAt:50,event:undefined});
    publish(1);
  });
  assert.equal(drainEvents(storage,waitingSubscriber),2);
  const resumed=()=>db.prepare("SELECT count(*) n FROM log_timeline WHERE type='waiting.resumed'").get().n;
  assert.equal(resumed(),0);
  publish(2);
  assert.throws(()=>drainEvents(storage,{...waitingSubscriber,consume(database,event){
    waitingSubscriber.consume(database,event);
    throw Error('rollback');
  }}));
  assert.equal(resumed(),0);
  assert.equal(drainEvents(storage,waitingSubscriber),1);
  assert.equal(resumed(),1);
  assert.equal(tickDeadlines(db,49),0);
  assert.equal(tickDeadlines(db,50),1);
  assert.equal(tickDeadlines(db,51),0);
  assert.equal(resumed(),2);
});

test('按职责与技能选择员工，技能实读并核验文件，阻止参数、版本和结果不一致',async t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const path=fileURLToPath(new URL('../../brush-infrastructure/skills/discover-work/SKILL.md',import.meta.url));
  const sha=createHash('sha256').update(readFileSync(path)).digest('hex');
  db.prepare("INSERT INTO cfg_skill(id,path,name,description,version,scope,sha256,enabled,revision,updated_at) VALUES('s',?,'read','','1','project',?,1,1,1)").run(path,sha);
  db.exec(`INSERT INTO cfg_digital_employee(id,name,responsibility,enabled,skill_ids) VALUES
    ('a','甲','设计评审',1,'["s"]'),('b','乙','资料检索',1,'["s"]')`);
  const [pick]=recommendEmployees(db,{requiredSkills:['s']},'资料检索');
  assert.equal(pick.employee.id,'b');
  const binding={employeeId:'b',skill:pick.skills[0],correlation:'test',operation:'read'};
  const adapter={guard:()=>{},validate:p=>p===path,execute:async p=>readFileSync(p,'utf8'),
    verify:value=>createHash('sha256').update(value).digest('hex')===sha};
  await assert.rejects(invokeReadSkill(db,binding,'',adapter),/输入/);
  await assert.rejects(invokeReadSkill(db,binding,path,{...adapter,verify:v=>v.length===0}),/返回结果/);
  const result=await invokeReadSkill(db,binding,path,adapter);
  assert.ok(result.output.length);
  assert.ok(result.receipt.outputHash);
  db.exec("UPDATE cfg_skill SET version='2' WHERE id='s'");
  await assert.rejects(invokeReadSkill(db,binding,path,adapter),/变化/);
  assert.equal(db.prepare("SELECT count(*) n FROM log_timeline WHERE type='skill.completed'").get().n,1);
});

test('基础设施按模块路径加载内置技能并回读名称、版本和正文指纹',()=>{
  for(const name of ['goal-assessment','goal-planning','stage-planning','discover-work']){
    const {content,skill}=loadBuiltinSkill(name);
    const original=readFileSync(new URL('../../brush-infrastructure/skills/'+name+'/SKILL.md',import.meta.url));
    assert.equal(content,original.toString('utf8'));
    assert.equal(skill.name,name);
    assert.match(skill.version,/^\d+\.\d+\.\d+$/);
    assert.equal(skill.sha256,createHash('sha256').update(original).digest('hex'));
  }
});

test('等待领域不依赖数据库，事件与期限二选一，取消后重置事件起点，已续办不可恢复',()=>{
  const identity={key:'check',subject:'delivery',revision:3};
  const event={...identity,event:'review.resolved',receipt:'receipt'};
  assert.throws(()=>new WaitCondition(identity),/不完整/);
  assert.throws(()=>new WaitCondition({...identity,dueAt:-1}),/不完整/);
  const condition=new WaitCondition({...identity,event:event.event,dueAt:100});
  const active=Waiting.register(condition,10);
  assert.equal(active.resume({...event,sequence:10},90),undefined);
  assert.equal(active.resume({...event,revision:2,sequence:11},90),undefined);
  assert.equal(active.resume({...identity,receipt:'clock'},99),undefined);
  assert.equal(active.resume({...identity,receipt:'clock'},100).status,'resumed');
  assert.equal(active.cancel({...identity,subject:'wrong'}),undefined);
  const cancelled=active.cancel(identity);
  assert.equal(cancelled.resume(event,105),undefined);
  assert.throws(()=>cancelled.restore(new WaitCondition({...identity,dueAt:200}),11),/其他条件/);
  const reopened=cancelled.restore(condition,12);
  assert.equal(reopened.resume({...event,sequence:11},95),undefined);
  const finished=reopened.resume({...event,sequence:13},95);
  assert.equal(finished.receipt,'receipt');
  assert.equal(finished.restore(condition,14),undefined);
  assert.equal(finished.resume(event,101),undefined);
});

test('仓储兼容原登记格式，两个读取者只有一次条件更新成功',t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const wait={key:'existing',subject:'order',revision:2,dueAt:100};
  const json=canonicalize(wait);
  db.prepare(`INSERT INTO run_operation(domain,operation_key,request_hash,result_json,created_at,status)
    VALUES('common.wait',?,?,?,1,'waiting')`).run(wait.key,createHash('sha256').update(json).digest('hex'),json);
  const repository=new WaitingRepository(db);
  transaction(db,()=>{
    assert.equal(registerWait(db,wait),false);
    const first=repository.find(wait.key);
    const second=repository.find(wait.key);
    assert.ok(repository.save(first,first.resume({...wait,receipt:'winner'},101)));
    assert.equal(repository.save(second,second.cancel(wait)),false);
    assert.equal(repository.find(wait.key).receipt,'winner');
  });
});

test('等待引擎不得执行 SQL，等待领域不得导入技术实现',()=>{
  const root=fileURLToPath(new URL('../../',import.meta.url));
  const directory=join(root,'brush-engine/common/waiting');
  for(const file of readdirSync(directory,{recursive:true}).filter(f=>/\.[jt]s$/.test(f))){
    assert.doesNotMatch(readFileSync(join(directory,file),'utf8'),/\.(?:prepare|exec)\s*\(|\b(?:INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|SELECT\s+.+\s+FROM)\b/i,file);
  }
  for(const file of ['entity/Waiting.ts','valueobject/WaitCondition.ts']){
    assert.doesNotMatch(readFileSync(join(root,'brush-domain/execution',file),'utf8'),/brush-(?:infrastructure|engine|adaptor|application|starter)|node:sqlite|\.prepare\s*\(/,file);
  }
});
