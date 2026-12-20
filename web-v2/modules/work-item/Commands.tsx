import { FieldSelect } from '../../components/ui/FieldSelect';
import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import * as Dialog from '@radix-ui/react-dialog';
import { api } from '../../infrastructure/http';
import type { CaseSummary } from '../../../shared/contracts';
import type { WorkspaceProject } from '../../../shared/overview';
import { summary } from './parts';
import { Icon } from '../../components/icons/Icon';

export const RefreshWorkspace = createContext(() => {});
function command<T>(name: string, input: object) {
  return api<T>('/api/commands/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
}
function useCommand() {
  const refresh = useContext(RefreshWorkspace);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); refresh(); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  return { busy, error, submit };
}
export function RetryRequirementInterruptionButton({ runId }: { runId: string }) {
  const { busy, error, submit } = useCommand();
  const [queued, setQueued] = useState(false);
  return <div className="actions">
    <button type="button" className="button" disabled={busy || queued} onClick={() => void submit(async () => {
      await command('retry-requirement-interruption', { runId });
      setQueued(true);
    })}>{queued ? '已排队' : busy ? '正在提交…' : '手动重试'}</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
function Modal({ open, setOpen, title, trigger, className = 'button', children, busy, safeFocus, triggerLabel }: {
  open: boolean; setOpen: (open: boolean) => void; title: string; trigger: ReactNode; className?: string; children: ReactNode;
  busy?: boolean; safeFocus?: boolean; triggerLabel?: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  return <Dialog.Root open={open} onOpenChange={next => { if (!busy) setOpen(next); }}>
    <Dialog.Trigger className={className} aria-label={triggerLabel} title={triggerLabel}>{trigger}</Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className="evidence-overlay" /><Dialog.Content className="command-dialog" aria-describedby={undefined}
      onOpenAutoFocus={event => { if (safeFocus) { event.preventDefault(); heading.current?.focus(); } }}>
      <Dialog.Title ref={heading} tabIndex={safeFocus ? -1 : undefined}>{title}</Dialog.Title>{children}</Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
export function AcceptButton({ work, label = '确认验收', iconOnly = false }: { work: CaseSummary; label?: string; iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const [scope,setScope] = useState('');
  const decision = work.goal_review && work.stage_json;
  const questions: string[] = decision && work.result_json ? JSON.parse(work.result_json)?.gate?.unresolved ?? [] : [];
  if (work.goal_review) label = decision ? '确认推进决定' : '审批推进范围';
  const { busy, error, submit } = useCommand();
  if (!work.attention_id) return null;
  return <Modal open={open} setOpen={setOpen} busy={busy} safeFocus title={label}
    className={iconOnly ? 'ui-icon-action' : 'button'} triggerLabel={iconOnly ? label : undefined}
    trigger={iconOnly ? <Icon name={work.goal_review ? 'shield' : 'check'} /> : label}>
    <p className="copy">{work.title}</p><p className="copy">{summary(work)}</p>
    {questions.length > 0 && <ol>{questions.map(question=><li key={question}>{question}</li>)}</ol>}
    {work.goal_review ? <label>{decision ? '你的决定或补充信息' : '批准范围与补充意见'}
      <textarea required value={scope} maxLength={1500} onChange={event => setScope(event.target.value)}
        placeholder={decision ? '填写决定、约束或补充材料' : '填写批准的检查范围、负责人或待补资料'} />
      <p className="copy">{decision ? '确认后按目标约束持续推进。使用已有权限查询资料和验证结果，需要你决定时再回到关注项。' : '批准后仅在填写的范围内核对本地材料。核对结果将提交验收。'}</p>
    </label> : <p className="copy">确认后将本次交付结果回填到事项，保留来源、执行记录和证据。</p>}
    {error && <p role="alert">{error}</p>}<div className="actions">
      <Dialog.Close className="quiet" disabled={busy}>返回核对</Dialog.Close>
      <button className="button" disabled={busy || Boolean(work.goal_review && !scope.trim())} onClick={() => void submit(async () => {
        await command('accept', { caseId: work.id, attentionId: work.attention_id, scope: work.goal_review ? scope : undefined });
        setOpen(false);
      })}>{busy ? '正在提交…' : decision ? '确认并继续' : work.goal_review ? '批准并继续核对' : '通过验收'}</button>
    </div>
  </Modal>;
}
export function DismissAttentionButton({ attentionId, title }: { attentionId: string; title: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, submit } = useCommand();
  return <Modal open={open} setOpen={setOpen} busy={busy} safeFocus title="标为已废弃"
    triggerLabel="标为废弃" trigger={<Icon name="trash" />} className="ui-icon-action">
    <p className="copy">{title}</p><p className="copy">确认后移出待验收列表，保留交付与执行历史。</p>
    {error && <p role="alert">{error}</p>}
    <div className="actions"><Dialog.Close className="quiet" disabled={busy}>取消</Dialog.Close>
      <button className="button danger-action" disabled={busy} onClick={() => void submit(async () => {
        await command('dismiss-attention', { attentionId }); setOpen(false);
      })}>{busy ? '正在提交…' : '确认废弃'}</button></div>
  </Modal>;
}
export function ReturnDeliveryButton({ work, label = '打回并重新执行' }: { work: CaseSummary; label?: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, submit } = useCommand();
  const navigate = useNavigate();
  if (!work.attention_id) return null;
  return <Modal open={open} setOpen={setOpen} busy={busy} title={label} trigger={label} className="quiet">
    <form onSubmit={event => {
      event.preventDefault();
      const reason = String(new FormData(event.currentTarget).get('reason') || '').trim();
      void submit(async () => {
        await command('return-delivery', { caseId: work.id, attentionId: work.attention_id, reason });
        setOpen(false);
        navigate('/runs?' + new URLSearchParams({ case: work.id, tab: 'logs' }));
      });
    }}>
      <p className="copy">原因会交给下一轮执行。当前报告、日志和证据保留在历史记录中。</p>
      <label>重新执行原因<textarea name="reason" required maxLength={2000} rows={4} placeholder="说明哪些结果需要补充或修正" disabled={busy} /></label>
      {error && <p role="alert">{error}</p>}
      <div className="actions"><button className="button" disabled={busy}>{busy ? '正在排队…' : '打回并加入执行队列'}</button>
        <Dialog.Close className="quiet" disabled={busy}>取消</Dialog.Close></div>
    </form>
  </Modal>;
}
export function RetryExecutionButton({ work }: { work: CaseSummary }) {
  const { busy, error, submit } = useCommand();
  return <><button type="button" className="quiet" disabled={busy} aria-label={`重试：${work.title}`} onClick={() => void submit(async () => {
    await command('retry-execution', { caseId: work.id, runId: work.run_id });
  })}>{busy ? '正在重试…' : '重试'}</button>{error && <span role="alert">{error}</span>}</>;
}
function DelegationForm({ projects, projectId, onDone, workflow, state }: {
  projects?: WorkspaceProject[]; projectId?: string; onDone?: () => void; workflow?: string; state: ReturnType<typeof useCommand>;
}) {
  const { busy, error, submit } = state;
  const request = useRef<{ id: string; key: string } | null>(null);
  const navigate = useNavigate();
  const fixedProject = projectId || (projects?.length === 1 ? projects[0].id : '');
  const [selectedProject, setSelectedProject] = useState(fixedProject || projects?.[0]?.id || '');
  const [meetingGoals, setMeetingGoals] = useState<{ goal_id: string; goal_title: string }[]>([]);
  useEffect(() => {
    setMeetingGoals([]);
    if (!selectedProject) return;
    const controller = new AbortController();
    api<{ goal_id: string; goal_title: string }[]>(`/api/projects/${encodeURIComponent(selectedProject)}/requirement-materials`, { signal: controller.signal })
      .then(items => { if (!controller.signal.aborted) setMeetingGoals([...new Map(items.map(item => [item.goal_id, item])).values()]); })
      .catch(() => { if (!controller.signal.aborted) setMeetingGoals([]); });
    return () => controller.abort();
  }, [selectedProject]);
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const description = String(form.get('description') || '').trim(), project = fixedProject || String(form.get('project') || '');
    const problemCategory = form.get('problemCategory') || null;
    const goalId = String(form.get('goal') || '');
    const key = JSON.stringify([project, description, problemCategory, goalId]);
    if (request.current?.key !== key) request.current = { id: crypto.randomUUID(), key };
    const requestId = request.current.id;
    void submit(async () => {
      const receipt = await command<{ id: string; caseId?: string }>('delegate',
        { description, projectId: project, requestId, problemCategory, ...(goalId ? { goalId } : {}) });
      request.current = null;
      onDone?.();
      navigate(receipt.caseId ? '/runs?' + new URLSearchParams({ case: receipt.caseId }) : '/spaces?' + new URLSearchParams({ project, work: receipt.id }));
    });
  }
  return <form id="delegate-work" onSubmit={handleSubmit}>
    {!fixedProject && <FieldSelect label="项目空间" name="project" required value={selectedProject}
      onChange={setSelectedProject} options={(projects ?? []).map(project => ({ value: project.id, label: project.name }))} />}
    <label htmlFor="delegation-content">要完成什么？</label>
        <input id="delegation-content" name="description" required maxLength={120} placeholder="例如：整理下周联调清单" />
        {!!meetingGoals.length && <FieldSelect key={selectedProject} label="引用目标的会议资料" name="goal"
          options={[{ value: '', label: '不引用目标资料' }, ...meetingGoals.map(goal => ({ value: goal.goal_id, label: goal.goal_title }))]} />}
        <FieldSelect label="问题类型" name="problemCategory"
          options={[{ value: '', label: '普通交办' }, { value: 'troubleshooting_consultation', label: '咨询排查' }]} />
    <div className="actions"><button className="button" disabled={busy || (!fixedProject && !projects?.length)}>{busy ? '正在交办…' : '提交交办'}</button>
      <Dialog.Close className="quiet" disabled={busy}>取消</Dialog.Close></div>
    {error && <p role="alert">{error}</p>}
  </form>;
}
export function DelegateButton({ children, className, projects, projectId, workflow }: {
  children: ReactNode; className?: string; projects?: WorkspaceProject[]; projectId?: string; workflow?: string;
}) {
  const [open, setOpen] = useState(false);
  const state = useCommand();
  return <Modal title="交办事项" trigger={children} className={className} open={open} setOpen={setOpen} busy={state.busy}>
    <DelegationForm projects={projects} projectId={projectId} workflow={workflow} state={state} onDone={() => setOpen(false)} />
  </Modal>;
}

export function DismissSignalButton({ id, title }: { id: string; title: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, submit } = useCommand();
  return <Modal open={open} setOpen={setOpen} busy={busy} safeFocus title="关闭信号" triggerLabel="关闭信号" trigger={<Icon name="close" />} className="ui-icon-action">
    <p className="copy">{title}</p>
    <p className="copy">关闭后会从「我需要关注」移除，原消息仍可在信号中心查看。</p>
    {error && <p role="alert">{error}</p>}
    <div className="actions"><Dialog.Close className="quiet" disabled={busy}>取消</Dialog.Close>
      <button type="button" className="button" disabled={busy} onClick={() => void submit(async () => {
        await command('dismiss-signal', { signalId: id });
        setOpen(false);
      })}>{busy ? '正在关闭…' : '确认关闭'}</button>
    </div>
  </Modal>;
}

export function DeleteQueueEntryButton({ kind, id, title, blocker, discarded = false }: {
  kind: 'execution' | 'signal'; id: string; title: string; blocker?: string | null; discarded?: boolean;
}) {
  const { busy, error, submit } = useCommand();
  const [open, setOpen] = useState(false);
  const label = `删除${kind === 'execution' ? '执行' : '信号'}：${title}`;
  const trigger = <Icon name="trash" />;
  if (blocker !== null) return null;
  return <Modal open={open} setOpen={setOpen} busy={busy} safeFocus title={label} trigger={trigger} triggerLabel={label} className="queue-delete">
    <p className="copy">{discarded ? '这条执行将从队列移除。历史交付和验收记录仍可追溯。'
      : kind === 'execution' ? '执行记录及其步骤将被永久删除。' : '信号原文及其路由记录将被永久删除。'}</p>
    {error && <p role="alert">{error}</p>}
    <div className="actions"><Dialog.Close className="quiet" disabled={busy}>取消</Dialog.Close>
      <button className="button danger-action" disabled={busy} onClick={() => void submit(async () => {
        await command('delete-queue-entry', { kind, id }); setOpen(false);
      })}>{busy ? '正在删除…' : '确认删除'}</button></div>
  </Modal>;
}
export function WorkReviewAnswer({ id, version }: { id: string; version: number }) {
  const { busy, error, submit } = useCommand();
  const [answer, setAnswer] = useState('');
  return <details><summary>记录处理意见</summary>
    <p>提交后移出待关注，不会完成工作或通过验收。</p>
    <textarea aria-label="处理意见" value={answer} maxLength={2000} onChange={e=>setAnswer(e.target.value)} />
    {error && <p role="alert">{error}</p>}
    <button className="quiet" disabled={busy || !answer.trim()} onClick={()=>void submit(async()=>{
      await command('answer-work-review',{id,version,answer:answer.trim()});
    })}>提交意见</button>
  </details>;
}
