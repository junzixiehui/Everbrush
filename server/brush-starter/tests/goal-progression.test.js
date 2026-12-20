import { publicTopic } from '../../brush-infrastructure/outadaptor/context/public-research';
import {dailyWindows,extendDaily,assessWindows} from '../../brush-domain/goal/achievement';

test('北京时间每日调度在十点开放，试跑后跨年续期且同日不重复',()=>{
  const start=Date.parse('2027-01-01T10:00:00+08:00');
  const rule={mode:'recurring',ruleKey:'daily',ongoing:true,dailyAt:'10:00',windows:dailyWindows('10:00',start-1,false)};
  assert.equal(assessWindows(rule,[],start-1).current,undefined);
  assert.equal(assessWindows(rule,[],start).current.start,start);
  rule.windows=dailyWindows('10:00',start-16*3600000,true);
  assert.equal(extendDaily(rule,start-1),true);
  assert.equal(rule.windows[1].start,start);
  assert.equal(extendDaily(rule,start),true);
  assert.equal(extendDaily(rule,start),false);
  assert.equal(rule.windows[2].start,start+86400000);
  assert.equal(assessWindows(rule,[{...rule.windows[1],status:'met'}],start+1).current,undefined);
  assert.throws(()=>dailyWindows('25:00',start,false));
});
import { routeProjects } from '../../brush-engine/common/context/index';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { testRoot } from './paths.js';
import { fileURLToPath } from 'node:url';
import { createApplication } from '../../brush-adaptor/api/http';
import assert from 'node:assert/strict';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { createUnifiedStorage } from '../../brush-infrastructure/persistence/sqlite/storage.ts';
import { goalConfigurationService, currentDefinition } from '../../brush-engine/business/goal/configuration.ts';
import { confirmPlan } from '../../brush-engine/business/goal/lifecycle.ts';
import { tickPlans } from '../../brush-engine/business/goal/progression.ts';
import { claimDiagnosis, DiagnosisRunner,reviewDelivery } from '../../brush-engine/execution/diagnosis/diagnosis-runner.js';
import { linkedMaterials } from '../../brush-engine/business/goal/assessment.ts';
import { executionPlan } from '../../brush-engine/business/goal/stage-planning.ts';
import { compilePlan } from '../../brush-domain/goal/plan.ts';
import { recordEvent } from '../../brush-infrastructure/observability/events.js';
import { readGoal } from '../../brush-engine/business/goal/legacy.ts';
import { transaction } from '../../brush-infrastructure/persistence/sqlite/transaction.ts';
import {projectReferences} from '../../brush-engine/common/artifact/index.ts';

test('项目样本按计划次序装入并留存摘要，不允许离开项目目录',()=>{
  const docs=projectReferences(process.cwd(),['README.md','CONTRIBUTING.md']);
  assert.deepEqual(docs.map(doc=>doc.id),['reference-1','reference-2']);
  assert.ok(docs.every(doc=>doc.content.length && doc.sha256.length===64));
  assert.throws(()=>projectReferences(join(process.cwd(),'docs'),['../README.md']),/项目范围/);
});

test('复核退回保留意见，复审成功才交稿，连续失败交人处理',async()=>{
  const drafts=[];
  const write=async (input,round)=>{drafts.push(input);return {recommendation:'交付'+round}};
  const result=await reviewDelivery(write,async (_,round,reports)=>{
    assert.deepEqual(reports,round?['补足证据']:[]);
    return {verdict:round?'pass':'revise',recommendation:'补足证据'};
  });
  assert.match(drafts[1],/补足证据/);
  assert.match(drafts[1],/交付0/);
  assert.equal(result.recommendation,'交付1');
  assert.deepEqual(result.reviewHistory.map(r=>r.verdict),['revise','pass']);
  const blocked=await reviewDelivery(write,async()=>({verdict:'revise',recommendation:'仍需核对'}));
  assert.equal(blocked.reviewHistory.length,3);
  assert.ok(blocked.requiresHumanAcceptance);
  await assert.rejects(reviewDelivery(write,async()=>({verdict:'unknown'})),/复核结果/);
});

