import { createHash, randomUUID } from 'node:crypto';
import { operations } from '../../../brush-infrastructure/persistence/operation';
import type { DatabaseSync } from 'node:sqlite';
import { localProfile } from '../../../../shared/navigation.js';
import type { GoalConfiguration } from '../../../../shared/goal-configuration';
import { ConfigurationError, object, requireCondition } from '../../signal/ingress/configuration-validation';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import type { Requirement } from '../../../../shared/requirements';

function field(value: unknown, label: string, optional = false) {
  requireCondition(typeof value === 'string' && value.length <= 2000 && (optional || value.trim()), `请填写有效的${label}。`);
  return value.trim();
}
function parse(value: unknown): GoalConfiguration { return JSON.parse(String(value)); }
function projectDirectory(database: DatabaseSync) {
  const projects = configuredProjects(database);
  const known = new Set(projects.map(project => project.id));
  const existing = database.prepare('SELECT id,name FROM biz_project WHERE archived_at IS NULL ORDER BY name').all();
  return projects.concat(existing.filter(row => !known.has(String(row.id))).map(row => ({
    id: String(row.id), name: String(row.name), status: 'active',
  })));
}
function configuredProjects(database: DatabaseSync) {
  return database.prepare(`SELECT snapshot_json FROM (SELECT json_extract(snapshot_json,'$.project_id') AS project_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json,json_extract(snapshot_json,'$.actor_ref') AS actor_ref,json_extract(snapshot_json,'$.changed_at') AS changed_at,json_extract(snapshot_json,'$.change_reason') AS change_reason FROM sys_object_version WHERE object_type='project') GROUP BY project_id HAVING revision=MAX(revision)`).all()
    .map(row => JSON.parse(String(row.snapshot_json)) as { id: string; name: string; status: string });
}
function requirementDirectory(database: DatabaseSync) {
  return database.prepare(`SELECT snapshot_json FROM (SELECT json_extract(snapshot_json,'$.requirement_id') AS requirement_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json FROM sys_object_version WHERE object_type='requirement') GROUP BY requirement_id
    HAVING revision=MAX(revision)`).all().map(row => JSON.parse(String(row.snapshot_json)) as Requirement);
}
function assertRequirementEditable(database: DatabaseSync, id: string) {
  const requirement = requirementDirectory(database).find(item => item.id === id);
  requireCondition(requirement, '请选择已有需求。');
  requireCondition(!database.prepare(`SELECT 1 FROM (SELECT requirement_id,version AS revision,acceptance_json AS record_json FROM sys_object_version WHERE requirement_id IS NOT NULL AND acceptance_json IS NOT NULL) WHERE requirement_id=?
    AND json_extract(record_json, '$.version')=? AND json_extract(record_json, '$.verdict')='accepted'`).get(id, requirement.version),
  '需求整体验收已通过，目标版本已固定。');
}
function goalFields(database: DatabaseSync, value: unknown) {
  const input = object(value);
  const subjectType = input.subjectType, purpose = input.purpose;
  requireCondition(subjectType === 'global' || subjectType === 'project' || subjectType === 'requirement', '请选择全局、项目或需求归属。');
  requireCondition(purpose === 'value' || purpose === 'delivery', '请选择交付或价值用途。');
  const projects = projectDirectory(database);
  const subjectId = subjectType === 'global' ? null : field(input.subjectId, '归属对象');
  if (subjectType === 'project') {
    requireCondition(projects.some(project => project.id === subjectId && project.status !== 'archived'), '归属项目必须存在于 V2 项目目录。');
  }
  if (subjectType === 'requirement') assertRequirementEditable(database, subjectId!);
  requireCondition(Array.isArray(input.contributingProjectRefs) && input.contributingProjectRefs.length <= 50, '贡献项目格式不正确。');
  const contributingProjectRefs = [...new Set(input.contributingProjectRefs.map(id => field(id, '贡献项目')))];
  requireCondition((subjectType === 'global' || !contributingProjectRefs.length) &&
    contributingProjectRefs.every(id => projects.some(project => project.id === id && project.status !== 'archived')), '请从 V2 目录选择全局目标的贡献项目。');
  requireCondition(Array.isArray(input.criteria) && input.criteria.length <= 30, '最多可登记 30 条验收标准。');
  const acceptanceCriteria = input.criteria.map((value, index) => {
    const criterion = object(value);
    requireCondition(typeof criterion.required === 'boolean', '请选择标准是否必需。');
    return { key: String(index + 1), required: criterion.required, requirement: field(criterion.requirement, '验收要求'),
      verificationSpecRef: { method: field(criterion.method, '验证方法') },
      evidenceSpecRef: { requirement: field(criterion.evidence, '证据要求') } };
  });
  const dueAt = input.dueAt;
  requireCondition(dueAt === null || typeof dueAt === 'number' && Number.isSafeInteger(dueAt) && dueAt > 0 && dueAt <= 8640000000000000, '期限不正确。');
  const deliverable = field(input.deliverable, '预期交付', true), constraint = field(input.constraint, '约束', true);
  return { subjectType, subjectId, purpose, contributingProjectRefs, dueAt, acceptanceCriteria,
    title: field(input.title, '目标名称'), objective: field(input.objective, '预期结果'),
    scopeRef: { includes: field(input.includes, '纳入范围'), excludes: field(input.excludes, '排除范围') },
    deliverableSpecRefs: deliverable ? [{ description: deliverable }] : [], constraintRefs: constraint ? [{ description: constraint }] : [] } as const;
}
export function change(database: DatabaseSync, command: Record<string, unknown>): GoalConfiguration {
  const action = command.action;
  requireCondition(action === 'create' || action === 'update' || action === 'confirm' || action === 'revise', '目标操作无效。');
  const id = action === 'create' ? randomUUID() : field(command.id, '目标标识');
  const row = database.prepare(`SELECT snapshot_json FROM (SELECT json_extract(snapshot_json,'$.goal_id') AS goal_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json FROM sys_object_version WHERE object_type='goal') WHERE goal_id=? ORDER BY revision DESC LIMIT 1`).get(id);
  const previous = row && parse(row.snapshot_json);
  if (action !== 'create' && !previous) throw new ConfigurationError(404, 'GOAL_NOT_FOUND', '目标不存在。');
  if (previous && previous.revision !== command.expectedRevision) throw new ConfigurationError(409, 'GOAL_CONFLICT', '目标已更新，请重新读取。');
  const now = Date.now();
  const changeBasisRef = { actor: localProfile.mis, reason: field(command.reason, '变更依据') };
  if (action === 'confirm' && previous) {
    requireCondition(previous.status === 'draft' && previous.acceptanceCriteria.length > 0, '确认前请补齐至少一条完整验收标准。');
    if (previous.subjectType === 'project') requireCondition(projectDirectory(database).some(project => project.id === previous.subjectId && project.status === 'active'), '归属项目须先启用。');
    if (previous.subjectType === 'requirement') assertRequirementEditable(database, previous.subjectId!);
    return { ...previous, status: 'confirmed', revision: previous.revision + 1, changeBasisRef, updatedAt: now };
  }
  const fields = goalFields(database, command.input);
  if (action === 'revise') {
    requireCondition(previous?.status === 'confirmed' && fields.acceptanceCriteria.length > 0, '调整已确认目标需要保留验收标准。');
  }
  if (previous?.status === 'confirmed') {
    requireCondition(command.action === 'revise', '已确认目标请使用调整操作。');
  }
  requireCondition(!previous || previous.subjectId === fields.subjectId && previous.subjectType === fields.subjectType, '目标归属创建后固定。');
  return { ...fields, id, revision: (previous?.revision ?? 0) + 1, version: (previous?.version ?? 0) + 1,
    status: action === 'revise' ? 'confirmed' : 'draft', progressionStatus: 'active', ownerRef: { kind: 'user', id: localProfile.mis },
    sourceRefs: [{ kind: 'manual', goalId: id }], changeBasisRef, createdAt: previous?.createdAt ?? now, updatedAt: now };
}
export function currentDefinition(database: DatabaseSync, id: string) {
  const row = database.prepare("SELECT json_extract(snapshot_json,'$.snapshot_json') AS data FROM sys_object_version WHERE object_type='goal' AND object_id=? ORDER BY version DESC LIMIT 1").get(id);
  return row ? parse(row.data) : undefined;
}

