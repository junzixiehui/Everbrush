import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {advanceRequirement} from './revision.js';

import { createHash, randomUUID } from 'node:crypto';
import { operations } from '../../../brush-infrastructure/persistence/operation';
import type { DatabaseSync } from 'node:sqlite';
import { localProfile } from '../../../../shared/navigation.js';
import type { GoalConfiguration } from '../../../../shared/goal-configuration';
import type { Requirement, RequirementAcceptance, RequirementDetail, RequirementProject, RequirementWork } from '../../../../shared/requirements';
import { requirementAcceptanceBaseline, requirementDisposition } from '../../../../shared/requirements';
import { ConfigurationError, object, requireCondition } from '../../signal/ingress/configuration-validation';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import { archiveHistoricalRequirements, removeRequirement } from '../../../brush-infrastructure/outadaptor/repository/requirement/lifecycle';
import { isHistoricalRequirement } from '../../../brush-domain/requirement/service/history';

function field(value: unknown, name: string, limit = 200) {
  requireCondition(typeof value === 'string' && value.trim() && value.length <= limit, `${name}必填，最多 ${limit} 个字符。`);
  return value.trim();
}

function readProjects(database: DatabaseSync, legacy: DatabaseSync): RequirementProject[] {
  const projects = new Map<string, RequirementProject>();
  for (const row of legacy.prepare("SELECT id,name,archived_at FROM biz_project WHERE owner=?").all(localProfile.mis)) {
    projects.set(String(row.id), { id: String(row.id), name: String(row.name), active: row.archived_at === null });
  }
  for (const row of database.prepare(`SELECT snapshot_json FROM (SELECT json_extract(snapshot_json,'$.project_id') AS project_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json,json_extract(snapshot_json,'$.actor_ref') AS actor_ref,json_extract(snapshot_json,'$.changed_at') AS changed_at,json_extract(snapshot_json,'$.change_reason') AS change_reason FROM sys_object_version WHERE object_type='project') GROUP BY project_id HAVING revision=MAX(revision)`).all()) {
    const project = JSON.parse(String(row.snapshot_json));
    projects.set(project.id, { id: project.id, name: project.name, active: project.status === 'active' });
  }
  return Array.from(projects.values()).sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
}

function readWork(database: DatabaseSync, legacy: DatabaseSync): RequirementWork[] {
  const imported = database.prepare(`SELECT w.*,json_extract(i.snapshot_json,'$.handover') AS history
    FROM (SELECT id,input_id,title,criteria_json,status,revision,accepted_at,created_at FROM biz_work_item WHERE input_id IS NOT NULL) w JOIN run_execution_input i ON i.id=w.input_id
    WHERE i.origin='connected' AND i.signal_id LIKE 'issue-tracker:%' AND json_type(i.snapshot_json,'$.handover')='object'`).all();
  const legacyWork = legacy.prepare(`SELECT w.id,w.project_id,w.title,w.status,w.version FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w
    JOIN biz_project p ON p.id=w.project_id WHERE p.owner=? ORDER BY w.created_at DESC`).all(localProfile.mis);
  const v2Work = database.prepare(`SELECT w.id,w.input_id,w.title,w.status,w.revision,
    json_extract(j.request_json, '$.target.projectId') AS project_id
    FROM (SELECT id,input_id,title,criteria_json,status,revision,accepted_at,created_at FROM biz_work_item WHERE input_id IS NOT NULL) w JOIN (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) j ON j.work_id=w.id AND j.kind='planning'
    WHERE j.id=(SELECT id FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE work_id=w.id AND kind='planning' ORDER BY created_at DESC,id DESC LIMIT 1)
      AND json_type(j.request_json, '$.target.projectId')='text' ORDER BY w.created_at DESC`).all();
  return [
    ...imported.map(row => {
      const handover = JSON.parse(String(row.history));
      return { id: String(row.id), projectId: handover.projectId, title: String(row.title), status: String(row.status),
        revision: Number(row.revision), handover, href: '/panorama?' + new URLSearchParams({ input: String(row.input_id) }) };
    }),
    ...v2Work.map(row => ({ id: String(row.id), projectId: String(row.project_id), title: String(row.title), status: String(row.status),
      revision: Number(row.revision), href: '/panorama?' + new URLSearchParams({ input: String(row.input_id) }) })),
    ...legacyWork.map(row => ({ id: String(row.id), projectId: String(row.project_id), title: String(row.title), status: String(row.status),
      revision: Number(row.version), href: '/spaces?' + new URLSearchParams({ project: String(row.project_id), work: String(row.id) }) })),
  ];
}

