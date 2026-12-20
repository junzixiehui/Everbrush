import { realpath } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { skillDomains, skillStages, type SkillClassification, type SkillInstallScope, type SkillMapCatalog, type SkillMapEntry } from '../../../../shared/skill-map';
import type { Capability } from '../../../../shared/toolbox';
import { discoverSkillMapInstallations } from './skill-map-discovery';
import { hashText } from '../../../brush-infrastructure/observability/events.js';
import { readToolbox } from '../toolbox/toolbox';
import { classifySkill } from './skill-map-classification';
import { skillAuthorSource } from './skill-map-source';
import type { LocalSkill } from '../../../brush-engine/common/skill/index';
import { registerSkillInTransaction } from '../../../brush-engine/common/skill/index';
import { realpathSync } from 'node:fs';
import { readSkillFile } from './skill-files';

function isProjectSkill(path: string, directories: string[]) {
  return directories.some(directory => {
    const local = relative(directory, path);
    return local && local !== '..' && !local.startsWith('../') && !isAbsolute(local);
  });
}

export async function syncSkillMap(database: DatabaseSync, directories: string[]): Promise<SkillMapCatalog> {
  const { skills, errors } = await discoverSkillMapInstallations(directories);
  const ordered = skills.map(skill => ({ skill, project: skill.scope === 'repo' ||
    !skill.scope && !skill.installation && isProjectSkill(skill.path, directories) }))
    .sort((a, b) => Number(a.project) - Number(b.project)
      || Number(b.skill.enabled) - Number(a.skill.enabled)
      || Number(!!a.skill.installation) - Number(!!b.skill.installation) || a.skill.path.localeCompare(b.skill.path));
  const scanned = await Promise.all(ordered.map(async ({ skill, project }) => {
    try {
      return { canonicalPath: await realpath(skill.path), skill, location: project ? 'project' as const : 'global' as const };
    } catch {
      errors.push({ path: skill.path, message: '无法定位本地技能文件。' });
    }
  }));
  const canonical = new Map<string, { skill: LocalSkill; scopes: Set<SkillInstallScope> }>();
  for (const entry of scanned) {
    if (!entry) continue;
    const known = canonical.get(entry.canonicalPath);
    if (known) known.scopes.add(entry.location);
    else canonical.set(entry.canonicalPath, { skill: entry.skill, scopes: new Set([entry.location]) });
  }
  const toolbox = readToolbox(database);
  const byId = new Map(toolbox.map(item => [item.id, item]));
  const links = database.prepare(`SELECT id, toolbox_id FROM (SELECT discovery_id AS id,canonical_path,local_name AS name,local_description AS description,domain,stages_json,last_seen_at,toolbox_id,classification_json FROM cfg_skill WHERE discovery_id IS NOT NULL) WHERE toolbox_id IS NOT NULL`).all();
  const bySkill = new Map(links.map(row => [row.id, String(row.toolbox_id)]));
  const reviewOrder = { accepted: 2, collected: 1 } as const;
  const toolboxByName = new Map<string, typeof toolbox[number]>();
  for (const item of toolbox) {
    if (item.kind !== '技能') continue;
    const name = item.name.toLowerCase();
    const old = toolboxByName.get(name);
    if (!old || (item.review ? reviewOrder[item.review] : 0) > (old.review ? reviewOrder[old.review] : 0)) {
      toolboxByName.set(name, item);
    }
  }
  const insert = database.prepare(`INSERT INTO cfg_skill
    (id,discovery_id,canonical_path,name,local_name,local_description,domain,stages_json,last_seen_at)
    VALUES ('local:'||?,?,?,?,?,?,?,?,?)`);
  const discover = database.prepare(`UPDATE cfg_skill SET discovery_id=?,canonical_path=?,local_name=?,local_description=?,domain=?,stages_json=?,last_seen_at=? WHERE path=?`);
  const update = database.prepare(`UPDATE cfg_skill SET local_name=?,local_description=?,domain=?,stages_json=?,last_seen_at=? WHERE discovery_id IS NOT NULL AND  discovery_id=?`);
  const known = new Set(database.prepare(`SELECT id FROM (SELECT discovery_id AS id,canonical_path,local_name AS name,local_description AS description,domain,stages_json,last_seen_at,toolbox_id,classification_json FROM cfg_skill WHERE discovery_id IS NOT NULL)`).all().map(row=>row.id));
  const seenAt = Date.now();
  const overrides = new Map(database.prepare(`SELECT skill_name,domain,stages_json FROM (SELECT o.name AS skill_name,json_extract(j.value,'$.domain') AS domain,json_extract(j.value,'$.stages_json') AS stages_json FROM (SELECT discovery_id AS id,canonical_path,local_name AS name,local_description AS description,domain,stages_json,last_seen_at,toolbox_id,classification_json FROM cfg_skill WHERE discovery_id IS NOT NULL) o,json_each(o.classification_json) j WHERE 1)`).all()
    .map(row => [row.skill_name, { domain: row.domain as SkillClassification['domain'], stages: JSON.parse(String(row.stages_json)) as SkillClassification['stages'] }]));
  const indexed = [...canonical].map(([canonicalPath, { skill, scopes }]): { canonicalPath: string; item: SkillMapEntry } => {
    const id = hashText(canonicalPath);
    const match = toolboxByName.get(skill.name.toLowerCase());
    const toolboxId = bySkill.get(id) ?? (match?.registration && match.registration.path !== canonicalPath ? undefined : match?.id);
    const entry = toolboxId ? byId.get(toolboxId) : undefined;
    const defaults = classifySkill(skill.name, skill.description);
    const { domain, stages } = overrides.get(skill.name) ?? defaults;
    const { displayName } = defaults;
    return { canonicalPath, item: { ...skill, id, domain, stages, displayName: displayName ?? entry?.chineseName ?? skill.name, toolboxId,
      installScopes: [...scopes], review: entry?.review, authorSource: '待确认' } };
  });
  const visibleByName = new Map<string, SkillMapEntry>();
  const visibleIds = new Set<string>();
  for (const { item } of indexed) {
    const name = item.name.toLowerCase();
    for (const scope of item.installScopes ?? []) {
      if (visibleByName.has(name + ':' + scope)) continue;
      visibleByName.set(name + ':' + scope, item);
      visibleIds.add(item.id);
    }
  }
  const items = indexed.map(({ item }) => item).filter(item => visibleIds.has(item.id));
  const documents = new Map<string,string>();
  for (const item of items) {
    item.authorSource = await skillAuthorSource(item.path, byId.get(item.toolboxId ?? ''));
    try {
      if (hashText(await realpath(item.path)) !== item.id) throw Error('技能路径已变化');
      documents.set(item.id,JSON.stringify(await readSkillFile(item,'SKILL.md')));
    } catch (error) {
      errors.push({path:item.path,message:(error as Error).message});
    }
  }
  const cache = database.prepare(`INSERT INTO sys_metadata(key,value) VALUES (?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value`);
  database.exec('BEGIN IMMEDIATE');
  try {
    for (const { item, canonicalPath } of indexed) {
      const values = [item.name,item.description,item.domain,JSON.stringify(item.stages),seenAt];
      if (known.has(item.id)) update.run(...values,item.id);
      else if (!discover.run(item.id,canonicalPath,...values,canonicalPath).changes)
        insert.run(item.id,item.id,canonicalPath,item.name,...values);
    }
    for (const [id,document] of documents) cache.run('skill-map:document:'+id,document);
    const entries = items.map(({id,path,displayName,enabled,installation,installScopes,authorSource,toolboxId}) =>
      ({id,path,displayName,enabled,installation,installScopes,authorSource,toolboxId}));
    cache.run('skill-map:index',JSON.stringify({entries,errors}));
    database.prepare(`DELETE FROM sys_metadata WHERE key GLOB 'skill-map:document:*'
      AND key NOT IN (SELECT 'skill-map:document:'||value FROM json_each(?))`).run(JSON.stringify([...documents.keys()]));
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
  return readSkillMap(database);
}

export function readSkillMap(database: DatabaseSync): SkillMapCatalog {
  const stored = database.prepare("SELECT value FROM sys_metadata WHERE key='skill-map:index'").get();
  if (!stored) return {skills:[],errors:[],unmatched:[]};
  const {entries,errors} = JSON.parse(String(stored.value)) as {entries:SkillMapEntry[];errors:SkillMapCatalog['errors']};
  const rows = new Map(database.prepare(`SELECT discovery_id,local_name,local_description,toolbox_id,
    coalesce(json_extract(classification_json,'$[0].domain'),domain) domain,
    coalesce(json_extract(classification_json,'$[0].stages_json'),stages_json) stages
    FROM cfg_skill WHERE discovery_id IS NOT NULL`).all().map(row => [row.discovery_id,row]));
  const toolbox = readToolbox(database);
  const byId = new Map(toolbox.map(item => [item.id,item]));
  const skills = entries.flatMap(entry => {
    const row = rows.get(entry.id);
    if (!row) return [];
    const toolboxId = row.toolbox_id ? String(row.toolbox_id) : entry.toolboxId;
    return [{...entry,toolboxId,review:toolboxId ? byId.get(toolboxId)?.review : undefined,
      name:String(row.local_name),description:String(row.local_description),
      domain:row.domain as SkillMapEntry['domain'],stages:JSON.parse(String(row.stages)) as SkillMapEntry['stages']}];
  }).sort((a,b) => a.displayName.localeCompare(b.displayName,'zh-CN') || a.path.localeCompare(b.path));
  const matched = new Set(skills.map(item => item.toolboxId));
  const names = new Set(skills.map(item => item.name.toLowerCase()));
  return {skills,errors,unmatched:toolbox.filter(item => item.review !== 'accepted' && !matched.has(item.id)
    && (item.kind !== '技能' || !names.has(item.name.toLowerCase())))};
}

export function syncedDocument(database:DatabaseSync,id:string) {
  const row = database.prepare('SELECT value FROM sys_metadata WHERE key=?').get('skill-map:document:'+id);
  return row ? JSON.parse(String(row.value)) as {content:string;markdown:boolean;translatable:boolean} : undefined;
}

export function parseSkillClassification(input: unknown): SkillClassification | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const { domain, stages } = input as Partial<SkillClassification>;
  if (!domain || !skillDomains.includes(domain) || !Array.isArray(stages) || !stages.length
    || stages.length > skillStages.length || !stages.every(stage => skillStages.includes(stage))
    || new Set(stages).size !== stages.length || (stages.length > 1 && stages.includes('阶段待确认'))) return undefined;
  return { domain, stages };
}

