import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:sqlite';
import {readFileSync} from 'node:fs';

const version=12;
const forbiddenDDL=new Set([constants.SQLITE_CREATE_VIEW,constants.SQLITE_CREATE_TEMP_VIEW,
 constants.SQLITE_CREATE_TRIGGER,constants.SQLITE_CREATE_TEMP_TRIGGER]);
const immutable={
 run_signal:new Set(['sequence','id','source_id','source_revision','dedup_key','event_identity','external_revision',
  'content_hash','received_at','snapshot_json','external_event_id','routed_source','payload_ref']),
 run_execution:new Set(['work_item_id','workflow_version_id','parent_run_id','caller_step_id','call_key']),
 biz_acceptance:new Set(['delivery_snapshot_id']),
 biz_attention:new Set(['delivery_snapshot_id']),
 biz_submission:new Set(['work_item_id','subject_version','manifest_json','channel','id'])
};
function authorize(action,table,column){
 if(forbiddenDDL.has(action))return constants.SQLITE_DENY;
 if(action===constants.SQLITE_DELETE && table==='biz_evidence')return constants.SQLITE_DENY;
 if(action===constants.SQLITE_UPDATE && immutable[table]?.has(column))return constants.SQLITE_DENY;
 return constants.SQLITE_OK;
}
const quote = name => '"' + name.replaceAll('"','""') + '"';
function fingerprint(db) {
 const definitions = db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type,name").all();
 return createHash('sha256').update(JSON.stringify(definitions)).digest('hex');
}

function initialize(db) {
 db.exec(readFileSync(new URL('./formal.sql',import.meta.url),'utf8'));
 const defaults=JSON.parse(readFileSync(new URL('./initial.json',import.meta.url),'utf8'));
 for(const [table,rows] of Object.entries(defaults)){
  const keys=Object.keys(rows[0]);
  const save=db.prepare('INSERT INTO '+quote(table)+'('+keys.map(quote)+') VALUES ('+keys.map(()=>'?')+')');
  for(const row of rows) save.run(...keys.map(k=>row[k]));
 }
 db.prepare("INSERT INTO sys_metadata(key,value) VALUES('instance_id',?)").run(randomUUID());
}

function retireProjections(db) {
 db.exec('ALTER TABLE cfg_digital_employee ADD COLUMN retired_at INTEGER');
 // Version 7 retired these identities but kept their original IDs for historical runs.
 const successors = [
  ['development','followup'],['project-coordinator','followup'],['release','followup'],
  ['goal-manager','work-manager'],
  ['c67f9220-c905-464b-8cb9-2efeabaacca8','self-evolution'],['inbox-todo',null]
 ];
 const transfer = db.prepare(`UPDATE cfg_digital_employee SET skill_ids=(
   SELECT json_group_array(DISTINCT skill.value) FROM cfg_digital_employee source,
   json_each(source.skill_ids) skill WHERE source.id IN (?,?)
 ) WHERE id=?`);
 const retire = db.prepare(`UPDATE cfg_digital_employee SET retired_at=unixepoch()*1000,
   enabled=0,skill_ids=CASE WHEN ? THEN '[]' ELSE skill_ids END WHERE id=?`);
 for(const [oldId,newId] of successors){
  const moved=newId ? transfer.run(oldId,newId,newId).changes : 0;
  retire.run(moved,oldId);
 }
 for(const type of ['trigger','view']) {
  for(const {name} of db.prepare('SELECT name FROM sqlite_schema WHERE type=?').all(type))
   db.exec('DROP '+type+' '+quote(name));
 }
}

export function validateModel(db) {
 const record=db.prepare('SELECT * FROM sys_schema_migration ORDER BY version DESC LIMIT 1').get();
 if(record?.version!==version || record.checksum!==fingerprint(db)) throw Error('EverBrush schema validation failed');
 for(const schema of ['main','temp']){
  const forbidden=db.prepare("SELECT name FROM "+schema+".sqlite_schema WHERE type IN ('trigger','view') LIMIT 1").get();
  if(forbidden) throw Error('禁止数据库视图或触发器 '+forbidden.name);
 }
}