function readRequirements(database: DatabaseSync): Requirement[] {
  return database.prepare('SELECT current_json FROM biz_requirement WHERE current_json IS NOT NULL ORDER BY requirement_id')
    .all().map(row=>JSON.parse(String(row.current_json)));
  return database.prepare(`SELECT snapshot_json FROM (SELECT json_extract(snapshot_json,'$.requirement_id') AS requirement_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json FROM sys_object_version WHERE object_type='requirement') GROUP BY requirement_id
    HAVING revision=MAX(revision) ORDER BY requirement_id`).all().map(row => JSON.parse(String(row.snapshot_json)));
}

function readGoals(database: DatabaseSync) {
  return database.prepare(`SELECT snapshot_json FROM (SELECT json_extract(snapshot_json,'$.goal_id') AS goal_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json FROM sys_object_version WHERE object_type='goal') GROUP BY goal_id HAVING revision=MAX(revision)`).all()
    .map(row => JSON.parse(String(row.snapshot_json)) as GoalConfiguration)
    .filter(goal => goal.subjectType === 'requirement');
}

function readAcceptance(database: DatabaseSync, id: string, version: number): RequirementAcceptance | null {
  const row = database.prepare(`SELECT record_json FROM (SELECT requirement_id,version AS revision,acceptance_json AS record_json FROM sys_object_version WHERE requirement_id IS NOT NULL AND acceptance_json IS NOT NULL)
    WHERE requirement_id=? AND json_extract(record_json, '$.version')=? ORDER BY revision DESC LIMIT 1`).get(id, version);
  return row ? JSON.parse(String(row.record_json)) : null;
}

function detail(database: DatabaseSync, requirement: Requirement, work: RequirementWork[], goals: GoalConfiguration[]): RequirementDetail {
  const workById = new Map(work.map(item => [item.id, item]));
  const source = database.prepare(`SELECT snapshot_json FROM (SELECT space_id,issue_id,requirement_id,source_json AS snapshot_json FROM biz_requirement WHERE space_id IS NOT NULL) WHERE requirement_id=?`).get(requirement.id);
  const issueTracker = source ? JSON.parse(String(source.snapshot_json)) : undefined;
  const lifecycle = database.prepare(`SELECT disposition FROM (SELECT requirement_id,source_key,disposition,recorded_at FROM biz_requirement WHERE disposition IS NOT NULL) WHERE requirement_id=?`).get(requirement.id);
  return { ...requirement, goals: goals.filter(goal => goal.subjectId === requirement.id),
    archived: lifecycle?.disposition === 'archived' || isHistoricalRequirement(issueTracker) || !!issueTracker && requirementDisposition(issueTracker.state) === 'archived',
    work: requirement.workIds.flatMap(id => workById.get(id) ?? []),
    acceptance: readAcceptance(database, requirement.id, requirement.version),
    ...(source && { issueTracker: JSON.parse(String(source.snapshot_json)) }) };
}

function saveRequirement(command: Record<string, unknown>, previous: Requirement | undefined,
  projects: RequirementProject[], work: RequirementWork[], requirements: Requirement[]): Requirement {
  const projectId = field(command.projectId ?? previous?.projectId, '归属项目');
  requireCondition(projects.some(project => project.active && project.id === projectId), '请选择已启用的归属项目。');
  requireCondition(Array.isArray(command.workIds) && command.workIds.length <= 100, '关联事项最多 100 项。');
  const workIds = [...new Set(command.workIds.map(id => field(id, '关联事项')))];
  requireCondition(workIds.every(id => previous?.workIds.includes(id) || work.some(item => item.id === id)), '关联事项不存在或当前不可见。');
  requireCondition(!requirements.some(item => item.id !== previous?.id && item.workIds.some(id => workIds.includes(id))), '所选事项已关联其他需求。');
  const title = field(command.title, '需求名称');
  const scope = field(command.scope, '业务范围', 4000);
  const version = (previous?.version ?? 0) + Number(!previous || previous.title !== title || previous.scope !== scope);
  const workVersions = Object.fromEntries(workIds.map(id => [id, previous?.workVersions[id] ?? version]));
  return { id: previous?.id ?? randomUUID(), projectId, title, scope, workIds, workVersions,
    version, revision: (previous?.revision ?? 0) + 1 };
}