export function saveSkillClassification(database: DatabaseSync, name: string, classification: SkillClassification) {
  const stages = JSON.stringify(classification.stages);
  const saved=database.prepare(`UPDATE cfg_skill SET classification_json=json_array(json_object('domain',?,'stages_json',?))
    WHERE discovery_id IS NOT NULL AND local_name=?`).run(classification.domain,stages,name);
  if(!saved.changes)throw Error('技能尚未索引');
  return classification;
}

export function collectMapSkill(database: DatabaseSync, skill: SkillMapEntry, root:string) {
  const toolboxId = skill.toolboxId ?? 'local-skill:' + skill.id;
  const inventory: Capability = { id: toolboxId, name: skill.name, kind: '技能', category: skill.domain,
    description: skill.description, scenario: '本地技能', problem: '见 SKILL.md', usage: [] };
  database.exec('BEGIN IMMEDIATE');
  try {
    const path = realpathSync(skill.path);
    if (hashText(path) !== skill.id) throw Error('技能路径已变化，请刷新后重试。');
    if (!database.prepare('SELECT 1 FROM cfg_skill WHERE path=?').get(path)) {
      const id = /^[a-zA-Z0-9][\w-]{0,100}$/.test(skill.name) &&
        !database.prepare('SELECT 1 FROM cfg_skill WHERE id=?').get(skill.name) ? skill.name : 'skill-' + skill.id;
      registerSkillInTransaction(database, { id, path, scope: skill.installScopes?.[0] ?? 'global', enabled: skill.enabled }, root);
    }
    database.prepare(`INSERT INTO cfg_toolbox_capability(id, inventory_json, review, reviewed_at) VALUES (?,?,'collected',?)
      ON CONFLICT(id) DO UPDATE SET review=coalesce(cfg_toolbox_capability.review,'collected'),
        inventory_json=json_remove(cfg_toolbox_capability.inventory_json,'$.removedFromList'),
        reviewed_at=coalesce(cfg_toolbox_capability.reviewed_at,excluded.reviewed_at)`).run(toolboxId, JSON.stringify(inventory), Date.now());
    const linked = database.prepare(`UPDATE cfg_skill SET toolbox_id=? WHERE path=?
      AND (toolbox_id IS NULL OR toolbox_id=?)
      AND NOT EXISTS (SELECT 1 FROM cfg_skill WHERE toolbox_id=? AND path IS NOT ?)`)
      .run(toolboxId,path,toolboxId,toolboxId,path);
    if (!linked.changes) throw Error('该收录项已关联其他文件，请刷新后确认版本。');
    const review = database.prepare("SELECT review FROM cfg_toolbox_capability WHERE id=?").get(toolboxId)?.review;
    database.exec('COMMIT');
    return { toolboxId, review };
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
