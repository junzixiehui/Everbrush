import { createHash, randomUUID } from 'node:crypto';
import { operations } from '../../../brush-infrastructure/persistence/operation';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { localProfile } from '../../../../shared/navigation.js';
import type { ProjectConfiguration, ProjectResource } from '../../../../shared/project-configuration';
import { ConfigurationError, object, requireCondition } from '../../../brush-engine/signal/ingress/configuration-validation';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';

function field(value: unknown, label: string, limit = 2000): string {
  requireCondition(typeof value === 'string' && value.trim() && value.length <= limit, `请填写有效的${label}，最多 ${limit} 字。`);
  return value.trim();
}

function resources(value: unknown): ProjectResource[] {
  requireCondition(Array.isArray(value) && value.length <= 20, '最多可关联 20 项资源。');
  const entries = value.map((item): ProjectResource => {
    const resource = object(item);
    const location = field(resource.location, '资源路径', 1000);
    requireCondition(isAbsolute(location), '资源路径必须是已存在的本地绝对路径。');
    const kind = resource.kind;
    requireCondition(kind === 'directory' || kind === 'repository', '请选择有效的资源类型。');
    let canonicalPath: string;
    try {
      canonicalPath = realpathSync(location);
      if (!statSync(canonicalPath).isDirectory()) throw new Error();
      if (kind === 'repository') statSync(join(canonicalPath, '.git'));
    } catch { throw new ConfigurationError(400, 'INVALID_RESOURCE', '无法核验资源。请检查目录是否存在，仓库路径须指向 Git 工作区根目录。'); }
    return { resourceRef: { kind, location: canonicalPath }, purpose: field(resource.purpose, '资源用途'),
      scopeRef: { includes: field(resource.scope, '资源使用范围') } };
  });
  requireCondition(new Set(entries.map(entry => entry.resourceRef.location)).size === entries.length, '同一目录只能关联一次。');
  return entries;
}

function snapshot(row: { snapshot_json?: unknown }): ProjectConfiguration {
  return JSON.parse(row.snapshot_json as string);
}

function writeProject(database: DatabaseSync, command: Record<string, unknown>) {
  const updating = command.action === 'update';
  requireCondition(updating || command.action === 'create', '当前只能保存项目草稿，启用和收束须接通准入及在途事项核验。');
  const input = object(command.input);
  const id = updating ? field(command.id, '项目标识', 80) : randomUUID();
  const previous = database.prepare(`SELECT snapshot_json FROM (SELECT json_extract(snapshot_json,'$.project_id') AS project_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json,json_extract(snapshot_json,'$.actor_ref') AS actor_ref,json_extract(snapshot_json,'$.changed_at') AS changed_at,json_extract(snapshot_json,'$.change_reason') AS change_reason FROM sys_object_version WHERE object_type='project') WHERE project_id=? ORDER BY revision DESC LIMIT 1`).get(id);
  if (updating && !previous) throw new ConfigurationError(404, 'PROJECT_NOT_FOUND', '项目不存在。');
  const existing = previous && snapshot(previous);
  if (existing && existing.revision !== command.expectedRevision) throw new ConfigurationError(409, 'REVISION_CONFLICT', '项目已修改。请重新读取后再编辑。');
  const fields = { name: field(input.name, '项目名称', 80), purpose: field(input.purpose, '业务目的'),
    scopeRef: { includes: field(input.includes, '纳入范围'), excludes: field(input.excludes, '排除范围') },
    resourceBindings: resources(input.resources) };
  if (existing && Object.keys(fields).every(key => JSON.stringify(fields[key as keyof typeof fields]) === JSON.stringify(existing[key as keyof typeof fields]))) return existing;
  const now = Date.now();
  const project: ProjectConfiguration = { ...fields, id, revision: (existing?.revision ?? 0) + 1, status: 'draft',
    ownerRef: { kind: 'user', id: localProfile.mis }, createdAt: existing?.createdAt ?? now, updatedAt: now };
  database.prepare(`WITH input_row(project_id,revision,snapshot_json,actor_ref,changed_at,change_reason) AS (VALUES (?,?,?,?,?,?))
INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,change_reason,content_hash) VALUES('project',(SELECT project_id FROM input_row),(SELECT revision FROM input_row),json_object('project_id',(SELECT project_id FROM input_row),'revision',(SELECT revision FROM input_row),'snapshot_json',(SELECT snapshot_json FROM input_row),'actor_ref',(SELECT actor_ref FROM input_row),'changed_at',(SELECT changed_at FROM input_row),'change_reason',(SELECT change_reason FROM input_row)),(SELECT changed_at FROM input_row),(SELECT actor_ref FROM input_row),(SELECT change_reason FROM input_row),everbrush_hash(json_object('project_id',(SELECT project_id FROM input_row),'revision',(SELECT revision FROM input_row),'snapshot_json',(SELECT snapshot_json FROM input_row),'actor_ref',(SELECT actor_ref FROM input_row),'changed_at',(SELECT changed_at FROM input_row),'change_reason',(SELECT change_reason FROM input_row))))`).run(id, project.revision, JSON.stringify(project), localProfile.mis, now, field(command.reason, '修改依据'));
  return project;
}