export function saveGoalVersion(database: DatabaseSync, goal: GoalConfiguration) {
  const snapshot = JSON.stringify({goal_id:goal.id, revision:goal.revision, snapshot_json:JSON.stringify(goal)});
  database.prepare(`INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,change_reason,content_hash)
    VALUES('goal',?,?,?,?,?,?,everbrush_hash(?))`).run(goal.id,goal.revision,snapshot,goal.updatedAt,
      goal.changeBasisRef.actor,goal.changeBasisRef.reason,snapshot);
}

function activate(database: DatabaseSync, goal: GoalConfiguration) {
  const current = database.prepare('SELECT status FROM biz_goal WHERE id=?').get(goal.id);
  requireCondition(!current || current.status === 'active', '请先检查目标执行状态，验收中或已结束的目标无法调整。');
  if (!current) {
    database.prepare("INSERT INTO biz_goal(id,title,owner,deadline,version,status) VALUES(?,?,?,?,1,'active')")
      .run(goal.id, goal.title, goal.ownerRef.id, goal.dueAt);
  } else {
    database.prepare('UPDATE biz_goal SET title=?,deadline=?,version=version+1 WHERE id=?').run(goal.title, goal.dueAt, goal.id);
  }
  const projects = goal.subjectType === 'project' ? [goal.subjectId!] : goal.contributingProjectRefs;
  const row = database.prepare('SELECT contexts_json FROM biz_goal WHERE id=?').get(goal.id);
  const contexts: Record<string,unknown>[] = JSON.parse(String(row?.contexts_json));
  const retained = contexts.filter(item => item.origin !== 'definition');
  for (const reference of projects) {
    if (!retained.some(item => item.kind === 'project' && item.reference === reference)) {
      retained.push({_type:'reference',kind:'project',reference,origin:'definition',label:null});
    }
  }
  database.prepare('UPDATE biz_goal SET contexts_json=? WHERE id=?').run(JSON.stringify(retained),goal.id);
  const previous = database.prepare('SELECT count(DISTINCT criterion_key) AS total FROM biz_criterion WHERE goal_id=?').get(goal.id);
  requireCondition(Number(previous?.total) <= goal.acceptanceCriteria.length, '已有执行标准需要保留，请修改内容或改为可选。');
  for (const criterion of goal.acceptanceCriteria) {
    const prior = database.prepare('SELECT id FROM biz_criterion WHERE goal_id=? AND criterion_key=? ORDER BY revision DESC LIMIT 1').get(goal.id,criterion.key);
    const criterionId = randomUUID();
    database.prepare(`INSERT INTO biz_criterion(id,goal_id,criterion_key,revision,requirement,verification,required)
      VALUES(?,?,?,?,?,?,?)`).run(criterionId,goal.id,criterion.key,goal.version,criterion.requirement,
      criterion.verificationSpecRef.method + ' · ' + criterion.evidenceSpecRef.requirement,Number(criterion.required));
    if (prior) {
      database.prepare(`UPDATE biz_work_item SET criterion_ids=json_insert(criterion_ids,'$[#]',?)
        WHERE EXISTS(SELECT 1 FROM json_each(criterion_ids) WHERE value=?)`).run(criterionId,prior.id);
    }
  }
}

