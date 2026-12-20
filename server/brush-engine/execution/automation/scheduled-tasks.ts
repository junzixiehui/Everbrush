import { transaction } from '../../../brush-infrastructure/persistence/sqlite/transaction';
import { cancelWait, registerWait, restoreWait, wake } from '../../common/waiting/index';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { upcomingSchedule, type ScheduleTime } from '../../../../shared/schedule-times';
import { projectDelegationWorkflow, queueProjectDelegation } from '../runtime/project-delegation.js';
import { projectDirectoryQuery, verifyProjectDirectory, ProjectDirectoryError } from '../../../brush-infrastructure/outadaptor/context/project-directory.js';
import { receiveSignal } from '../../signal/ingress/legacy.js';
import { createConfiguredWorkflowRun } from '../workflow/configuration';
import { workDiscoveryWorkflow } from '../../triage/discovery/work-discovery';

const owner = 'local-user';
const sourceId = 'scheduled-task';
const maximumDuePerTick = 20;
type Task = ScheduleTime & {
  id: string; title: string; description: string; projectId: string; workflowId: string; nextAt: number;
};
export class ScheduledTaskError extends Error {}

function availableWorkflows(database: DatabaseSync) {
  const legacy = database.prepare(`SELECT v.id,v.name,NULL AS projectId
    FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') v WHERE v.id=?
    AND EXISTS (SELECT 1 FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) f JOIN cfg_digital_employee e ON e.id=f.employee_id
      WHERE f.workflow_version_id=v.id AND e.enabled=1) ORDER BY v.name`)
    .all(projectDelegationWorkflow);
  return [...legacy, ...database.prepare(`SELECT w.id,w.name,p.id AS projectId FROM cfg_workflow w
    JOIN biz_project p ON p.id='ai-work-os' AND p.archived_at IS NULL
    JOIN (SELECT o.id AS employee_id,j.value AS workflow_id FROM cfg_digital_employee o,json_each(o.workflow_ids) j WHERE 1) f ON f.workflow_id=w.id JOIN cfg_digital_employee e ON e.id=f.employee_id
    WHERE w.id=? AND w.enabled=1 AND e.enabled=1`).all(workDiscoveryWorkflow)];
}

function requireTarget(database: DatabaseSync, projectId: string, workflowId: string) {
  if (!database.prepare("SELECT 1 FROM biz_project WHERE id=? AND archived_at IS NULL").get(projectId)) {
    throw new ScheduledTaskError('所选项目不可用。');
  }
  if (!availableWorkflows(database).some(workflow => workflow.id === workflowId && (!workflow.projectId || workflow.projectId === projectId))) {
    throw new ScheduledTaskError('所选工作流在该项目中不可定时运行。');
  }
  const resource = database.prepare(projectDirectoryQuery).get(projectId);
  verifyProjectDirectory(resource?.local_path);
}

function scheduleTime(input: Record<string, unknown>): ScheduleTime {
  const { frequency, localTime, weekday, timezone } = input;
  if (frequency !== 'daily' && frequency !== 'weekdays' && frequency !== 'weekly') throw new ScheduledTaskError('请选择重复频率。');
  if (typeof localTime !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(localTime)) throw new ScheduledTaskError('请输入有效的运行时间。');
  if (timezone !== 'Asia/Shanghai' && timezone !== 'UTC') throw new ScheduledTaskError('请选择时区。');
  if (frequency === 'weekly' && (typeof weekday !== 'number' || !Number.isInteger(weekday) || weekday < 0 || weekday > 6)) {
    throw new ScheduledTaskError('请选择每周的运行日期。');
  }
  return { frequency, localTime, weekday: frequency === 'weekly' ? Number(weekday) : null, timezone };
}

const taskFields = `t.id,t.title,t.description,t.project_id AS projectId,t.workflow_version_id AS workflowId,
  t.frequency,t.local_time AS localTime,t.weekday,t.timezone,t.next_at AS nextAt`;

