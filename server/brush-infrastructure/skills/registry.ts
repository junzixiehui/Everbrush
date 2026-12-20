import {validateRegistration} from '../../brush-domain/employee/service/SkillDependencies';
import {readFileSync, realpathSync, statSync, existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {resolve, basename, relative} from 'node:path';
import { storagePaths } from '../persistence/paths.js';
import {createHash} from 'node:crypto';
import {absorbDiscovery,bindSkill,registeredSkillFields,saveSkillVersion} from '../outadaptor/repository/skill';
import {parse} from 'yaml';
import type { V2Storage } from '../persistence/sqlite/storage';
import type { DatabaseSync } from 'node:sqlite';

function preserveSkillDefinition(root:string,id:string,sha256:string,content:string) {
  const directory=resolve(storagePaths(root).skills,id,sha256);
  mkdirSync(directory,{recursive:true,mode:0o700});
  const path=resolve(directory,'SKILL.md');
  try {writeFileSync(path,content,{flag:'wx',mode:0o600});}
  catch(error) {if((error as NodeJS.ErrnoException).code!=='EEXIST') throw error;}
  if(createHash('sha256').update(readFileSync(path)).digest('hex')!==sha256) throw Error('技能历史定义校验失败。');
  return relative(storagePaths(root).home,path);
}

type Registration = {id:string;path:string;scope:string;enabled?:boolean};
export function registerSkill(storage: V2Storage, input: Registration, root:string) {
  return storage.withDatabase(database => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = registerSkillInTransaction(database,input,root);
      includeRegisteredSkills(database);
      database.exec('COMMIT');
      return row;
    } catch(error) {database.exec('ROLLBACK');throw error;}
  });
}

export function registerSkillInTransaction(database:DatabaseSync,input:Registration,root:string) {
  validateRegistration(input);
  const path=realpathSync(input.path.startsWith('~/') ? resolve(homedir(),input.path.slice(2)) : resolve(root,input.path));
  if(basename(path)!=='SKILL.md' || statSync(path).size>256*1024) throw Error('请选择有效的 SKILL.md 文件。');
  const content=readFileSync(path,'utf8');
  const header=content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if(!header) throw Error('技能缺少 YAML 元信息。');
  const metadata=parse(header[1]);
  if(typeof metadata.name!=='string' || typeof metadata.description!=='string' || !metadata.description.trim()) throw Error('技能名称和描述不能为空。');
  const version=String(metadata.version ?? metadata.metadata?.version ?? metadata.metadata?.['skillhub.version'] ?? 'unversioned');
  const sha256=createHash('sha256').update(content).digest('hex');
  const owner=database.prepare('SELECT id FROM cfg_skill WHERE path=? AND id<>?').get(path,input.id);
  if(owner) throw Error('该文件已登记为 '+owner.id+'，请引用已有技能。');
  const previous=database.prepare(`SELECT ${registeredSkillFields} FROM cfg_skill WHERE path IS NOT NULL AND id=?`).get(input.id);
  const row={id:input.id,path,name:metadata.name,description:metadata.description,version,scope:input.scope,sha256,
  enabled:input.enabled===undefined ? Number(previous?.enabled ?? 1) : Number(input.enabled),revision:Number(previous?.revision ?? 0)+1,updated_at:Date.now()};
  const priorDefinition=previous && database.prepare("SELECT json_extract(snapshot_json,'$.metadata_json') AS metadata_json FROM sys_object_version WHERE object_type='skill' AND object_id=? AND version=?").get(input.id,previous.revision);
  const retainedPath=priorDefinition && JSON.parse(String(priorDefinition.metadata_json)).definitionRef;
  if(previous && previous.path===path && previous.sha256===sha256 && previous.scope===row.scope && previous.enabled===row.enabled && retainedPath && existsSync(resolve(storagePaths(root).home,retainedPath))) return previous;
  const definitionRef=preserveSkillDefinition(root,input.id,sha256,content);
  database.prepare(`INSERT INTO cfg_skill(id,path,name,description,version,scope,sha256,enabled,revision,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    path=excluded.path,name=excluded.name,description=excluded.description,version=excluded.version,scope=excluded.scope,
    sha256=excluded.sha256,enabled=excluded.enabled,revision=excluded.revision,updated_at=excluded.updated_at`).run(...Object.values(row));
  absorbDiscovery(database,row.id,path);
  saveSkillVersion(database,row.id,row.revision,{metadata:JSON.stringify({...row,definitionRef})});
  return row;
}