export function journal(database: DatabaseSync, id: string) {
  return {
    context: database.prepare('SELECT * FROM biz_goal_context WHERE goal_id=? ORDER BY created_at DESC,rowid DESC').all(id),
    progress: database.prepare('SELECT * FROM biz_goal_progress WHERE goal_id=? ORDER BY occurred_at DESC,rowid DESC').all(id),
  };
}

function record(database: DatabaseSync, id: string, value: unknown) {
  const input = object(value);
  const key = field(input.operationKey,'操作标识');
  const kind = field(input.kind,'类型');
  const source = field(input.source,'来源');
  const hash = createHash('sha256').update(JSON.stringify([id,input])).digest('hex');
  database.exec('BEGIN IMMEDIATE');
  try {
    const receipts = operations(database,'goal');
    const receipt = receipts.get(key);
    requireCondition(!receipt || receipt.request_hash === hash,'操作标识已被占用。');
    if (!receipt) {
      const goal = currentDefinition(database,id) ?? database.prepare('SELECT version FROM biz_goal WHERE id=?').get(id);
      requireCondition(goal && goal.version === input.version,'目标不存在或版本已更新，请刷新。');
      const now = Date.now();
      if (kind === 'progress') {
        const time = input.occurredAt;
        requireCondition(typeof time === 'number' && Number.isSafeInteger(time) && time > 0 && time <= now,'进展时间无效。');
        database.prepare('INSERT INTO biz_goal_progress VALUES(?,?,?,?,?,?,?,?,?)').run(key,id,goal.version,time,
          field(input.scenario,'场景'),field(input.content,'进展'),field(input.output,'产出'),source,now);
      } else {
        requireCondition(['background','discussion','document','codex','decision','policy'].includes(kind),'上下文类型无效。');
        database.prepare('INSERT INTO biz_goal_context(id,goal_id,goal_version,kind,content,source,created_at) VALUES(?,?,?,?,?,?,?)').run(key,id,goal.version,kind,field(input.content,'内容'),source,now);
      }
      receipts.save(key,hash,{id});
    }
    const result = journal(database,id);
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function goalConfigurationService(storage: V2Storage) {
  return {
    journal: (id: string) => storage.withDatabase(database => journal(database,id)),
    record: (id: string, value: unknown) => storage.withDatabase(database => record(database,id,value)),
    list: () => storage.withDatabase(database => ({ owner: localProfile.mis, projects: projectDirectory(database),
      requirements: requirementDirectory(database).map(({ id, title }) => ({ id, title })),
      goals: database.prepare(`SELECT snapshot_json FROM (SELECT json_extract(snapshot_json,'$.goal_id') AS goal_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json FROM sys_object_version WHERE object_type='goal') GROUP BY goal_id HAVING revision=MAX(revision)`).all().map(row => parse(row.snapshot_json)) })),
    history: (id: string) => storage.withDatabase(database => ({
      revisions: database.prepare(`SELECT snapshot_json FROM (SELECT json_extract(snapshot_json,'$.goal_id') AS goal_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json FROM sys_object_version WHERE object_type='goal') WHERE goal_id=? ORDER BY revision DESC`).all(id).map(row => parse(row.snapshot_json)),
    })),
    command: (value: unknown) => storage.withDatabase(database => {
      const command = object(value), key = field(command.operationKey, '操作标识');
      const hash = createHash('sha256').update(JSON.stringify([localProfile.mis, command])).digest('hex');
      database.exec('BEGIN IMMEDIATE');
      try {
        const receipt = operations(database,'goal').get(key);
        if (receipt && receipt.request_hash !== hash) throw new ConfigurationError(409, 'OPERATION_CONFLICT', '该操作标识已用于其他请求。');
        if (receipt) { database.exec('COMMIT'); return parse(receipt.result_json); }
        let goal = change(database, command);
        if (command.action === 'create' && command.conversation !== undefined) {
          const messages=command.conversation;
          requireCondition(Array.isArray(messages) && messages.length > 0 && JSON.stringify(messages).length <= 32000 &&
            messages.every(line=>typeof line==='string' && line.trim()),'请检查创建对话内容。');
          if (command.confirm === true) {
            saveGoalVersion(database,goal);
            goal=change(database,{action:'confirm',id:goal.id,expectedRevision:goal.revision,reason:'用户确认创建目标'});
          }
        }
        if (goal.status === 'confirmed') activate(database,goal);
        saveGoalVersion(database,goal);
        if (command.action === 'create' && Array.isArray(command.conversation)) {
          database.prepare('INSERT INTO biz_goal_context(id,goal_id,goal_version,kind,content,source,created_at) VALUES(?,?,?,?,?,?,?)')
            .run(randomUUID(),goal.id,goal.version,'discussion',command.conversation.join('\n\n'),'创建目标 · 用户原话',Date.now());
        }
        operations(database,'goal').save(key,hash,goal);
        database.exec('COMMIT');
        return goal;
      } catch (error) { database.exec('ROLLBACK'); throw error; }
    }),
  };
}
