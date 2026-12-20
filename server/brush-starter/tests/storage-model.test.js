import {receiveSignal} from '../../brush-engine/signal/ingress/legacy.js';
import test from 'node:test';
import {bindMember} from '../../brush-infrastructure/outadaptor/repository/project-member.ts';
import {saveWorkflowConfig} from '../../brush-engine/execution/workflow/configuration.ts';
import assert from 'node:assert/strict';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { createUnifiedStorage } from '../../brush-infrastructure/persistence/sqlite/storage.ts';
import { operations } from '../../brush-infrastructure/persistence/operation.ts';

import {absorbDiscovery,saveSkillVersion,finishSkillDraft} from '../../brush-infrastructure/outadaptor/repository/skill.ts';

test('统一事件仍可续读，需求消息可更新，技能扫描不授权且登记后沿用索引',()=>{
 const db=openDatabase(':memory:');
 try {
  createUnifiedStorage(db);
  db.exec(`INSERT INTO log_timeline(stream,sequence,type,version,subject_id,correlation_id,payload_json,occurred_at) VALUES('domain',NULL,'sample',coalesce(NULL,1),'w','i','{}',1);
   INSERT INTO run_checkpoint(consumer,consumer_id,position) SELECT 'event','test',MAX(sequence) FROM log_timeline WHERE stream='domain';
   INSERT INTO log_timeline(stream,sequence,type,version,subject_id,correlation_id,payload_json,occurred_at) VALUES('domain',NULL,'sample',coalesce(NULL,1),'w','i','{}',2);
   UPDATE run_checkpoint SET position=(SELECT MAX(sequence) FROM log_timeline WHERE stream='domain') WHERE consumer='event' AND consumer_id='test';
   INSERT INTO run_conversation_turn(channel,id,requirement_id,prompt,answer,status,error,created_at) VALUES('requirement','t','r','p',coalesce(NULL,''),'running',NULL,1);
   INSERT INTO log_timeline(stream,legacy_sequence,turn_id,item_id,payload_json,type,occurred_at) VALUES('requirement',NULL,'t','a','{}','requirement.chat.item',(SELECT created_at FROM (SELECT id,requirement_id,prompt,answer,status,error,created_at FROM run_conversation_turn WHERE channel='requirement') WHERE id='t'));
   UPDATE log_timeline SET payload_json='[1]' WHERE stream='requirement' AND  turn_id='t' AND item_id='a';
   INSERT INTO cfg_skill(id,name,discovery_id,canonical_path,local_name,local_description,domain,stages_json,last_seen_at) VALUES ('local:local-id','demo','local-id','/demo','demo','','test','[]',1);`);
  assert.equal(db.prepare("SELECT position FROM run_checkpoint WHERE consumer_id='test'").get().position,db.prepare(`SELECT MAX(sequence) n FROM (SELECT sequence,type,version,subject_id,correlation_id,payload_json,occurred_at FROM log_timeline WHERE stream='domain')`).get().n);
  assert.equal(db.prepare("SELECT payload_json FROM log_timeline WHERE turn_id='t'").get().payload_json,'[1]');
  assert.equal(db.prepare("SELECT id FROM cfg_skill WHERE path='/demo'").get(),undefined);
  db.exec("INSERT INTO cfg_skill(id,path,name,description,version,scope,sha256,enabled,revision,updated_at) VALUES ('registered','/demo','demo','','1','project','hash',1,1,1)");
  absorbDiscovery(db,'registered','/demo');
  assert.equal(db.prepare("SELECT id FROM cfg_skill WHERE discovery_id='local-id'").get().id,'registered');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 } finally {db.close();}
});