test('参考样本限于项目内，复核及复用选择须对应用途',()=>{
  for(const extra of [{references:['../private.md']},{references:['/root.md']},{references:['.env']},
    {priorChoiceWorkId:'wrong'},{reviewSkillId:'check'}]){
    assert.throws(()=>compilePlan({stages:[],intents:[{key:'a',objective:'验证',dependencies:[],criteria:['交付'],...extra}]}));
  }
});

test('阶段规划保留前置依赖、人工选择与交付标准，缺少决定或能力时拒绝启动',()=>{
  const stages=[{name:'核对现状',description:'核对本地项目',completion:'清单可追溯'},
    {name:'输出结论',description:'列明遗漏',completion:'逐项给出依据'}];
  const first={number:1,name:'确定核对范围',description:'选择文档范围',method:'人工确认',dependencies:[],
    instruction:'遵守确认范围',questions:[{question:'核对哪些材料？'}],output:'范围',acceptance:'范围明确'};
  const second={...first,number:2,method:'直接分析',name:'核对引用',dependencies:[1],questions:[]};
  assert.throws(()=>executionPlan(stages,[first],[]),/逐项确认/);
  assert.throws(()=>executionPlan(stages,[{...second,method:'缺少能力'}],[]),/补齐能力/);
  const partial=compilePlan(executionPlan(stages,[{...first,questions:[],method:'文档只读检索'},
    {...second,dependencies:[],method:'缺少能力',reason:'尚无读取能力'},
    {...second,number:3,dependencies:[2],name:'汇总'}],[]));
  assert.deepEqual(partial.evaluate(new Set()).ready.map(i=>i.contextSource),['document']);
  assert.equal(partial.evaluate(new Set(['work1'])).ready.length,0);
  assert.equal(partial.evaluate(new Set(['work1'])).satisfied,false);
  const plan=compilePlan(executionPlan(stages,[first,second],['仅本地文档']));
  const ready=keys=>plan.evaluate(new Set(keys)).ready;
  assert.match(ready([])[0].objective,/仅本地文档/);
  assert.equal(ready([])[0].decision,undefined);
  const picked=executionPlan([{...stages[0],decision:'choose'}, {...stages[1],employeeId:'analyst',skillId:'summarize',decision:'approve'}],[first,second],['仅本地文档']);
  assert.equal(picked.intents[1].decision,'choose');
  assert.equal(picked.intents[2].decision,'approve');
  assert.equal(picked.intents[2].employeeId,'analyst');
  assert.equal(picked.intents[2].skillId,'summarize');
  const docs=executionPlan([{...stages[0],output:'document',decision:'approve',reviewSkillId:'check',references:['README.md']}],[first,second],['仅本地文档']);
  assert.deepEqual(docs.intents[0].references,['README.md']);
  assert.equal(docs.intents[0].reviewSkillId,undefined);
  assert.equal(docs.intents[1].reviewSkillId,'check');
  assert.equal(docs.intents[1].output,'document');
  assert.deepEqual(plan.criteria.get('work1'),['范围明确']);
  assert.ok(plan.criteria.get('work2').includes('清单可追溯'));
  assert.deepEqual(ready([]).map(i=>i.key),['work1']);
  assert.deepEqual(ready(['work1']).map(i=>i.key),['work2']);
  assert.deepEqual(ready(['work1','work2']).map(i=>i.key),['deliver2']);
  assert.deepEqual(plan.criteria.get('deliver2'),['逐项给出依据']);
});

test('失败日志与外层状态写入一起回滚，随后可以重新记录',()=>{
  const db=openDatabase(':memory:');
  try {
    const connection=randomBytes(16).toString('hex');
    db.prepare('INSERT INTO log_connection VALUES (?,?,?,NULL)').run(connection,'goal-progression',Date.now());
    const record=()=>recordEvent(db,connection,null,'goal.check',{},'application');
    const count=()=>db.prepare('SELECT COUNT(*) n FROM log_execution WHERE connection_id=?').get(connection).n;
    assert.throws(()=>transaction(db,()=>{record();assert.equal(count(),1);throw Error('回滚本次核对');}),/回滚本次核对/);
    assert.equal(count(),0);
    transaction(db,record);
    assert.equal(count(),1);
  } finally {db.close();}
});