function timer(id:string, dueAt:number) {
  return {key:'automation:'+id+':'+dueAt,subject:id,revision:1,dueAt};
}

function changeSchedule<T>(database:DatabaseSync,id:string,change:()=>T):T {
  const read = () => database.prepare(`SELECT next_at FROM cfg_automation WHERE id=? AND enabled=1
    `).get(id);
  const apply = () => {
    const before = read();
    const result = change();
    const after = read();
    if (before && before.next_at !== after?.next_at) cancelWait(database,timer(id,Number(before.next_at)));
    if (after) restoreWait(database,timer(id,Number(after.next_at)));
    return result;
  };
  return database.isTransaction ? apply() : transaction(database,apply);
}

export function saveTask(database: DatabaseSync, input: Record<string, unknown>, edit: boolean) {
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  return changeSchedule(database,id,()=>persistTask(database,input,edit));
}

function persistTask(database: DatabaseSync, input: Record<string, unknown>, edit: boolean) {
  const text = (key: string, max: number) => typeof input[key] === 'string' && input[key].trim().length <= max ? input[key].trim() : '';
  const title = text('title', 30), description = text('description', 2000), projectId = text('projectId', 120), workflowId = text('workflowId', 120);
  const id = text('id', 36);
  if (!title || !description || !projectId || !workflowId || !/^[a-f0-9-]{36}$/.test(id)) {
    throw new ScheduledTaskError('请填写任务名称（30 字以内）、说明（2000 字以内）、项目和工作流。');
  }
  const schedule = scheduleTime(input);
  const now = Date.now();
  const [nextAt] = upcomingSchedule(schedule, now, 1);
  const prior = database.prepare(`SELECT ${taskFields} FROM cfg_automation t WHERE t.id=?`).get(id);
  if (edit) {
    if (!prior) throw new ScheduledTaskError('找不到定时任务，请刷新列表。');
    requireTarget(database, projectId, workflowId);
    const timeChanged = prior.frequency !== schedule.frequency || prior.localTime !== schedule.localTime ||
      prior.weekday !== schedule.weekday || prior.timezone !== schedule.timezone;
    const next = timeChanged ? nextAt : prior.nextAt;
    database.prepare(`UPDATE cfg_automation SET title=?,description=?,project_id=?,workflow_version_id=?,
      frequency=?,local_time=?,weekday=?,timezone=?,next_at=? WHERE id=?`)
      .run(title, description, projectId, workflowId, schedule.frequency, schedule.localTime, schedule.weekday, schedule.timezone, next, id);
    return { id, nextAt: next };
  }
  if (prior) {
    if (prior.title !== title || prior.description !== description || prior.projectId !== projectId || prior.workflowId !== workflowId ||
      prior.frequency !== schedule.frequency || prior.localTime !== schedule.localTime || prior.weekday !== schedule.weekday || prior.timezone !== schedule.timezone) {
      throw new ScheduledTaskError('保存请求已使用，请关闭表单后重新创建。');
    }
    return { id, nextAt: prior.nextAt };
  }
  requireTarget(database, projectId, workflowId);
  database.prepare(`INSERT INTO cfg_automation(id,title,description,project_id,workflow_version_id,frequency,local_time,
    weekday,timezone,enabled,next_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?)`)
    .run(id, title, description, projectId, workflowId, schedule.frequency, schedule.localTime, schedule.weekday, schedule.timezone, nextAt, now);
  return { id, nextAt };
}

export function listTasks(database: DatabaseSync) {
  return {
    workflows: availableWorkflows(database),
    tasks: database.prepare(`SELECT ${taskFields},t.enabled,t.last_signal_id AS lastSignalId,t.last_error AS lastError,
      p.name AS projectName,w.name AS workflowName FROM cfg_automation t JOIN biz_project p ON p.id=t.project_id
      JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') w ON w.id=t.workflow_version_id
      ORDER BY t.created_at DESC,t.rowid DESC`).all(),
  };
}