test('移除停用的试点规则，同步回执按领域隔离，重开后仍可去重', () => {
  const db=openDatabase(':memory:');
  try {
    createUnifiedStorage(db);
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE name IN ('cfg_routing_rule','run_requirement_sync')").all(),[]);
    assert.equal(db.prepare("SELECT count(*) n FROM pragma_foreign_key_list('run_assessment') WHERE \"table\"='cfg_routing_rule'").get().n,0);
    operations(db,'requirement_sync').save('same','a'.repeat(64),{matched:1});
    operations(db,'requirement').save('same','b'.repeat(64),{id:'local'});
    createUnifiedStorage(db);
    assert.equal(JSON.parse(operations(db,'requirement_sync').get('same').result_json).matched,1);
    assert.equal(JSON.parse(operations(db,'requirement').get('same').result_json).id,'local');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally {db.close();}
});

test('推进计划直接由工作项、决策和审计承载，重复打开不重复写入', () => {
  const db=openDatabase(':memory:');
  try {
    db.exec(`INSERT INTO biz_project(id,name,purpose,owner,rules_json,created_at) VALUES('p3','项目','验证','user','{}',1);
      INSERT INTO biz_goal(id,title,owner,version,status) VALUES('g3','目标','user',1,'active');
      INSERT INTO biz_work_item(id,project_id,title,purpose,scope,owner,status,created_at)
        VALUES('w3','p3','工作','验证','project-coordination','user','active',1);
      UPDATE biz_work_item SET checkpoints_json='[{"id":"a"},{"id":"b","dependencies":[{"predecessorId":"a"}]}]' WHERE id='w3';
      INSERT INTO log_audit(actor,action,target_kind,target_id,detail_json,occurred_at) VALUES ('user','work.observed','work','w3','{}',1);
      INSERT INTO biz_decision(id,work_item_id,kind,request_json,status) VALUES('d','w3','input','{"evidence":{"title":"核对"}}','pending');`);
    createUnifiedStorage(db);
    createUnifiedStorage(db);
    const checkpoints=JSON.parse(db.prepare("SELECT checkpoints_json FROM biz_work_item WHERE id='w3'").get().checkpoints_json);
    assert.equal(checkpoints.find(item=>item.id==='b').dependencies[0].predecessorId,'a');
    assert.equal(db.prepare("SELECT count(*) n FROM log_audit WHERE target_id='w3' AND action='work.observed'").get().n,1);
    assert.equal(db.prepare("SELECT json_extract(request_json,'$.evidence.title') title FROM biz_decision WHERE id='d' AND status='pending'").get().title,'核对');
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE name IN ('biz_coordination_plan','biz_milestone','biz_dependency','log_coordination_observation','biz_coordination_issue','run_coordination_report')").all(),[]);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally {db.close();}
});

test('统一版本按类型隔离，项目绑定去重，工作流删除节点清理连线', () => {
  const db=openDatabase(':memory:');
  try {
    createUnifiedStorage(db);
    db.exec(`INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,change_reason,content_hash) VALUES('goal','same',1,json_object('goal_id','same','revision',1,'snapshot_json','{}'),NULL,NULL,NULL,everbrush_hash(json_object('goal_id','same','revision',1,'snapshot_json','{}')));
      INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,change_reason,content_hash) VALUES('project','same',1,json_object('project_id','same','revision',1,'snapshot_json','{}','actor_ref','user','changed_at',1,'change_reason','init'),1,'user','init',everbrush_hash(json_object('project_id','same','revision',1,'snapshot_json','{}','actor_ref','user','changed_at',1,'change_reason','init')));
      INSERT INTO biz_project(id,name,purpose,owner,rules_json,version,archived_at,created_at) VALUES ('sample','test','test','user','{}',1,NULL,1);
      INSERT INTO cfg_digital_employee(id,name,responsibility,enabled) VALUES ('member','test','test',1);
      UPDATE biz_project SET employee_ids=json_insert(employee_ids,'$[#]','member') WHERE id='sample' AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) WHERE project_id IS 'sample' AND employee_id IS 'member');
      UPDATE biz_project SET employee_ids=json_insert(employee_ids,'$[#]','member') WHERE id='sample' AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) WHERE project_id IS 'sample' AND employee_id IS 'member');
      INSERT INTO cfg_workflow(id,workflow_key,name,objective,description,enabled,input_schema_json,output_schema_json,acceptance_rules_json,created_at,updated_at,revision) VALUES ('flow','flow','test','test','test',1,'{}','{}','[]',1,1,1);
      UPDATE cfg_workflow SET nodes_json='[{"node_key":"a"},{"node_key":"b"}]',edges_json='[{"from_node_key":"a","to_node_key":"b"}]' WHERE id='flow';`);
    saveWorkflowConfig(db,{id:'flow',key:'flow',name:'调整流程',objective:'测试',description:'',enabled:false,employeeIds:[],
      nodes:[{key:'b',name:'b',type:'wait'}],edges:[]});
    assert.equal(db.prepare("SELECT count(*) n FROM sys_object_version WHERE object_id='same' AND length(content_hash)=64").get().n,2);
    assert.throws(()=>db.exec(`INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,change_reason,content_hash) VALUES('goal','same',1,json_object('goal_id','same','revision',1,'snapshot_json','{}'),NULL,NULL,NULL,everbrush_hash(json_object('goal_id','same','revision',1,'snapshot_json','{}')))`),/UNIQUE/);
    assert.equal(db.prepare("SELECT employee_ids FROM biz_project WHERE id='sample'").get().employee_ids,'["member"]');
    assert.throws(()=>bindMember(db,'sample','missing'),/员工/);
    assert.equal(db.prepare("SELECT edges_json FROM cfg_workflow WHERE id='flow'").get().edges_json,'[]');
    bindMember(db,'sample','member',false);
    assert.equal(db.prepare("SELECT employee_ids FROM biz_project WHERE id='sample'").get().employee_ids,'[]');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally { db.close(); }
});

test('统一库跨域幂等、回滚、重新装配与表结构校验', () => {
  const db = openDatabase(':memory:');
  try {
    const initial = createUnifiedStorage(db).readBootstrap();
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    for (const {name} of tables) assert.match(name,/^(cfg|biz|run|log|sys)_(?!v2_)/);
    const hash = 'a'.repeat(64);
    for (const domain of ['goal','project','execution','signal_config','signal_delivery','requirement']) {
      const repo = operations(db,domain);
      repo.save('key',hash,{id:domain});
      assert.throws(()=>repo.save('key',hash,{}),/UNIQUE/);
      repo.save('key',hash,{id:'duplicate'},true);
      assert.equal(JSON.parse(repo.get('key').result_json).id,domain);
    }
    db.exec('BEGIN');
    operations(db,'requirement').removeForRequirement('requirement');
    assert.equal(operations(db,'requirement').get('key'),undefined);
    db.exec('ROLLBACK');
    assert.deepEqual(createUnifiedStorage(db).readBootstrap(),initial);
    assert.equal(db.prepare('SELECT count(*) n FROM run_operation').get().n,6);
    db.exec('ALTER TABLE run_operation ADD COLUMN unexpected TEXT');
    assert.throws(()=>createUnifiedStorage(db),/schema validation/);
  } finally { db.close(); }
});

test('统一库没有数据库视图、触发器或 SQL 重写，草稿与正式技能隔离',()=>{
 const db=openDatabase(':memory:');
 try{
  assert.equal(db.prepare("SELECT 'FROM goals' AS literal FROM sys_setting").get().literal,'FROM goals');
  for(const schema of ['main','temp'])assert.deepEqual(db.prepare("SELECT name FROM "+schema+".sqlite_schema WHERE type IN ('view','trigger')").all(),[]);
  const {signalId}=receiveSignal(db,{messageId:'stored',content:'示例',triggerType:'manual'});
  assert.equal(db.prepare("SELECT source_revision FROM run_signal WHERE id=?").get(signalId).source_revision,1);
  assert.equal(db.prepare("SELECT count(*) n FROM log_timeline WHERE type='signal.received' AND subject_id=?").get(signalId).n,1);
  db.exec(`INSERT INTO log_evolution_occurrence(source_ref,source_id,source_kind,evidence,created_at) VALUES('l','l','execution','{}',1);
    INSERT INTO biz_improvement_proposal(id,source_id,kind,project_id,title,content,applicability,verification,status,actor,decided_at,created_at)
    VALUES ('a','l','skill',NULL,'title','body','scope','check','approved','user',1,1);
    INSERT INTO cfg_skill(id,name,scope_id,owner) VALUES ('draft','demo','project','user');`);
  saveSkillVersion(db,'draft',1,{candidate:'a'});
  finishSkillDraft(db,'a',{location:'location',hash:'hash'});
  assert.equal(db.prepare("SELECT json_extract(snapshot_json,'$.status') AS status FROM sys_object_version WHERE object_type='skill_draft' AND skill_id='draft'").get().status,'draft');
  assert.equal(db.prepare("SELECT 1 FROM cfg_skill WHERE path IS NOT NULL AND id='draft'").get(),undefined);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{db.close()}
});