export function initializeEmployeeSkills(storage:V2Storage,root:string) {
  storage.withDatabase(database => {
    database.exec('BEGIN IMMEDIATE');
    try {
      includeRegisteredSkills(database);
      database.exec('COMMIT');
    } catch(error) {database.exec('ROLLBACK');throw error;}
  });
  const file=resolve(storagePaths(root).capabilities,'employee-skills.yaml');
  if(!existsSync(file)) return;
  const config=parse(readFileSync(file,'utf8'));
  for(const batch of [{id:'employee-skills-initial',skills:config.skills},...(config.batches ?? [])]) {
    if(storage.withDatabase(database=>database.prepare("SELECT 1 FROM sys_metadata m,json_each(m.value) j WHERE m.key='sys_skill_setup' AND j.value=? AND EXISTS(SELECT 1 FROM cfg_skill WHERE path IS NOT NULL)").get(batch.id))) continue;
    installEmployeeSkillBatch(storage,root,batch);
  }
}

function includeRegisteredSkills(database:DatabaseSync) {
  const missing = database.prepare('SELECT id,name,description,domain FROM cfg_skill WHERE path IS NOT NULL AND toolbox_id IS NULL').all();
  for (const row of missing) {
    const existing = database.prepare(`SELECT c.id FROM cfg_toolbox_capability c
      WHERE json_extract(c.inventory_json,'$.kind')='技能'
      AND (c.id=? OR json_extract(c.inventory_json,'$.name')=?)
      AND NOT EXISTS (SELECT 1 FROM cfg_skill s WHERE s.toolbox_id=c.id)
      ORDER BY c.review IS NOT NULL DESC,c.id=? DESC LIMIT 1`).get(row.id!,row.name!,row.id!);
    const id = existing?.id ?? 'registered:' + row.id;
    const item = {id,name:row.name,description:row.description,kind:'技能',category:row.domain ?? '本地技能',
      scenario:'本地技能',problem:'见 SKILL.md',usage:[]};
    database.prepare(`INSERT INTO cfg_toolbox_capability(id,inventory_json,review,reviewed_at)
      VALUES (?,?,'collected',?) ON CONFLICT(id) DO UPDATE SET review='collected',reviewed_at=excluded.reviewed_at
      WHERE cfg_toolbox_capability.review IS NULL`).run(id,JSON.stringify(item),Date.now());
    database.prepare('UPDATE cfg_skill SET toolbox_id=? WHERE id=?').run(id,row.id!);
  }
}

function installEmployeeSkillBatch(storage:V2Storage,root:string,batch:{id:string;skills:{id:string;path:string;scope:string;employees?:string[];dependencies?:string[]}[]}) {
  for(const entry of batch.skills) {
    try {registerSkill(storage,entry,root);} catch(error) {
      if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
    }
  }
  storage.withDatabase(database=>{
    database.exec('BEGIN IMMEDIATE');
    try {
    for(const entry of batch.skills) if(database.prepare('SELECT 1 FROM cfg_skill WHERE path IS NOT NULL AND id=?').get(entry.id)) {
      for(const employee of entry.employees ?? []) bindSkill(database,employee,entry.id);
      for(const dependency of entry.dependencies ?? []) {
        database.prepare(`UPDATE cfg_skill SET dependency_ids=json_insert(dependency_ids,'$[#]',?)
          WHERE id=? AND id<>? AND EXISTS(SELECT 1 FROM cfg_skill WHERE id=? AND path IS NOT NULL)
          AND NOT EXISTS(SELECT 1 FROM json_each(dependency_ids) WHERE value=?)`).run(dependency,entry.id,dependency,dependency,dependency);
      }
    }
    database.prepare(`INSERT INTO sys_metadata(key,value) VALUES ('sys_skill_setup',json_array(?))
      ON CONFLICT(key) DO UPDATE SET value=json_insert(value,'$[#]',?)
      WHERE NOT EXISTS(SELECT 1 FROM json_each(sys_metadata.value) WHERE value=?)`).run(batch.id,batch.id,batch.id);
    database.exec('COMMIT');
    } catch(error) {database.exec('ROLLBACK');throw error;}
  });
}

