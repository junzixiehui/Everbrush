import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { ExecutionJob, ExecutionTarget, ExecutionView } from '../../../../shared/execution';
import { FieldSelect } from '../../../components/ui/FieldSelect';
import { deliveryEvidence } from '../../artifact';
import { ExecutionRequestError, sendExecutionCommand } from '../api/live-api';

export function ExecutionAction({ job, work, targets, repository, refresh }: { job?: Pick<ExecutionJob, 'id' | 'status' | 'revision'> & Partial<Pick<ExecutionJob, 'result_json'>>; work?: ExecutionView['work']; targets?: ExecutionTarget[]; repository?: string; refresh: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [frozen, setFrozen] = useState(false);
  const [targetKey, setTargetKey] = useState('');
  const [repairJob, setRepairJob] = useState('');
  const pending = useRef<Record<string, unknown> | null>(null);
  if (!targets && job?.status === 'waiting' && JSON.parse(job.result_json ?? 'null')?.targetSelection) {
    return <Link to="/now">去「此刻」选择项目与仓库</Link>;
  }
  const action = repository ? 'grant_write' : targets ? 'select_target' : job?.status === 'waiting' ? 'answer' : job?.status === 'failed' ? 'retry' : job?.status === 'unknown' ? 'inspect' : work?.status === 'awaiting_acceptance' ? 'accept' : null;
  const delivery = work?.delivery;
  const repairOptions = delivery ? deliveryEvidence(delivery).tasks.filter(task => task.verified || (task.attemptId &&
    (task.effect === 'analysis' || (!task.effect && task.result?.summary && !task.result.receipt)))) : [];
  const selectedRepair = repairJob || (repairOptions.length === 1 ? repairOptions[0].id : '');
  if (!action) return null;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    const fields = new FormData(event.currentTarget);
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const returning = submitter?.value === 'return_delivery';
    const response = repository ? { file: fields.get('file'), test: fields.get('test'), autoAccept: fields.has('autoAccept') } : targets ? { targetKey } : { content: String(fields.get('content') ?? '') };
    pending.current ??= { action: returning ? 'return_delivery' : action, operationKey: crypto.randomUUID(), jobId: returning ? selectedRepair : job?.id,
      workId: work?.id, deliveryVersion: delivery?.version, expectedRevision: job?.revision ?? work?.revision, ...response };
    setBusy(true); setFrozen(true); setError('');
    try { await sendExecutionCommand(pending.current); pending.current = null; setFrozen(false); refresh(); }
    catch (error) {
      if (error instanceof ExecutionRequestError && error.status < 500) { pending.current = null; setFrozen(false); }
      setError(error instanceof Error ? error.message : '结果尚未确认，请用原操作重试。');
    } finally { setBusy(false); }
  }
  return <form className="execution-node-action" onSubmit={submit}>
    {repository && <><p>执行仓库 {repository}</p><label>允许修改的文件路径<input name="file" required maxLength={240} disabled={frozen} /></label><label>授权运行的仓库内 JavaScript 测试文件<input name="test" required maxLength={240} disabled={frozen} /></label></>}
    {repository && <label><input type="checkbox" name="autoAccept" disabled={frozen} />完成标准仅为授权文件和指定测试均通过时，允许自动验收</label>}
    {targets && <FieldSelect label="项目与仓库" value={targetKey} onChange={setTargetKey} disabled={frozen}
      options={targets.map(target => ({ value: target.key, label: target.repository ? `${target.projectName} · ${target.repository}` : target.projectName }))} />}
    {(action === 'answer' || action === 'accept') && <label>{action === 'answer' ? '补充必要信息' : '验收或退回意见'}<textarea name="content" required maxLength={action === 'accept' ? 2000 : 10000} disabled={frozen} rows={3} /></label>}
    {action === 'accept' && repairOptions.length > 1 && <FieldSelect label="退回时需要修复的节点" value={selectedRepair} onChange={setRepairJob}
      options={repairOptions.map(task => ({ value: task.id, label: task.title }))} disabled={frozen} />}
    <button className="button" disabled={busy || (!!targets && !targetKey)}>{busy ? '正在处理…' : frozen ? '核对并重试原操作' : action === 'grant_write' ? '授权修改并测试' : action === 'select_target' ? '确认并继续' : action === 'answer' ? '补充并继续研判' : action === 'accept' ? '确认验收通过' : action === 'inspect' ? '核对原轮次' : '重试此节点'}</button>
    {action === 'accept' && repairOptions.length > 0 && !frozen && <button className="quiet" value="return_delivery" disabled={busy || !selectedRepair}>退回修改</button>}
    {error && <p role="alert">{error}</p>}
  </form>;
}
