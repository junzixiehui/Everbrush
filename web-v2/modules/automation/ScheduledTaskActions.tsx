import { FieldSelect } from '../../components/ui/FieldSelect';
import { Icon } from '../../components/icons/Icon';
import { useEffect, useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { api } from '../../infrastructure/http';
import { scheduleDays, scheduleFrequencies, scheduleTimeLabels, upcomingSchedule, type ScheduleTime } from '../../../shared/schedule-times';

export type Task = ScheduleTime & { id: string; title: string; description: string; enabled: number; nextAt: number; projectId: string; workflowId: string;
  projectName: string; workflowName: string; lastSignalId: string | null; lastError: string | null };
export type Inventory = { workflows: { id: string; name: string; projectId: string | null }[]; tasks: Task[] };
const defaultTime: ScheduleTime = { frequency: 'weekdays', localTime: '09:00', weekday: 1, timezone: 'Asia/Shanghai' };
export const formatSlot = (timestamp: number, timeZone: ScheduleTime['timezone']) =>
  new Intl.DateTimeFormat('zh-CN', { timeZone, month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(timestamp);
const command = (body: object) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

function TaskForm({ projects, workflows, task, onCancel, onSaved, busy, setBusy }: {
  projects: { id: string; name: string }[]; workflows: Inventory['workflows'];
  task?: Task; onCancel: () => void; onSaved: (id: string, message: string) => void; busy: boolean; setBusy: (busy: boolean) => void;
}) {
  const [schedule, setSchedule] = useState<ScheduleTime>(() => task ? { frequency: task.frequency, localTime: task.localTime, weekday: task.weekday ?? 1, timezone: task.timezone } : defaultTime);
  const [projectId, setProjectId] = useState(task?.projectId ?? '');
  const available = workflows.filter(workflow => !workflow.projectId || workflow.projectId === projectId);
  const preferredWorkflow = task?.projectId === projectId ? task.workflowId : available.length === 1 ? available[0].id : '';
  const initialWorkflow = available.some(workflow => workflow.id === preferredWorkflow) ? preferredWorkflow : '';
  const [id] = useState(() => task?.id ?? crypto.randomUUID());
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const upcoming = schedule.localTime ? upcomingSchedule(schedule, now) : [];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError('');
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const result = await api<{ nextAt: number }>('/api/commands/scheduled-task-' + (task ? 'update' : 'create'), command({ ...Object.fromEntries(form), ...schedule, id }));
      onSaved(id, task ? '已保存修改。' : '已启用 · 下次触发 ' + formatSlot(result.nextAt, schedule.timezone) + '（' + scheduleTimeLabels[schedule.timezone] + '）');
    } catch (failure) { setError(failure instanceof Error ? failure.message : '保存失败，请重试。'); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit}>
    <fieldset disabled={busy} className="schedule-fields">
      <section className="schedule-writing">
        <label>任务名称<input name="title" required maxLength={30} defaultValue={task?.title} placeholder="例如：项目进度巡检" /></label>
        <label>执行说明<textarea name="description" required maxLength={2000} rows={10} defaultValue={task?.description}
          placeholder={'目标：希望这次执行完成什么？\n\n上下文：需要查看哪些资料？有哪些约束？\n\n步骤与交付：要做哪些检查？最后交付什么？'} /></label>
      </section>
      <section className="schedule-configuration"><h3>运行配置</h3>
        <FieldSelect label="项目" name="projectId" required value={projectId} onChange={setProjectId} placeholder="选择项目"
          options={projects.map(project => ({ value: project.id, label: project.name }))} />
        <FieldSelect key={projectId} label="工作流" name="workflowId" required defaultValue={initialWorkflow} placeholder="选择工作流"
          options={available.map(workflow => ({ value: workflow.id, label: workflow.name }))} />
        <h3 className="schedule-time-heading">时间设置</h3>
        <FieldSelect label="重复" value={schedule.frequency} onChange={value => setSchedule({ ...schedule, frequency: value as ScheduleTime['frequency'] })}
          options={Object.entries(scheduleFrequencies).map(([value, label]) => ({ value, label }))} />
        {schedule.frequency === 'weekly' && <FieldSelect label="每周哪天" value={String(schedule.weekday ?? 1)}
          onChange={value => setSchedule({ ...schedule, weekday: Number(value) })}
          options={scheduleDays.map((label, index) => ({ value: String(index), label }))} />}
        <label>时间<input type="time" required value={schedule.localTime} onChange={event => setSchedule({ ...schedule, localTime: event.target.value })} /></label>
        <FieldSelect label="时区" value={schedule.timezone} onChange={value => setSchedule({ ...schedule, timezone: value as ScheduleTime['timezone'] })}
          options={Object.entries(scheduleTimeLabels).map(([value, label]) => ({ value, label }))} />
        <section className="schedule-preview" aria-label="接下来 3 次"><strong>接下来 3 次</strong>
          {upcoming.length ? <ol>{upcoming.map(timestamp => <li key={timestamp}><time dateTime={new Date(timestamp).toISOString()}>{formatSlot(timestamp, schedule.timezone)}</time></li>)}</ol>
            : <p>填写时间后显示预览。</p>}
        </section>
      </section>
    </fieldset>
    {error && <p role="alert">{error}</p>}
    {!workflows.length && <p role="status">当前没有可定时运行的工作流。</p>}
    <div className="actions schedule-footer"><p className="schedule-enable-note">{task
      ? (task.enabled ? '修改会应用于后续触发。' : '保存后仍保持暂停。') : '创建后会按时间表自动运行，直到暂停。'}</p>
      <button type="button" className="quiet" disabled={busy} onClick={onCancel}>取消</button>
      <button className="button" disabled={busy || !workflows.length}>{busy ? '正在保存…' : task ? '保存修改' : '创建并启用'}</button></div>
  </form>;
}

export function ScheduledTaskActions({ projects, workflows, task, onSaved, editOpen, onEditOpenChange }: {
  projects: { id: string; name: string }[]; workflows: Inventory['workflows']; task?: Task;
  onSaved: (id: string, message: string) => void;
  editOpen?: boolean; onEditOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const setDialogOpen = onEditOpenChange ?? setOpen;
  return <Dialog.Root open={editOpen ?? open} onOpenChange={value => { if (!busy) setDialogOpen(value); }}>
    {!task && <Dialog.Trigger className="goal-action automation-add" title="新建自动化" aria-label="新建自动化"><Icon name="plus"/></Dialog.Trigger>}
    <Dialog.Portal><Dialog.Overlay className="evidence-overlay" />
      <Dialog.Content className="command-dialog schedule-dialog schedule-create-dialog">
        <Dialog.Title>{task ? '编辑自动化' : '新建自动化'}</Dialog.Title>
        <Dialog.Description>{task ? '更新任务内容和时间表。' : '设置任务内容和运行时间。'}</Dialog.Description>
        <TaskForm projects={projects} workflows={workflows} task={task} busy={busy} setBusy={setBusy}
          onCancel={() => setDialogOpen(false)} onSaved={(id, message) => { setDialogOpen(false); onSaved(id, message); }} />
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