export function listTaskRuns(database: DatabaseSync, id: string) {
  const task = database.prepare('SELECT workflow_version_id FROM cfg_automation WHERE id=?').get(id);
  if (!task) return undefined;
  const startKey = id + ':', endKey = id + ';';
  const runs = database.prepare(`WITH triggers AS (
      SELECT id,received_at,status,CAST(substr(external_event_id,38) AS INTEGER) AS scheduledAt
      FROM run_signal WHERE routed_source=? AND external_event_id>=? AND external_event_id<?
      ORDER BY scheduledAt DESC,sequence DESC LIMIT 100
    )
    SELECT s.id,s.scheduledAt,s.received_at AS recordedAt,
      COALESCE(r.status,s.status) AS status,d.id AS caseId,r.id AS executionId,
      d.error AS error,d.result_json AS result,w.title AS workTitle
      FROM triggers s
    LEFT JOIN run_execution r ON r.id=(
      SELECT e.id FROM run_execution e JOIN biz_work_item w ON w.id=e.work_item_id
      JOIN json_each(w.signal_links_json) link ON json_extract(link.value,'$.signal_id')=s.id
      WHERE w.scope='scheduled-task' AND e.parent_run_id IS NULL
      ORDER BY e.created_at DESC,e.id DESC LIMIT 1
    )
    LEFT JOIN run_diagnosis d ON d.run_id=r.id
    LEFT JOIN biz_work_item w ON w.id=r.work_item_id
    ORDER BY s.scheduledAt DESC,s.received_at DESC,s.id`).all(sourceId, startKey, endKey);
  const steps = database.prepare(`SELECT s.id,s.step_key AS stepKey,s.status,s.executor_ref AS executor,
    a.reason,a.result_json AS result FROM run_workflow_step s
    LEFT JOIN run_attempt a ON a.channel='step' AND a.step_id=s.id
      AND a.attempt_no=(SELECT max(attempt_no) FROM run_attempt WHERE channel='step' AND step_id=s.id)
    WHERE s.run_id=? ORDER BY s.rowid`);
  return runs.map(({ executionId, ...run }) => ({ ...run, steps: executionId ? steps.all(executionId) : [] }));
}

export function pauseTask(database: DatabaseSync, id: string) {
  return changeSchedule(database,id,()=>database.prepare("UPDATE cfg_automation SET enabled=0 WHERE id=?").run(id).changes);
}

export function deleteTask(database: DatabaseSync, id: string) {
  return changeSchedule(database,id,()=>database.prepare('DELETE FROM cfg_automation WHERE id=?').run(id).changes);
}

