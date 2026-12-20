import test from 'node:test';
import {jobChanged} from '../../brush-infrastructure/events/record.js';
import {supervisionSubscriber} from '../../brush-engine/supervision/subscriber.ts';
import {localWriteRef} from '../../brush-engine/execution/runtime/local-write.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../../brush-infrastructure/persistence/database.js';
import {createUnifiedStorage} from '../../brush-infrastructure/persistence/sqlite/storage.ts';
import {recordChange,issueChanges} from '../../brush-application/usecase/evolution/release.ts';
import {decidePlacement,applyNextPlacement} from '../../brush-engine/evolution/placement.ts';
import {observe} from '../../brush-engine/evolution/inspection.ts';
import {readKnowledgeLibrary} from '../../brush-engine/common/knowledge/index.ts';

test('普通经验独立保存，进化候选显式采纳，发布按复验、批准、启用、观察和回滚分别记录',async()=>{
 const db=openDatabase(':memory:');
 try{
  const storage=createUnifiedStorage(db);
  db.exec(`INSERT INTO log_evolution_occurrence(source_ref,source_id,source_kind,evidence,created_at) VALUES ('c','c','conversation','{}',1);
   INSERT INTO biz_improvement_proposal(id,source_id,kind,project_id,title,content,applicability,verification,status,actor,decided_at,created_at) VALUES ('one','c','experience',NULL,'经验','经验正文','项目','检查','pending',NULL,NULL,1);
   INSERT INTO biz_improvement_proposal(id,source_id,kind,project_id,title,content,applicability,verification,status,actor,decided_at,created_at) VALUES ('two','c','skill',NULL,'技能','改进','项目','检查','pending',NULL,NULL,1);`);
  const candidate=db.prepare("SELECT * FROM biz_improvement_proposal WHERE id='one'").get();
  decidePlacement(db,candidate,{scope:'personal',scopeKind:'global',scopeLabel:'个人',medium:'fragment',location:'notes'},process.cwd());
  await applyNextPlacement(storage,db,process.cwd());
  const saved=db.prepare(`SELECT * FROM (SELECT p.id AS candidate_id,p.decision_actor AS actor,p.decision_json, o.result_json AS receipt_json,json_extract(j.result_json,'$.body') AS artifact_text,j.status,j.reason,p.decision_at AS decided_at FROM biz_improvement_proposal p JOIN run_job j ON j.id='placement:'||p.id LEFT JOIN run_operation o ON o.domain='learning.save' AND o.operation_key=p.id) WHERE candidate_id='one'`).get();
  assert.equal(saved.status,'saved',saved.reason);
  assert.equal(readKnowledgeLibrary(db,'personal')[0].id,'one');
  assert.equal(db.prepare("SELECT count(*) n FROM biz_evolution_issue").get().n,0);
  const issueId=observe(db,{project:'ai-work-os',subject:'skill',category:'skill',title:'升级',owner:'self-evolution',criteria:'复验通过',source:'first',evidence:{}});
  const command=(action,extra={})=>({requestId:randomUUID(),confirmed:true,issueId,proposalId:'two',action,...extra});
  const attach=command('attach');
  recordChange(db,attach);recordChange(db,attach);
  assert.equal(issueChanges(db,issueId).proposals.length,1);
  assert.throws(()=>recordChange(db,command('approve')),/复验/);
  db.exec(`INSERT INTO biz_project(id,name,purpose,owner,rules_json,version,archived_at,created_at) VALUES ('ai-work-os','隔离','目标','local-user','{}',1,NULL,1);
   INSERT INTO biz_work_item(id,project_id,title,purpose,scope,owner,status,created_at) VALUES('work','ai-work-os','改进','修改','evolution','local-user','pending',1);
   UPDATE biz_improvement_proposal SET work_item_id='work',target_id='skill',target_type='skill',evaluation_ref='test-evaluation' WHERE id='two';
   UPDATE biz_evolution_issue SET status='monitoring';`);
  const approve=command('approve',{previousVersion:'v1',version:'v2',scope:'test'});
  const releaseId=recordChange(db,approve).id;
  assert.throws(()=>recordChange(db,command('verify',{releaseId,evidence:'early'})),/状态/);
  recordChange(db,command('activate',{releaseId,evidence:'activation'}));
  recordChange(db,command('verify',{releaseId,evidence:'observation'}));
  recordChange(db,command('rollback',{releaseId,evidence:'reverted'}));
  assert.equal(issueChanges(db,issueId).releases[0].status,'rolled_back');
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(),[]);
 }finally{db.close();}
});

test('恢复只属于原任务尝试，重复通知不重置进度',()=>{
 const db=openDatabase(':memory:');
 try{
  createUnifiedStorage(db);
  db.exec(`INSERT INTO run_execution_input(id,origin,signal_id,snapshot_json,created_at) VALUES('input','module','s','{}',1);
    INSERT INTO run_job(id,input_id,kind,status,request_json,created_at) VALUES('job','input','task','unknown','{}',1);
    INSERT INTO run_attempt(channel,id,job_id,status,started_at) VALUES('task','attempt','job','unknown',1);`);
  db.prepare("UPDATE run_job SET request_json=? WHERE id='job'").run(JSON.stringify({executorRef:localWriteRef}));
  jobChanged(db,db.prepare("SELECT * FROM run_job WHERE id='job'").get());
  const event=db.prepare("SELECT * FROM log_timeline WHERE stream='domain' AND type='task.unknown' AND subject_id='job'").get();
  supervisionSubscriber.consume(db,event);
  assert.equal(db.prepare("SELECT recovery_status FROM run_attempt WHERE id='attempt'").get().recovery_status,'pending');
  db.exec("UPDATE run_attempt SET recovery_status='running' WHERE id='attempt'");
  supervisionSubscriber.consume(db,event);
  assert.equal(db.prepare("SELECT recovery_status FROM run_attempt WHERE id='attempt'").get().recovery_status,'running');
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(),[]);
 }finally{db.close();}
});