function recordAcceptance(database: DatabaseSync, command: Record<string, unknown>, current: RequirementDetail) {
  const verdict = command.verdict;
  requireCondition(verdict === 'accepted' || verdict === 'returned', '请选择整体验收结论。');
  requireCondition(current.goals.some(goal => goal.status === 'confirmed'), '登记整体验收前，至少需要一个已确认的需求目标。');
  if (verdict === 'accepted') {
    requireCondition(current.goals.every(goal => goal.status === 'confirmed') && current.work.length === current.workIds.length &&
      current.work.every(item => item.status === 'completed'), '通过前请确认全部需求目标，并完成所有关联事项。');
  }
  const acceptance: RequirementAcceptance = { verdict, evidence: field(command.evidence, '验收依据', 4000),
    actor: localProfile.mis, recordedAt: Date.now(), version: current.version, goals: current.goals, work: current.work };
  database.prepare(`WITH input_row(requirement_id,revision,record_json) AS (VALUES (?,?,?))
UPDATE sys_object_version SET acceptance_json=(SELECT record_json FROM input_row) WHERE requirement_id=(SELECT requirement_id FROM input_row) AND version=(SELECT revision FROM input_row) AND acceptance_json IS NULL`).run(current.id, current.revision, JSON.stringify(acceptance));
}

