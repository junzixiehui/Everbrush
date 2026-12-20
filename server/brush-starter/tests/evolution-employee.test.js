import { evolutionWorkspace } from './evolution-fixture.js';
import { testRoot } from '../tests/paths.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { createUnifiedStorage } from '../../brush-infrastructure/persistence/sqlite/storage.ts';
import { registerSkill } from '../../brush-engine/common/skill/index.ts';
import {bindSkill} from '../../brush-infrastructure/outadaptor/repository/skill.ts';
import { evolutionEmployee } from '../../brush-engine/evolution/employee.ts';
import { contractReview, observe } from '../../brush-engine/evolution/inspection.ts';
import { pinEmployee } from '../../brush-engine/evolution/employee.ts';
import { nextStep,replayWindow } from '../../brush-engine/evolution/loop.ts';

test('交付后两次独立复验，证据不足、人工待验或复发不能自动解决',()=>{
  const base={workId:'base',createdAt:1,phase:'implement',executionStatus:'completed',workStatus:'completed'};
  const first={...base,phase:'verify',runId:'one',baseline:'base',finishedAt:10,successfulCommands:1,
    result:JSON.stringify({verification:'pass',checks:['核对输出'],evidenceIds:['delegation-input']})};
  const now=10+replayWindow;
  const second={...first,runId:'two',repeat:1,createdAt:now};
  assert.equal(nextStep([base],0,5),'verify');
  assert.equal(nextStep([first,base],0,15),'monitoring');
  assert.equal(nextStep([first,base],0,now),'repeat');
  assert.equal(nextStep([second,first,base],0,now),'resolved');
  assert.equal(nextStep([{...second,successfulCommands:0},first,base],0,now),'improving');
  const failed={...first,result:JSON.stringify({verification:'fail'})};
  const missing={...first,result:JSON.stringify({verification:'insufficient'})};
  assert.equal(nextStep([missing,base],0,now),'supplement');
  assert.equal(nextStep([{...missing,supplement:1},base],0,now),'improving');
  assert.equal(nextStep([failed,base],0,now),'repair');
  assert.equal(nextStep([failed,{...base,repairOf:'one'}],0,now),'improving');
  assert.equal(nextStep([second,first,base],2,now),'improving');
  assert.equal(nextStep([second,first,{...base,workStatus:'awaiting_acceptance'}],0,now),'monitoring');
  for(const invalid of [{runId:'one'},{result:'{}'},{baseline:'wrong'},{createdAt:11},{executionStatus:'failed'}])
    assert.equal(nextStep([{...second,...invalid},first,base],0,now),'improving');
});

test('能力进化员工按版本装配主 Agent、角色和技能，禁用后不能绕过绑定', () => {
  const dir = mkdtempSync(resolve(testRoot + '/evo-test-'));
  const legacyFilename = resolve(dir, 'legacy.sqlite');
  const db = openDatabase(legacyFilename);
  const storage = createUnifiedStorage(db);
  try {
    const names = db.prepare("SELECT name FROM cfg_digital_employee WHERE retired_at IS NULL AND id IN ('work-manager','content-operations','self-evolution') ORDER BY id").all();
    assert.deepEqual(names.map(row => row.name), ['内容运营员工', '能力进化员工', '员工总管']);
    const root = evolutionWorkspace(dir);
    registerSkill(storage,{id:'product-evolution',path:'fixtures/product-evolution/SKILL.md',scope:'project'},root);
    bindSkill(db,'self-evolution','product-evolution');
    const employee = evolutionEmployee(db, root, storage);
    pinEmployee(storage,employee);
    assert.equal(employee.capabilitySpecs.length,18);
    assert.equal(evolutionEmployee(db,root,storage).revision,employee.revision);
    bindSkill(db,'product-evolution','product-evolution');
    const product = evolutionEmployee(db,root,storage,'product-evolution');
    assert.equal(product.capabilitySpecs.length,15);
    assert.deepEqual(product.workflowRefs,['product-evolution-v1']);
    const step = key => ({key,status:'recorded',sources:['source']});
    const history = {projectId:'sample',requirementId:'r1',capturedAt:1,steps:[step('develop'),step('model')]};
    assert.equal(contractReview({...history,steps:[step('model'),step('develop')]}),undefined);
    assert.equal(contractReview({...history,steps:[step('develop')]}),undefined);
    const finding = contractReview(history);
    storage.withDatabase(v2 => {
      const id = observe(v2,finding);
      assert.equal(observe(v2,finding),id);
      assert.throws(()=>observe(v2,{...finding,evidence:{changed:true}}),/变化/);
      assert.equal(v2.prepare("SELECT count(*) n FROM log_evolution_occurrence").get().n,1);
      v2.prepare("UPDATE biz_evolution_issue SET status='resolved' WHERE id=?").run(id);
      observe(v2,finding);
      assert.equal(v2.prepare("SELECT status FROM biz_evolution_issue").get().status,'resolved');
      observe(v2,{...finding,source:'new'});
      assert.equal(v2.prepare("SELECT status FROM biz_evolution_issue").get().status,'recurred');
      assert.notEqual(observe(v2,{...finding,project:'another'}),id);
    });
    assert.ok(employee.workflowRefs.includes('self-evolution-v1'));
    assert.ok(db.prepare(`SELECT 1 FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') WHERE id=?`).get(employee.primaryAgentRef));
    assert.match(employee.instructionRef.instructions, /页面改动/);
    assert.deepEqual(employee.projectRefs, []); // 新库尚未登记任何项目，不能默认跨项目授权。
    storage.withDatabase(v2 => v2.exec("UPDATE cfg_skill SET enabled=0 WHERE id='product-evolution'"));
    assert.throws(() => evolutionEmployee(db, root, storage), /禁用/);
  } finally {
    storage.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