export function tickScheduledTasks(database: DatabaseSync, now = Date.now()) {
  const due = database.prepare(`SELECT ${taskFields} FROM cfg_automation t WHERE t.enabled=1 AND t.next_at<=?
    ORDER BY t.next_at LIMIT ?`).all(now, maximumDuePerTick) as Task[];
  for (const task of due) {
    const payload = { sourceId, messageId: task.id + ':' + task.nextAt, sender: '定时任务', content: task.description };
    receiveSignal(database, payload, (signalId: string) => {
      // cfg_automation 持有下一次到期时间。领取时复核，避免把旧排期派给新配置。
      const current = database.prepare(`SELECT 1 FROM cfg_automation WHERE id=? AND enabled=1 AND next_at=?
        AND workflow_version_id=? AND project_id=? AND title=? AND description=?`)
        .get(task.id,task.nextAt,task.workflowId,task.projectId,task.title,task.description);
      if (!current) throw new ScheduledTaskError('定时任务已暂停或变更，取消本次触发。');
      const wait = timer(task.id,task.nextAt);
      registerWait(database,wait);
      if (!wake(database,{...wait,receipt:signalId},now)) throw new ScheduledTaskError('本次定时任务未到期或已触发。');
      database.prepare(`WITH input_row(signal_id,title,model,created_at) AS (VALUES (?,?,?,?))
UPDATE run_signal SET title=(SELECT title FROM input_row),title_model=(SELECT model FROM input_row),titled_at=(SELECT created_at FROM input_row) WHERE id=(SELECT signal_id FROM input_row) AND title IS NULL AND external_event_id IS NOT NULL`).run(signalId, task.title, sourceId, now);
      let failure: string | null = null;
      try { requireTarget(database, task.projectId, task.workflowId); }
      catch (error) {
        if (!(error instanceof ScheduledTaskError || error instanceof ProjectDirectoryError)) throw error;
        failure = error.message;
      }
      if (failure) database.prepare("UPDATE run_signal SET status='needs_input' WHERE id=?").run(signalId);
      else {
        const workId = randomUUID();
        database.prepare(`INSERT INTO biz_work_item(id,project_id,title,purpose,scope,owner,status,created_at)
          VALUES (?,?,?,?,'scheduled-task',?,'pending',?)`).run(workId, task.projectId, task.title, task.description, owner, now);
        if (task.workflowId === workDiscoveryWorkflow) queueDiscovery(database, task, workId, signalId, now);
        else queueProjectDelegation(database, workId, task.projectId, task.description, owner, task.workflowId,
          { scheduledTaskId: task.id, scheduledAt: task.nextAt }, null, signalId);
      }
      const next = upcomingSchedule(task, now, 1)[0];
      restoreWait(database,timer(task.id,next));
      database.prepare("UPDATE cfg_automation SET next_at=?,last_signal_id=?,last_error=? WHERE id=?")
        .run(next, signalId, failure, task.id);
    });
  }
}

function queueDiscovery(database: DatabaseSync, task: Task, workId: string, signalId: string, now: number) {
  const assignmentId = randomUUID(), contextSnapshotId = randomUUID();
  const directory = verifyProjectDirectory(database.prepare(projectDirectoryQuery).get(task.projectId)?.local_path);
  const context = JSON.stringify({ projectDirectory: directory, signalId, scheduledTaskId: task.id, scheduledAt: task.nextAt });
  const employee = database.prepare(`SELECT e.id FROM (SELECT o.id AS employee_id,j.value AS workflow_id FROM cfg_digital_employee o,json_each(o.workflow_ids) j WHERE 1) f
    JOIN cfg_digital_employee e ON e.id=f.employee_id AND e.enabled=1 WHERE f.workflow_id=?`).get(task.workflowId)!;
  database.prepare("INSERT INTO biz_assignment(id,work_item_id,employee_id,assigned_at) VALUES (?,?,?,?)")
    .run(assignmentId, workId, employee.id, now);
  database.prepare("INSERT INTO run_context_snapshot VALUES (?,?,?,?,?,?,?)")
    .run(contextSnapshotId, workId, workId, 1, context, createHash('sha256').update(context).digest('hex'), now);
  createConfiguredWorkflowRun(database, { workflowId: task.workflowId, workItemId: workId, assignmentId, contextSnapshotId, start: true });
  database.prepare(`WITH input_row(signal_id,work_item_id,reason,linked_by) AS (VALUES (?,?,?,?))
UPDATE biz_work_item SET signal_links_json=json_insert(signal_links_json,'$[#]',json_object('signal_id',(SELECT signal_id FROM input_row),'reason',(SELECT reason FROM input_row),'linked_by',(SELECT linked_by FROM input_row))) WHERE id=(SELECT work_item_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT json_extract(j.value,'$.signal_id') AS signal_id,o.id AS work_item_id,json_extract(j.value,'$.reason') AS reason,json_extract(j.value,'$.linked_by') AS linked_by FROM biz_work_item o,json_each(o.signal_links_json) j WHERE 1) WHERE signal_id IS (SELECT signal_id FROM input_row) AND work_item_id IS (SELECT work_item_id FROM input_row))`).run(signalId, workId, '定时发现工作', owner);
  database.prepare("UPDATE run_signal SET status='linked' WHERE id=?").run(signalId);
}
