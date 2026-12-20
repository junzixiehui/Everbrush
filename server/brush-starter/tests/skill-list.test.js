import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { testRoot } from './paths.js';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { hashText } from '../../brush-infrastructure/observability/events.js';
import { collectMapSkill, readSkillMap, syncedDocument } from '../../brush-application/usecase/skill/skill-map.ts';
import { removeFromSkillList, reviewCapability, writeToolboxInventory } from '../../brush-application/usecase/toolbox/toolbox.ts';
import { skillList } from '../../brush-application/usecase/toolbox/relations.ts';
import { bindSkill } from '../../brush-infrastructure/outadaptor/repository/skill.ts';

test('收录与登记一并生效，重复收录保留员工、Agent 和工作流关系，失败时回滚', t => {
  const root = realpathSync(mkdtempSync(testRoot + '/skill-list-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const skill = {name:'skill-test',path:root+'/SKILL.md',description:'测试',domain:'通用领域',enabled:true,installScopes:['project']};
  skill.id = hashText(skill.path);
  writeFileSync(skill.path,'---\nname: skill-test\ndescription: 测试\n---\n');
  db.prepare('INSERT INTO cfg_skill(id,name,canonical_path,discovery_id) VALUES (?,?,?,?)')
    .run('local:'+skill.id,skill.name,skill.path,skill.id);
  const result = collectMapSkill(db,skill,root);
  bindSkill(db,'office',skill.name);
  db.prepare(`UPDATE sys_object_version SET snapshot_json=json_set(snapshot_json,'$.skills_json','["skill-test"]')
    WHERE object_type='agent' AND json_extract(snapshot_json,'$.id')='eng-requirements-v1'`).run();
  assert.deepEqual(collectMapSkill(db,skill,root),result);
  const [entry] = skillList(db).filter(item => item.review);
  assert.equal(entry.registration.id,skill.name);
  assert.ok(entry.relations.employees.includes(db.prepare("SELECT name FROM cfg_digital_employee WHERE id='office'").get().name));
  assert.ok(entry.relations.agents.length && entry.relations.workflows.length);
  assert.equal(db.prepare('SELECT revision FROM cfg_skill WHERE id=?').get(skill.name).revision,1);
  const otherRoot = realpathSync(mkdtempSync(testRoot + '/skill-list-'));
  t.after(() => rmSync(otherRoot,{recursive:true,force:true}));
  const other = otherRoot+'/SKILL.md';
  writeFileSync(other,'---\nname: skill-test\ndescription: 同名\n---\n');
  assert.throws(()=>collectMapSkill(db,{...skill,path:other,id:hashText(other),toolboxId:result.toolboxId},root));
  assert.equal(db.prepare('SELECT count(*) n FROM cfg_skill WHERE path IS NOT NULL').get().n,1);
  db.prepare("UPDATE cfg_skill SET local_name=?,domain=?,stages_json=? WHERE id=?")
    .run(skill.name,skill.domain,'["执行"]',skill.name);
  db.prepare('INSERT INTO sys_metadata(key,value) VALUES (?,?)').run('skill-map:index',JSON.stringify({entries:[skill],errors:[]}));
  db.prepare('INSERT INTO sys_metadata(key,value) VALUES (?,?)').run('skill-map:document:'+skill.id,JSON.stringify({content:'同步正文'}));
  assert.ok(reviewCapability(db,result.toolboxId,'accepted'));
  assert.ok(removeFromSkillList(db,result.toolboxId));
  writeToolboxInventory(db);
  assert.equal(skillList(db).find(item=>item.id===result.toolboxId).review,undefined);
  assert.equal(readSkillMap(db).skills[0].review,undefined);
  assert.equal(syncedDocument(db,skill.id).content,'同步正文');
  const restored=collectMapSkill(db,readSkillMap(db).skills[0],root);
  assert.equal(restored.review,'accepted');
  assert.deepEqual(skillList(db).find(item=>item.id===result.toolboxId).relations,entry.relations);
  rmSync(skill.path);
  assert.equal(readSkillMap(db).skills[0].name,skill.name);
  assert.equal(syncedDocument(db,skill.id).content,'同步正文');
});