async function competingClaims(filename) {
  const runner=new URL('../../brush-engine/execution/diagnosis/diagnosis-runner.js',import.meta.url);
  const program=`import {DatabaseSync} from 'node:sqlite';
    import {claimDiagnosis} from ${JSON.stringify(runner.href)};
    const db=new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
    try { console.log(claimDiagnosis(db)?.run_id??''); } finally { db.close(); }`;
  const results=await Promise.all([1,2,3].map(()=>promisify(execFile)(process.execPath,
    ['--import','tsx','--input-type=module','-e',program,filename],{timeout:20000})));
  return results.map(result=>result.stdout.trim()).filter(Boolean);
}

test('确认目标后采用计划，旧版本被替代且三个进程只领取一次实际委派', async () => {
  const directory=mkdtempSync(join(testRoot,'goal-claim-'));
  const filename=join(directory,'everbrush.sqlite');
  const db = openDatabase(filename);
  const server = createApplication({database:db,root:fileURLToPath(new URL('../../../',import.meta.url)),token:randomBytes(32).toString('hex')});
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const command=body=>fetch(origin+'/api/commands/goal',{method:'POST',
      headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const response=await fetch(origin+'/api/commands/add-project-folder',{method:'POST',
      headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({name:'文档核对',path:process.cwd()})});
    const project = await response.json();
    assert.ok(project.id,project.message);
    assert.equal(routeProjects(db,'文档核对')[0].id,project.id);
    assert.deepEqual(routeProjects(db,'   '),[]);
    assert.equal(publicTopic('  行业公开年报  '),'行业公开年报');
    assert.throws(()=>publicTopic('https://localhost/'),/公开主题/);
    assert.throws(()=>publicTopic('内部项目'),/公开主题/);
    const service = goalConfigurationService(createUnifiedStorage(db));
    const readGraph = async id => {
      const response = await fetch(origin+'/api/goals/'+id+'/panorama');
      assert.equal(response.status,200);
      assert.equal(response.headers.get('cache-control'),'no-store');
      const graph = await response.json();
      const ids = new Set(graph.nodes.map(node=>node.id));
      assert.equal(ids.size,graph.nodes.length);
      assert.ok(graph.currentNodeIds.every(key=>ids.has(key)));
      assert.ok(graph.edges.every(edge=>ids.has(edge.from)&&ids.has(edge.to)));
      return graph;
    };
    assert.equal((await fetch(origin+'/api/goals/missing/panorama')).status,404);
    const draft = service.command({action:'create',operationKey:'create-plan-goal',reason:'验证目标模型',input:{
      subjectType:'project',subjectId:project.id,purpose:'delivery',contributingProjectRefs:[],dueAt:null,
      title:'核对项目文档',objective:'确认模型链接有效',includes:'业务文档',excludes:'改动代码',
      deliverable:'核对清单',constraint:'仅核对',criteria:[{required:true,requirement:'模型引用可读',method:'检查链接',evidence:'清单'}]
    }});
    assert.equal((await readGraph(draft.id)).status,'draft');
    const {id} = service.command({action:'confirm',operationKey:'confirm-plan-goal',reason:'确认',
      id:draft.id,expectedRevision:draft.revision});
    const first = await readGraph(id);
    assert.equal(first.status,'not_started');
    assert.deepEqual(first.currentNodeIds,['assessment']);
    assert.deepEqual(first.nodes[1].actions,['assess']);
    assert.deepEqual(linkedMaterials(db,{id,definition:currentDefinition(db,id),detail:readGoal(db,id)}).projects.map(p=>p.id),[project.id]);
    assert.equal((await command({action:'start-plan',id,version:1,draftId:'missing',confirmed:true,expectedPlanVersion:0})).status,409);
    assert.equal((await command({action:'assess',id,version:99})).status,409);
    const lookup={action:'acquire-context',id,version:1,feedback:'查找相关资料'};
    assert.equal((await command({...lookup,source:'https://localhost/'})).status,409);
    assert.equal((await command({...lookup,source:'document'})).status,409);
    assert.equal((await command({...lookup,source:'document',previous:id})).status,409);
    assert.deepEqual(await readGraph(id),first);
    const input = { action:'adopt-plan',id,version:1,confirmed:true,expectedPlanVersion:0,employeeId:'followup',
      reason:'按目标分支验证',rule:{mode:'delivery',ruleKey:'report',windows:[],ongoing:false},
      plan:{ stages:[],intents:[
        {key:'collect',objective:'核对文档链接',criteria:['引用路径'],dependencies:[]},
        {key:'summary',objective:'按引用路径汇总',criteria:['汇总报告'],dependencies:['collect']}
      ]}};
    const adopt = request => transaction(db,()=>confirmPlan(db,request));
    for (const action of ['align-advance','execute','start-review','continue-exploration','reopen-clarification']) {
      assert.equal((await command({action,id,version:1})).status,409);
    }
    tickPlans(db);
    assert.equal(readGoal(db,id).executions.length,0);
    assert.equal((await command({...input,proposalId:'missing'})).status,409);
    for (const change of [{skillId:'not-bound'},{employeeId:'not-assigned'},{workflowId:'not-authorized'},{decision:'skip'}]) {
      const invalid=structuredClone(input);
      Object.assign(invalid.plan.intents[0],change);
      assert.throws(()=>adopt(invalid));
    }
    const replies=await Promise.all([command(input),command(input)]);
    assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
    assert.equal((await replies.find(r=>r.ok).json()).planVersion,1);
    assert.throws(()=>adopt(input), /计划版本/);
    assert.equal(adopt({...input,expectedPlanVersion:1}).planVersion,2);
    assert.equal((await command({action:'pause',id,version:1})).status,200);
    const paused=await readGraph(id);
    assert.equal(paused.status,'paused');
    assert.deepEqual(paused.nodes[0].actions,['resume']);
    assert.equal((await command({action:'assess',id,version:1})).status,409);
    tickPlans(db);
    assert.equal(readGoal(db,id).progression.work.length,0);
    assert.equal((await command({action:'resume',id,version:1})).status,200);
    tickPlans(db);
    tickPlans(db);
    const goal = readGoal(db,id);
    assert.equal(goal.progression.progress,'executing');
    assert.equal(goal.progression.work.length,1);
    assert.equal(goal.progression.work[0].intent_key,'collect');
    assert.equal(goal.executions.length,1);
    assert.equal(goal.executions[0].status,'queued');
    assert.equal((await command({action:'submit',id,version:1})).status,409);
    const responseGoal=await (await fetch(origin+'/api/goals/'+id)).json();
    assert.equal(responseGoal.progression.version,2);
    const graph=await readGraph(id);
    assert.equal(graph.planVersion,2);
    assert.equal(graph.definitionVersion,1);
    assert.deepEqual(graph.currentNodeIds,['run:'+graph.nodes.find(node=>node.kind==='execution').runId]);
    assert.ok(graph.edges.some(edge=>edge.from==='work:collect'&&edge.to==='work:summary'&&edge.kind==='depends'));
    const runs=graph.nodes.filter(node=>node.kind==='execution');
    assert.equal(runs.length,1);
    assert.equal(runs[0].status,'queued');
    assert.equal(runs[0].caseId,goal.executions[0].id);
    const resumed = await (await command({action:'assess',id,version:1})).json();
    assert.equal(resumed.progression.version,2);
    assert.deepEqual(await readGraph(id),graph);
    assert.throws(()=>adopt({...input,expectedPlanVersion:2}),/在途/);
    assert.equal((await command({action:'pause',id,version:1})).status,200);
    assert.equal(claimDiagnosis(db),undefined);
    assert.equal((await command({action:'resume',id,version:1})).status,200);
    assert.deepEqual(await competingClaims(filename),[runs[0].runId]);
    const claimed=db.prepare("SELECT * FROM run_diagnosis WHERE run_id=? AND status='running'").get(runs[0].runId);
    assert.ok(claimed);
    assert.equal(claimDiagnosis(db),undefined);
    const runner=new DiagnosisRunner(db,process.cwd());
    runner.recover();
    runner.failCase(claimed,new Error('恢复后的迟到结果'));
    tickPlans(db);
    const interrupted=await readGraph(id);
    assert.equal(interrupted.status,'blocked');
    assert.equal(interrupted.nodes.find(n=>n.runId===claimed.run_id).status,'unknown');
    assert.equal(claimDiagnosis(db),undefined);
    assert.equal((await command({action:'terminate',id,version:1,reason:'结束隔离验证'})).status,200);
    assert.ok((await readGraph(id)).nodes.some(n=>n.runId===claimed.run_id));
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(),undefined);
  } finally { server.close(); db.close(); rmSync(directory,{recursive:true,force:true}); }
});