export function listRegisteredSkills(storage:V2Storage) {
  return storage.withDatabase(database=>({skills:database.prepare(`SELECT ${registeredSkillFields} FROM cfg_skill WHERE path IS NOT NULL ORDER BY scope,name`).all().map(row=>{
    let status=row.enabled ? '可用' : '已禁用';
    if(row.enabled) try {if(createHash('sha256').update(readFileSync(String(row.path))).digest('hex')!==row.sha256) status='待刷新版本';} catch {status='文件不可用';}
    return {...row,status};
  }),
    bindings:database.prepare('SELECT e.id AS employee_id,j.value AS skill_id FROM cfg_digital_employee e,json_each(e.skill_ids) j WHERE e.retired_at IS NULL ORDER BY employee_id,skill_id').all(),
    dependencies:database.prepare('SELECT s.id AS skill_id,j.value AS dependency_id FROM cfg_skill s,json_each(s.dependency_ids) j ORDER BY skill_id,dependency_id').all()}));
}

export function skillGraph(database:DatabaseSync,employeeId:string) {
  const rows=database.prepare(`WITH RECURSIVE available(id) AS (
    SELECT j.value FROM cfg_digital_employee e,json_each(e.skill_ids) j WHERE e.id=? AND e.retired_at IS NULL UNION
    SELECT j.value FROM available JOIN cfg_skill s ON s.id=available.id,json_each(s.dependency_ids) j)
    SELECT ${registeredSkillFields} FROM cfg_skill WHERE path IS NOT NULL AND id IN (SELECT id FROM available) ORDER BY id`).all(employeeId);
  const byId=new Map(rows.map(row=>[String(row.id),row]));
  const edges=database.prepare('SELECT s.id AS skill_id,j.value AS dependency_id FROM cfg_skill s,json_each(s.dependency_ids) j').all();
  const roots=database.prepare('SELECT j.value AS skill_id FROM cfg_digital_employee e,json_each(e.skill_ids) j WHERE e.id=? AND e.retired_at IS NULL').all(employeeId);
  return {rows,roots,edges,byId};
}

export function fileChecksum(row:Record<string,unknown>) {
  let checksum:string;
  try {if(statSync(String(row.path)).size>256*1024) throw Error();checksum=createHash('sha256').update(readFileSync(String(row.path))).digest('hex');} catch {throw Error('技能文件不可读取或超限：'+row.name);}
  return checksum;
}

export function recordOffer(database:DatabaseSync,employeeId:string,invocationId:string,descriptors:unknown[]) {
  database.prepare(`INSERT OR IGNORE INTO run_skill_use(phase,id,employee_id,descriptors_json,created_at) VALUES('offered',?,?,?,?)`).run(invocationId,employeeId,JSON.stringify(descriptors),Date.now());
}

export function hasBinding(db:DatabaseSync,employeeId:string,skillId:string) {
  return db.prepare(`SELECT 1 FROM cfg_digital_employee WHERE id=? AND enabled=1 AND retired_at IS NULL
    AND ? IN (SELECT value FROM json_each(skill_ids))`).get(employeeId,skillId);
}
