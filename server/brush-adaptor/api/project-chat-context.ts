import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ChatSelection } from '../../../shared/project-chat';
import { storagePaths } from '../../brush-infrastructure/persistence/paths.js';
import { ProjectDirectoryError } from '../../brush-infrastructure/outadaptor/context/project-directory.js';
import { verifiedSkillDescriptors, boundSkill } from '../../brush-engine/common/skill/index';
import {
  canStartConfiguredWorkflow,
  createConfiguredWorkflowRun,
  workflowTransaction,
} from '../../brush-engine/execution/workflow/configuration';
import {
  projectDirectoryQuery,
  verifyProjectDirectory,
} from '../../brush-infrastructure/outadaptor/context/project-directory.js';

export function selection(raw: unknown): ChatSelection {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ProjectDirectoryError('会话选项无效。');
  const picked: ChatSelection = {};
  for (const key of ['employee', 'skill', 'workflow', 'branch', 'mode', 'topic'] as const) {
    const value = (raw as Record<string, unknown>)[key];
    if (value == null || value === '') continue;
    if (typeof value !== 'string' || value.length > 400 || value.includes('\0'))
      throw new ProjectDirectoryError('会话选项无效。');
    if (key === 'mode') {
      if (value !== 'discuss' && value !== 'plan' && value !== 'check')
        throw new ProjectDirectoryError('未知对话模式。');
      if (value !== 'discuss') picked.mode = value;
    } else picked[key] = value;
  }
  return picked;
}

export function chatScope(work: string, pick: ChatSelection) {
  return Object.keys(pick).length
    ? 'orca:' +
        createHash('sha256')
          .update(JSON.stringify([work, pick]))
          .digest('hex')
    : work;
}

export function startChatWorkflow(db: DatabaseSync, input: Record<string, unknown>) {
  const { projectId, requestId, employee, workflow, confirmed } = input;
  const message = typeof input.message === 'string' ? input.message.trim() : '';
  if (
    confirmed !== true ||
    typeof requestId !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(requestId) ||
    typeof projectId !== 'string' ||
    typeof employee !== 'string' ||
    typeof workflow !== 'string' ||
    !message ||
    message.length > 12000
  )
    throw new Error('请明确项目、员工和工作流，并确认执行内容。');
  return workflowTransaction(db, () => {
    const prior = db
      .prepare(
        `SELECT r.id,r.status,c.manifest_json FROM run_execution r JOIN run_context_snapshot c ON c.id=r.context_snapshot_id
      WHERE r.work_item_id=? AND json_extract(c.manifest_json,'$.orcaRequest')=?`,
      )
      .get(requestId, requestId);
    if (prior) {
      const saved = JSON.parse(String(prior.manifest_json));
      if (
        saved.projectId !== projectId ||
        saved.employee !== employee ||
        saved.workflow !== workflow ||
        saved.description !== message
      )
        throw new Error('请求标识已用于其他内容。');
      return { id: prior.id, status: prior.status };
    }
    if (
      !db
        .prepare("SELECT id FROM biz_project WHERE id=? AND owner='local-user' AND archived_at IS NULL")
        .get(projectId)
    )
      throw new Error('项目不可用。');
    const flow = chatCapabilities(db, projectId, employee).workflows.find((w) => w.id === workflow);
    if (!flow?.runnable) throw new Error('该员工未绑定可直接启动的流程，请检查配置。');
    const projectDirectory = verifyProjectDirectory(db.prepare(projectDirectoryQuery).get(projectId)?.local_path);
    const now = Date.now(),
      assignmentId = randomUUID(),
      contextSnapshotId = randomUUID();
    const content = JSON.stringify({
      projectId,
      employee,
      workflow,
      description: message,
      projectDirectory,
      orcaRequest: requestId,
    });
    db.prepare(
      "INSERT INTO biz_work_item(id,project_id,title,purpose,scope,owner,status,created_at) VALUES(?,?,?,?,'manual-delegation','local-user','pending',?)",
    ).run(requestId, projectId, message.slice(0, 120), message, now);
    db.prepare('INSERT INTO biz_assignment(id,work_item_id,employee_id,assigned_at) VALUES(?,?,?,?)').run(
      assignmentId,
      requestId,
      employee,
      now,
    );
    db.prepare('INSERT INTO run_context_snapshot VALUES(?,?,?,?,?,?,?)').run(
      contextSnapshotId,
      requestId,
      requestId,
      1,
      content,
      createHash('sha256').update(content).digest('hex'),
      now,
    );
    const id = createConfiguredWorkflowRun(db, {
      workflowId: workflow,
      workItemId: requestId,
      assignmentId,
      contextSnapshotId,
      start: true,
    });
    return { id, status: 'queued' };
  });
}

