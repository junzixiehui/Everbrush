import test from 'node:test';
import assert from 'node:assert/strict';
import { majorStages, stageSchema } from '../../../shared/work-stage.ts';
import { exitCriteria, gateSchema, nextMajor, readyForDevelopment } from '../../brush-engine/execution/acceptance/stage-gate.ts';

test('十个阶段仅可原地补充或进入紧邻阶段，最后阶段不得回绕',()=>{
  const path = ['需求探索','需求澄清','需求 Spec','方案设计','研发准备','需求开发','需求联调','需求测试','需求验收','部署与验证'];
  assert.deepEqual(majorStages,path);
  for (const [index,major] of path.entries()) {
    assert.equal(nextMajor(major,false),major);
    assert.equal(nextMajor(major,true),path[index+1] ?? null);
    assert.deepEqual(stageSchema([major]).properties.major.enum,[major]);
    assert.deepEqual(gateSchema(major).properties.quotes.required,exitCriteria[major]);
    assert.ok(exitCriteria[major].length>=3);
  }
  assert.throws(()=>nextMajor('未登记阶段',true));
  assert.equal(readyForDevelopment([]),false);
  assert.equal(readyForDevelopment(undefined),false);
});
