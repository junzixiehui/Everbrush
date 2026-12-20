import { evolutionWorkspace } from './evolution-fixture.js';
import { testRoot } from '../tests/paths.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {bindSkill} from '../../brush-infrastructure/outadaptor/repository/skill.ts';
import {mkdtempSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {Hono} from 'hono';
import {openDatabase} from '../../brush-infrastructure/persistence/database.js';
import {createUnifiedStorage} from '../../brush-infrastructure/persistence/sqlite/storage.ts';
import {registerSkill} from '../../brush-engine/common/skill/index.ts';
import {previewEvolution,confirmEvolution,discussEvolution,decideEvolution,authorizeEvolution,registerEvolutionWorkbench} from '../../brush-adaptor/api/evolution/workbench.ts';
import {observe} from '../../brush-engine/evolution/inspection.ts';

test('隔离实际SQLite：预览、确认、统一调度、讨论、决定、幂等及重开回读',async()=>{
  const dir=mkdtempSync(resolve(testRoot + '/workbench-test-'));
  const filename=resolve(dir,'unified.sqlite');
  let db=openDatabase(filename),storage=createUnifiedStorage(db);
  const root=evolutionWorkspace(dir);
  try{
    db.prepare(`INSERT INTO biz_project(id,name,purpose,owner,rules_json,version,archived_at,created_at) VALUES (?,?,?,?,?,1,NULL,?)`).run('ai-work-os','隔离进化验证','验证命令闭环','local-user','{}',Date.now());
    db.prepare("INSERT INTO biz_resource(id,kind,canonical_uri,local_path,created_at) VALUES (?,?,?,?,?)").run('local','directory','隔离项目',root,Date.now());
    db.prepare(`WITH input_row(project_id,resource_id,purpose,allowed_actions_json) AS (VALUES (?,?,?,?))
UPDATE biz_resource SET project_id=(SELECT project_id FROM input_row),purpose=(SELECT purpose FROM input_row),allowed_actions_json=(SELECT allowed_actions_json FROM input_row) WHERE id=(SELECT resource_id FROM input_row)`).run('ai-work-os','local','验证','[]');
    for(const owner of ['self-evolution','product-evolution'])db.prepare(`WITH input_row(project_id,employee_id) AS (VALUES (?,?))
UPDATE biz_project SET employee_ids=json_insert(employee_ids,'$[#]',(SELECT employee_id FROM input_row)) WHERE id=(SELECT project_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) WHERE project_id IS (SELECT project_id FROM input_row) AND employee_id IS (SELECT employee_id FROM input_row))`).run('ai-work-os',owner);
    registerSkill(storage,{id:'product-evolution',path:'fixtures/product-evolution/SKILL.md',scope:'project'},root);
    storage.withDatabase(db=>{for(const owner of ['self-evolution','product-evolution'])bindSkill(db,owner,'product-evolution');});
    const preview=previewEvolution(db,storage,{requestId:randomUUID(),request:'产品进化员工：核对进化工作台隔离验收'});
    assert.equal(preview.owner,'product-evolution');assert.equal(db.prepare(`SELECT count(*) n FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL)`).get().n,0);
    const input={requestId:randomUUID(),previewId:preview.id,owner:preview.owner};
    const created=confirmEvolution(db,storage,root,input);
    assert.deepEqual(confirmEvolution(db,storage,root,input),created);
    // Reproduce a crash after legacy queue commit but before V2 action receipt commit.
    storage.withDatabase(v2=>v2.prepare("DELETE FROM log_timeline WHERE stream='evolution.action' AND correlation_id=?").run(input.requestId));
    assert.deepEqual(confirmEvolution(db,storage,root,input),created);
    assert.equal(db.prepare(`SELECT count(*) n FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL)`).get().n,1);
    const run=db.prepare(`SELECT r.*,a.employee_id FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r JOIN biz_assignment a ON a.id=r.assignment_id WHERE r.work_item_id=?`).get(created.workId);
    assert.equal(run.employee_id,'product-evolution');assert.equal(run.status,'queued');
    const manifest=JSON.parse(db.prepare("SELECT manifest_json FROM run_context_snapshot WHERE id=?").get(run.context_snapshot_id).manifest_json);
    assert.equal(manifest.evolutionTask.phase,'analyze');assert.match(manifest.description,/讨论不授予/);
    assert.throws(()=>confirmEvolution(db,storage,root,{...input,owner:'self-evolution'}),/标识/);
    // Complete only the local queue lifecycle; no Agent worker or model is launched.
    db.prepare("UPDATE run_diagnosis SET status='completed' WHERE id=?").run(created.workId);
    db.prepare("UPDATE biz_work_item SET status='completed' WHERE id=?").run(created.workId);
    const message={requestId:randomUUID(),issueId:created.issueId,message:'先等待客户访谈后再复盘；只讨论，不实施'};
    const discussed=discussEvolution(db,storage,root,message);
    assert.deepEqual(discussEvolution(db,storage,root,message),discussed);
    const decide={requestId:randomUUID(),issueId:created.issueId,messageId:message.requestId,direction:'defer',reason:message.message};
    assert.throws(()=>decideEvolution(db,storage,root,decide),/真实完成回复/);
    // Isolated persisted delivery sample; no model invocation is claimed by this test.
    db.prepare("UPDATE run_diagnosis SET status='completed',result_json=? WHERE id=?").run(JSON.stringify({summary:'隔离回复样本：先核对输入及验收，不实施'}),discussed.workId);
    db.prepare("UPDATE biz_work_item SET status='completed' WHERE id=?").run(discussed.workId);
    decideEvolution(db,storage,root,decide);decideEvolution(db,storage,root,decide);
    assert.throws(()=>decideEvolution(db,storage,root,{...decide,requestId:randomUUID(),reason:'修改但未发送'}),/重新发送/);
    assert.equal(storage.withDatabase(v2=>v2.prepare("SELECT count(*) n FROM log_timeline WHERE stream='evolution.action' AND type='decision'").get().n),1);
    const duplicate=previewEvolution(db,storage,{requestId:randomUUID(),request:preview.request});
    assert.equal(duplicate.matches[0].id,created.issueId);
    assert.throws(()=>confirmEvolution(db,storage,root,{requestId:randomUUID(),previewId:duplicate.id,owner:preview.owner}),/重复/);
    const continued=confirmEvolution(db,storage,root,{requestId:randomUUID(),previewId:duplicate.id,owner:preview.owner,existingIssueId:created.issueId});
    assert.equal(continued.issueId,created.issueId);assert.equal(continued.workId,discussed.workId);
    assert.deepEqual(confirmEvolution(db,storage,root,{...input,requestId:randomUUID()}),created);
    assert.throws(()=>confirmEvolution(db,storage,root,{...input,requestId:randomUUID(),owner:'self-evolution'}),/重新预览/);
    const planInput={...decide,requestId:randomUUID(),direction:'proceed'};
    const plan=decideEvolution(db,storage,root,planInput);
    assert.deepEqual(decideEvolution(db,storage,root,planInput),plan);
    storage.withDatabase(v2=>v2.prepare("DELETE FROM log_timeline WHERE stream='evolution.action' AND correlation_id=?").run(planInput.requestId));
    assert.deepEqual(decideEvolution(db,storage,root,planInput),plan);
    assert.deepEqual(decideEvolution(db,storage,root,{...planInput,requestId:randomUUID()}),plan);
    const planning=db.prepare(`SELECT purpose FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) WHERE id=?`).get(plan.workId).purpose;
    assert.match(planning,/只读规划/);assert.match(planning,/隔离回复样本/);
    db.prepare("UPDATE run_diagnosis SET status='completed' WHERE id=?").run(plan.workId);
    db.prepare("UPDATE biz_work_item SET status='completed' WHERE id=?").run(plan.workId);
    storage.withDatabase(v2=>observe(v2,{project:'other',subject:'read-only',category:'workflow',title:'其他项目契约核查',owner:'self-evolution',source:'test',evidence:{},criteria:'只读'}));
    const foreign=storage.withDatabase(v2=>v2.prepare("SELECT id FROM biz_evolution_issue WHERE project_id='other'").get().id);
    assert.throws(()=>discussEvolution(db,storage,root,{...message,requestId:randomUUID(),issueId:foreign}),/跨项目/);
    db.prepare("UPDATE run_diagnosis SET status='completed' WHERE id=?").run(discussed.workId);
    db.prepare("UPDATE biz_work_item SET status='completed' WHERE id=?").run(discussed.workId);
    const authorization={requestId:randomUUID(),issueId:created.issueId,approved:true,directive:'仅在隔离目录核对验收材料，不发布'};
    assert.throws(()=>authorizeEvolution(db,storage,root,{...authorization,approved:false}),/显式授权/);
    const authorized=authorizeEvolution(db,storage,root,authorization);
    assert.deepEqual(authorizeEvolution(db,storage,root,authorization),authorized);
    assert.equal(storage.withDatabase(v2=>v2.prepare("SELECT status FROM biz_evolution_issue WHERE id=?").get(created.issueId).status),'improving');
    assert.throws(()=>discussEvolution(db,storage,root,{...message,requestId:randomUUID()}),/改善或复验/);
    storage.close();db.close();db=openDatabase(filename);storage=createUnifiedStorage(db);
    const app=new Hono();registerEvolutionWorkbench(app,db,storage,root);
    const response=await app.request('/api/evolution/workbench');assert.equal(response.status,200);
    const feed=await response.json();assert.equal(feed.issues.find(issue=>issue.id===created.issueId).actions.length,6);
    assert.equal(db.prepare(`SELECT count(*) n FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL)`).get().n,4);
    assert.equal(feed.issues.find(issue=>issue.id===created.issueId).proposals[0].work_item_id,authorized.workId);
    assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name IN ('run_improvement_preview','run_improvement_action')").get().n,0);
    assert.equal(storage.withDatabase(v2=>v2.prepare('PRAGMA integrity_check').get().integrity_check),'ok');
  }finally{storage.close();db.close();rmSync(dir,{recursive:true,force:true});}
});
