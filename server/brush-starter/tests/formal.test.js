import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../../brush-infrastructure/persistence/database.js';
import {validateModel} from '../../brush-infrastructure/persistence/upgrade.js';
import {writeRows} from '../../brush-infrastructure/outadaptor/repository/changes.js';
import {checkSnapshot} from '../../brush-engine/common/authorization-evidence/index';
import {checkChildren, freezeWorkflow} from '../../brush-engine/execution/workflow/freeze.js';
import {scheduleFeedback} from '../../brush-engine/business/requirement/schedule-feedback.js';

function fresh(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  return db;
}

test('正式库和临时库均拒绝视图和触发器，表结构漂移可检测', t => {
  const db = fresh(t);
  for (const scope of ['', 'TEMP ']) {
    assert.throws(() => db.exec('CREATE '+scope+'VIEW forbidden AS SELECT 1'), /authorized/);
    assert.throws(() => db.exec('CREATE '+scope+'TRIGGER forbidden AFTER INSERT ON sys_setting BEGIN SELECT 1; END'), /authorized/);
  }
  validateModel(db);
  db.exec('CREATE TABLE drift(id INTEGER)');
  assert.throws(() => validateModel(db), /validation failed/);
});

test('原始信号、运行关系、交付快照和证据不可改写', t => {
  const db = fresh(t);
  for (const sql of ['UPDATE run_signal SET content_hash=NULL','UPDATE run_execution SET parent_run_id=NULL',
    'UPDATE biz_attention SET delivery_snapshot_id=NULL','DELETE FROM biz_evidence']) {
    assert.throws(() => db.exec(sql), /authorized/);
  }
});

test('验收缺少对应快照时仅回滚当前命令', t => {
  const db = fresh(t);
  db.exec('BEGIN');
  const before = db.prepare('SELECT * FROM sys_setting').all();
  const change = db.prepare(`INSERT OR REPLACE INTO sys_setting(id,default_model) VALUES(1,'test')
    RETURNING 'missing' delivery_snapshot_id, NULL work_item_id, 'goal' goal_id, 1 subject_version`);
  assert.throws(() => writeRows(db, change, [], checkSnapshot), /matching delivery snapshot/);
  assert.deepEqual(db.prepare('SELECT * FROM sys_setting').all(), before);
  db.exec('COMMIT');
});

test('协作执行需要等待中的父任务，排期回执仅从对应诊断读取', t => {
  const db = fresh(t);
  assert.throws(() => freezeWorkflow(db,{parent_run_id:'missing'}), /父执行/);
  checkChildren(db,{id:'none',status:'running'});
  scheduleFeedback(db,{id:'missing',error:'blocked'});
});