export function currentModel(db) {
 db.function('everbrush_hash',value=>createHash('sha256').update(value).digest('hex'));
 db.exec('CREATE TEMP TABLE IF NOT EXISTS sys_translation_cache(cache_key TEXT PRIMARY KEY,content TEXT NOT NULL,accessed_at INTEGER NOT NULL)');
 db.exec('BEGIN IMMEDIATE');
 try {
  const empty=!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").get();
  const last=empty?null:db.prepare('SELECT * FROM sys_schema_migration ORDER BY version DESC LIMIT 1').get();
  if(!empty && last?.checksum!==fingerprint(db))throw Error('EverBrush schema validation failed');
  if(empty || last.version===7 || last.version===8){
   db.exec('PRAGMA defer_foreign_keys=ON');
   if(empty)initialize(db);
   else if(last.version===7) retireProjections(db);
   db.exec(`
    CREATE TABLE biz_goal_context(
     id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, goal_version INTEGER NOT NULL,
     kind TEXT NOT NULL CHECK(kind IN ('background','discussion','document','codex','decision','policy')),
     content TEXT NOT NULL, source TEXT NOT NULL, created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX goal_context_time ON biz_goal_context(goal_id,created_at DESC);
    CREATE TABLE biz_goal_progress(
     id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, goal_version INTEGER NOT NULL,
     occurred_at INTEGER NOT NULL, scenario TEXT NOT NULL, result TEXT NOT NULL,
     output TEXT NOT NULL, source TEXT NOT NULL, created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX goal_progress_time ON biz_goal_progress(goal_id,occurred_at DESC);
   `);
  }
  if(empty || [7,8,9].includes(last.version)){
   db.exec(readFileSync(new URL('./goal-plan.sql',import.meta.url),'utf8'));
  }
  if(empty || [7,8,9,10].includes(last.version)){
   db.exec(`ALTER TABLE biz_goal_context ADD COLUMN extensions_json TEXT
     CHECK(extensions_json IS NULL OR (json_valid(extensions_json) AND json_type(extensions_json)='object'));
     CREATE UNIQUE INDEX goal_assessment_once ON biz_goal_context(goal_id,goal_version,json_extract(extensions_json,'$.type'),json_extract(extensions_json,'$.assessmentId'))
       WHERE json_extract(extensions_json,'$.type') IN ('goal.assessment','goal.answers')`);
  }
  if (!empty && [7,8,9,10,11].includes(last.version)) {
   const keys = db.prepare("PRAGMA index_info('work_external_requirement')").all();
   const columns = db.prepare("PRAGMA table_info('biz_work_item')").all();
   const checkpoint = columns.find(column => column.cid === keys[0]?.cid - 1);
   if (keys.length !== 2 || !keys[0].name.endsWith('_space_id') ||
       !keys[1].name.endsWith('_issue_id') || !checkpoint?.name.endsWith('_json') ||
       columns[checkpoint.cid - 1]?.name !== 'criterion_ids') {
    throw Error('Unexpected external requirement schema');
   }
   db.exec('ALTER TABLE biz_work_item RENAME COLUMN ' + quote(checkpoint.name) + ' TO checkpoints_json');
   db.exec('ALTER TABLE biz_work_item RENAME COLUMN ' + quote(keys[0].name) + ' TO external_space_id');
   db.exec('ALTER TABLE biz_work_item RENAME COLUMN ' + quote(keys[1].name) + ' TO external_issue_id');
   db.prepare("UPDATE sys_object_version SET object_type='issue_observation' WHERE object_type=?")
     .run(keys[0].name.slice(0, -'_space_id'.length) + '_observation');
  }
  if (empty || [7,8,9,10,11].includes(last.version)) {
   if(db.prepare('PRAGMA foreign_key_check').get()||db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')
    throw Error('EverBrush schema validation failed after migration');
   db.prepare('INSERT INTO sys_schema_migration VALUES (?,?,?)').run(version,fingerprint(db),Date.now());
  }
  validateModel(db);
  db.exec('COMMIT');
  db.setAuthorizer(authorize);
 }catch(error){db.exec('ROLLBACK');throw error;}
}