export function projectConfigurationService(storage: V2Storage) {
  return {
    list: () => storage.withDatabase(database => ({
      ownerRef: { kind: 'user', id: localProfile.mis },
      projects: database.prepare(`SELECT snapshot_json FROM (SELECT json_extract(snapshot_json,'$.project_id') AS project_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json,json_extract(snapshot_json,'$.actor_ref') AS actor_ref,json_extract(snapshot_json,'$.changed_at') AS changed_at,json_extract(snapshot_json,'$.change_reason') AS change_reason FROM sys_object_version WHERE object_type='project') GROUP BY project_id HAVING revision=MAX(revision) ORDER BY changed_at DESC`).all().map(snapshot),
    })),
    history: (id: string) => storage.withDatabase(database => {
      const rows = database.prepare(`SELECT snapshot_json,change_reason,actor_ref FROM (SELECT json_extract(snapshot_json,'$.project_id') AS project_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json,json_extract(snapshot_json,'$.actor_ref') AS actor_ref,json_extract(snapshot_json,'$.changed_at') AS changed_at,json_extract(snapshot_json,'$.change_reason') AS change_reason FROM sys_object_version WHERE object_type='project') WHERE project_id=? ORDER BY revision DESC`).all(id);
      if (!rows.length) throw new ConfigurationError(404, 'PROJECT_NOT_FOUND', '项目不存在。');
      return { revisions: rows.map(row => ({ project: snapshot(row), reason: row.change_reason, actor: row.actor_ref })) };
    }),
    operation: (key: string) => storage.withDatabase(database => {
      const row = operations(database,'project').get(key);
      if (!row) throw new ConfigurationError(404, 'OPERATION_NOT_FOUND', '暂未查到回执，可使用原操作重试。');
      return JSON.parse(String(row.result_json));
    }),
    command: (value: unknown) => storage.withDatabase(database => {
      const command = object(value);
      const operationKey = field(command.operationKey, '操作标识', 80);
      const hash = createHash('sha256').update(JSON.stringify([localProfile.mis, command])).digest('hex');
      database.exec('BEGIN IMMEDIATE');
      try {
        const receipt = operations(database,'project').get(operationKey);
        if (receipt && receipt.request_hash !== hash) throw new ConfigurationError(409, 'OPERATION_CONFLICT', '该操作标识已用于其他请求。');
        const result = receipt ? JSON.parse(String(receipt.result_json)) : { operationKey, project: writeProject(database, command) };
        if (!receipt) operations(database,'project').save(operationKey,hash,result);
        database.exec('COMMIT');
        return result;
      } catch (error) { database.exec('ROLLBACK'); throw error; }
    }),
  };
}