export function requirementService(storage: V2Storage, legacy: DatabaseSync) {
  return {
    list: (view = 'active') => storage.withDatabase(database => {
      archiveHistoricalRequirements(database);
      const work = readWork(database, legacy);
      const goals = readGoals(database);
      return { projects: readProjects(database, legacy), work,
        requirements: readRequirements(database).map(requirement => detail(database, requirement, work, goals))
          .filter(requirement => (!requirement.issueTracker || requirementDisposition(requirement.issueTracker.state) !== 'deleted') &&
            (view === 'all' || Boolean(requirement.archived) === (view === 'archived')))
          .sort((left, right) => (right.issueTracker?.updatedAt ?? 0) - (left.issueTracker?.updatedAt ?? 0) || left.id.localeCompare(right.id)) };
    }),
    command: (value: unknown) => storage.withDatabase(database => {
      archiveHistoricalRequirements(database);
      const command = object(value);
      const operationKey = field(command.operationKey, '操作标识');
      const requestHash = createHash('sha256').update(JSON.stringify([localProfile.mis, command])).digest('hex');
      database.exec('BEGIN IMMEDIATE');
      try {
        const receipt = operations(database,'requirement').get(operationKey);
        if (receipt) {
          if (receipt.request_hash !== requestHash) throw new ConfigurationError(409, 'OPERATION_CONFLICT', '该操作标识已用于其他请求。');
          database.exec('COMMIT');
          return JSON.parse(String(receipt.result_json));
        }
        const result = applyCommand(database, legacy, command);
        operations(database,'requirement').save(operationKey,requestHash,result);
        database.exec('COMMIT');
        return result;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    }),
  };
}

export function applyCommand(database: DatabaseSync, legacy: DatabaseSync, command: Record<string, unknown>) {
  const action = command.action;
  requireCondition(['create', 'update', 'acceptance', 'archive', 'delete'].includes(String(action)), '不支持此需求操作。');
  const requirements = readRequirements(database);
  const previous = action === 'create' ? undefined : requirements.find(item => item.id === command.id);
  if (action !== 'create' && !previous) throw new ConfigurationError(404, 'REQUIREMENT_NOT_FOUND', '需求不存在。');
  if (previous && previous.revision !== command.expectedRevision) throw new ConfigurationError(409, 'REQUIREMENT_CONFLICT', '需求已更新，请重新读取。');
  if (previous && (action === 'archive' || action === 'delete')) return manageRequirement(database, previous, action);
  if (previous) requireCondition(!detail(database, previous, [], []).archived, '需求已归档，不能修改。');
  if (previous && readAcceptance(database, previous.id, previous.version)?.verdict === 'accepted') {
    throw new ConfigurationError(409, 'REQUIREMENT_ACCEPTED', '需求整体验收已通过，当前版本已固定。');
  }
  const work = readWork(database, legacy);
  const goals = readGoals(database);
  if (action === 'acceptance' && previous &&
      command.baseline !== requirementAcceptanceBaseline(detail(database, previous, work, goals))) {
    throw new ConfigurationError(409, 'ACCEPTANCE_BASELINE_CHANGED', '目标或事项已变化，请重新读取后核对验收依据。');
  }
  const requirement = action === 'acceptance' && previous ? { ...previous, revision: previous.revision + 1 }
    : saveRequirement(command, previous, readProjects(database, legacy), work, requirements);
  writeRows(database, database.prepare(`WITH input_row(requirement_id,revision,snapshot_json) AS (VALUES (?,?,?))
INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,change_reason,content_hash) VALUES('requirement',(SELECT requirement_id FROM input_row),(SELECT revision FROM input_row),json_object('requirement_id',(SELECT requirement_id FROM input_row),'revision',(SELECT revision FROM input_row),'snapshot_json',(SELECT snapshot_json FROM input_row)),?,?,NULL,everbrush_hash(json_object('requirement_id',(SELECT requirement_id FROM input_row),'revision',(SELECT revision FROM input_row),'snapshot_json',(SELECT snapshot_json FROM input_row)))) RETURNING *`), [requirement.id, requirement.revision, JSON.stringify(requirement), Date.now(), localProfile.mis], advanceRequirement);
  if (action === 'acceptance') recordAcceptance(database, command, detail(database, requirement, work, goals));
  return detail(database, requirement, work, goals);
}

function manageRequirement(database: DatabaseSync, requirement: Requirement, action: 'archive' | 'delete') {
  requireCondition(!database.prepare(`SELECT 1 FROM (SELECT id,requirement_id,prompt,answer,status,error,created_at FROM run_conversation_turn WHERE channel='requirement') WHERE requirement_id=? AND status='running'`).get(requirement.id), '需求仍在跟进中，请等待当前轮次完成。');
  requireCondition(!database.prepare("SELECT 1 FROM biz_requirement_document WHERE requirement_id=? AND sync_status='syncing'").get(requirement.id), '方案同步结果待核对，请先完成核对。');
  if (action === 'delete') requireCondition(!readGoals(database).some(goal => goal.subjectId === requirement.id) && !requirement.workIds.length,
    '需求关联了目标或事项，请先归档以保留执行依据。');
  const source = database.prepare(`SELECT space_id,issue_id FROM (SELECT space_id,issue_id,requirement_id,source_json AS snapshot_json FROM biz_requirement WHERE space_id IS NOT NULL) WHERE requirement_id=?`).get(requirement.id);
  const disposition = action === 'delete' ? 'deleted' : 'archived';
  if(database.prepare(`SELECT 1 FROM (SELECT requirement_id,source_key,disposition,recorded_at FROM biz_requirement WHERE disposition IS NOT NULL) WHERE requirement_id=?`).get(requirement.id)) {
    database.prepare("UPDATE biz_requirement SET disposition=?,recorded_at=? WHERE disposition IS NOT NULL AND  requirement_id=?").run(disposition,Date.now(),requirement.id);
  } else database.prepare(`INSERT INTO biz_requirement(requirement_id,source_key,disposition,recorded_at)
 VALUES(?,?,?,?)
 ON CONFLICT(requirement_id) DO UPDATE SET source_key=excluded.source_key,disposition=excluded.disposition,
 recorded_at=excluded.recorded_at WHERE disposition IS NULL`)
    .run(requirement.id, source ? source.space_id + ':' + source.issue_id : null, disposition, Date.now());
  if (action === 'delete') removeRequirement(database, requirement.id);
  else writeRows(database, database.prepare(`WITH input_row(requirement_id,revision,snapshot_json) AS (VALUES (?,?,?))
INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,change_reason,content_hash) VALUES('requirement',(SELECT requirement_id FROM input_row),(SELECT revision FROM input_row),json_object('requirement_id',(SELECT requirement_id FROM input_row),'revision',(SELECT revision FROM input_row),'snapshot_json',(SELECT snapshot_json FROM input_row)),NULL,NULL,NULL,everbrush_hash(json_object('requirement_id',(SELECT requirement_id FROM input_row),'revision',(SELECT revision FROM input_row),'snapshot_json',(SELECT snapshot_json FROM input_row)))) RETURNING *`), [requirement.id, requirement.revision + 1, JSON.stringify({ ...requirement, revision: requirement.revision + 1 })], advanceRequirement);
  return { id: requirement.id, disposition: action === 'delete' ? 'deleted' : 'archived' };
}