export function chatCapabilities(db: DatabaseSync, project: string, employee?: string) {
  const staff = db
    .prepare(
      `SELECT e.id,e.name,e.responsibility,e.skill_ids,e.workflow_version_ids FROM biz_project p
    JOIN json_each(p.employee_ids) member JOIN cfg_digital_employee e ON e.id=member.value
    WHERE p.id=? AND p.archived_at IS NULL AND e.enabled=1 AND e.retired_at IS NULL ORDER BY e.name`,
    )
    .all(project);
  const employees = staff.map((e) => ({ id: String(e.id), name: String(e.name) }));
  const selected = staff.find((e) => e.id === employee);
  if (employee && !selected) throw new ProjectDirectoryError('员工已停用或未关联这个项目，请重新选择。');
  const ids: string[] = JSON.parse(String(selected?.skill_ids ?? '[]'));
  const skills =
    ids.length && employee
      ? verifiedSkillDescriptors(db, employee)
          .filter((s) => ids.includes(String(s.id)))
          .map((s) => ({ id: String(s.id), name: String(s.name), path: String(s.path) }))
      : [];
  const workflows = employee
    ? db
        .prepare(
          `SELECT f.id,f.workflow_key,f.name,f.objective,f.nodes_json FROM cfg_digital_employee e
    JOIN json_each(e.workflow_ids) binding JOIN cfg_workflow f ON f.id=binding.value
    WHERE e.id=? AND f.enabled=1 ORDER BY f.name`,
        )
        .all(employee)
        .map((f) => ({
          id: String(f.id),
          name: String(f.name),
          objective: f.objective,
          key: String(f.workflow_key),
          nodes: JSON.parse(String(f.nodes_json)),
          runnable: JSON.parse(String(f.nodes_json)).length > 0 && canStartConfiguredWorkflow(db, String(f.id)),
        }))
    : [];
  return { employees, skills, workflows, selected };
}

export function chatInstructions(db: DatabaseSync, home: string, project: string, pick: ChatSelection) {
  if (!pick.employee && !pick.skill && !pick.workflow) return undefined;
  const { selected, skills, workflows } = chatCapabilities(db, project, pick.employee);
  if (!selected || !pick.employee) throw new ProjectDirectoryError('请先选择数字员工。');
  const path = join(storagePaths(home).employees, pick.employee, 'AGENT.md');
  const role = existsSync(path) && realpathSync(path) === path ? readFileSync(path, 'utf8').slice(0, 24000) : '';
  let skill, workflow;
  if (pick.skill) {
    const file = skills.find((s) => s.id === pick.skill);
    if (!file) throw new ProjectDirectoryError('该员工没有此技能或技能版本校验失败。');
    const version = boundSkill(db, pick.employee, pick.skill);
    const body = readFileSync(file.path);
    if (createHash('sha256').update(body).digest('hex') !== version.sha256)
      throw new ProjectDirectoryError('技能内容已变化，请刷新。');
    skill = { ...version, name: file.name, instructions: body.toString('utf8') };
  }
  if (pick.workflow) {
    const flow = workflows.find((w) => w.id === pick.workflow);
    if (!flow) throw new ProjectDirectoryError('员工未绑定该工作流或工作流已停用。');
    const legacy = db
      .prepare(
        `SELECT snapshot_json FROM sys_object_version WHERE object_type='workflow'
      AND json_extract(snapshot_json,'$.workflow_key')=? AND json_extract(snapshot_json,'$.id') IN (SELECT value FROM json_each(?))
      ORDER BY created_at DESC LIMIT 1`,
      )
      .get(flow.key, selected.workflow_version_ids);
    const snapshot = legacy && JSON.parse(String(legacy.snapshot_json));
    workflow = {
      id: flow.id,
      name: flow.name,
      objective: flow.objective,
      steps: flow.nodes.length
        ? flow.nodes.map((n: Record<string, unknown>) => n.name || n.node_key)
        : snapshot?.definition_json && JSON.parse(snapshot.definition_json).steps,
    };
  }
  return {
    employee: { id: selected.id, name: selected.name, responsibility: selected.responsibility, role },
    skill,
    workflow,
  };
}
