import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../../brush-infrastructure/persistence/database.js';
import {createUnifiedStorage} from '../../brush-infrastructure/persistence/sqlite/storage.ts';
import {receiveInput} from '../../brush-infrastructure/outadaptor/repository/execution.ts';
import {applyAssessment} from '../../brush-engine/triage/assessment/assessment.ts';
import {issues,issueSubscriber} from '../../brush-engine/business/issue/index.ts';
import {ExecutionService} from '../../brush-engine/execution/runtime/service.ts';
import {adoptPlan} from '../../brush-engine/execution/orchestration/planner.ts';
import {sealDelivery} from '../../brush-engine/execution/runtime/delivery.ts';
import {workItems} from '../../brush-infrastructure/outadaptor/repository/workitem.ts';
import {drainEvents} from '../../brush-infrastructure/events/subscriber.ts';
import {deliveryManifest} from '../../brush-domain/execution/valueobject/DeliveryManifest.ts';
import {resolveDependencies} from '../../brush-domain/employee/service/SkillDependencies.ts';
import {mergeSources,chooseSources} from '../../brush-domain/execution/service/ContextEvidence.ts';

test('客诉按工作归并，事件重放不重复触发，报告验收不等于客户已收到答复',async t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const storage=createUnifiedStorage(db);
  function assess(id,decision) {
    const input=receiveInput(db,'module',id,{text:'请求核对处理结果'});
    const job=db.prepare("UPDATE run_job SET result_json=? WHERE input_id=? AND kind='assessment' RETURNING *")
      .get(JSON.stringify(decision),input);
    applyAssessment(db,job,decision);
    return input;
  }
  const original={outcome:'create',title:'核对记录',completionCriteria:['有记录'],reason:'用户要求核对',issueKind:'客诉'};
  const input=assess('one',original);
  const work=db.prepare('SELECT id,criteria_json FROM biz_work_item WHERE input_id=?').get(input);
  assert.match(work.criteria_json,/答复草稿/);
  assess('two',{...original,outcome:'link',existingWorkId:work.id});
  assess('three',{...original,issueKind:'',title:'开发客诉检索功能'});
  assert.equal(issues(db).length,1);
  assert.equal(issues(db)[0].signals.length,2);
  assert.equal(issues(db)[0].id,input);
  const service=new ExecutionService(storage,db,process.cwd());
  const planning=db.prepare("SELECT * FROM run_job WHERE input_id=? AND kind='planning'").get(input);
  adoptPlan(db,planning,{summary:'核对并答复',tasks:[{
    key:'check',title:'核对',instruction:'核对回执',effect:'analysis',dependsOn:[],outputRequirement:'给出依据'
  }]});
  // 仅分析结果用固定夹具。封存、退回、处理重复命令与验收均走正式实现。
  const task=db.prepare("SELECT id FROM run_job WHERE input_id=? AND kind='task'").get(input);
  function deliver(version) {
    const result=JSON.stringify({summary:'报告'+version,evidence:['回执'],limitations:[]});
    db.prepare("UPDATE run_job SET status='succeeded',result_json=? WHERE id=?").run(result,task.id);
    db.prepare(`INSERT INTO run_attempt(channel,id,job_id,status,request_json,result_json,started_at,finished_at)
      VALUES('task',?,?,'succeeded','{}',?,?,?)`).run('attempt-'+version,task.id,result,version,version);
    workItems(db).advance(work.id,sealDelivery(db,work.id));
    return service.detail(input).work.revision;
  }
  const request={workId:work.id,jobId:task.id,content:'补充回执',action:'return_delivery',
    expectedRevision:deliver(1),deliveryVersion:1,operationKey:'return-1'};
  await service.command(request);
  assert.equal(service.detail(input).work.status,'running');
  const accept={...request,expectedRevision:deliver(2),action:'accept',operationKey:'accept-2',content:'已核对'};
  await assert.rejects(service.command(accept),/交付版本已变化/);
  accept.deliveryVersion=2;
  assert.deepEqual(await service.command(accept),await service.command(accept));
  assert.equal(service.detail(input).work.status,'completed');
  assert.deepEqual(service.detail(input).deliveries.map(d=>d.status),['accepted','returned']);
  drainEvents(storage,issueSubscriber);
  assert.equal(drainEvents(storage,issueSubscriber),0);
  assert.deepEqual(db.prepare("SELECT type FROM log_timeline WHERE type LIKE 'issue.%' ORDER BY sequence").all().map(r=>r.type),
    ['issue.admitted','issue.review_requested','issue.reopened','issue.review_requested','issue.delivery_accepted']);
});

test('交付快照缺失不展示全部历史产物，技能循环不能成为可用绑定',()=>{
  assert.equal(deliveryManifest('missing',null).includes('a'),false);
  assert.equal(deliveryManifest('v1','{"evidence":[{"artifactId":"a"}]}').includes('b'),false);
  assert.throws(()=>resolveDependencies([{skill_id:'a'}],new Map([['a',{enabled:true,sha256:'x'}]]),
    [{skill_id:'a',dependency_id:'a'}],()=> 'x'),/循环/);
});

test('上下文冲突保留最新版本和冲突提示，拒绝重复选择同一来源',()=>{
  const a={url:'doc',updated:1,hash:'old'},b={...a,updated:2,hash:'new'};
  const merged=mergeSources([{documents:[a]},{documents:[b]}]);
  assert.deepEqual(merged.documents,[b]);
  assert.ok(merged.conflicts.has('doc'));
  assert.throws(()=>chooseSources({choices:[0,0],queries:[],reason:'检索'},[{skill:{id:'one'}}]),/来源/);
});
