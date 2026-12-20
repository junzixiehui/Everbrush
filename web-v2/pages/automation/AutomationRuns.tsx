import {useEffect,useState} from 'react';
import { Link } from 'react-router';
import { formatSlot, readScheduledTaskRuns, type Task, type TaskRun } from '../../modules/automation';
import { runUrl } from '../../modules/work-item';

export const statusLabels: Record<string, string> = {
  queued: '待执行', running: '执行中', succeeded: '执行成功', failed: '执行失败',
  waiting_input: '等待补充', waiting_specialist: '等待协作', paused: '已暂停', cancelled: '已取消',
  cancel_requested: '正在取消', unknown: '结果待确认', linked: '已派发', needs_input: '需要处理',
  received: '已接收', ignored: '已忽略', rejected: '已拒绝',
  pending: '未执行', blocked: '已阻塞', completed: '已完成',
};
const stepLabels: Record<string, string> = { discover: '发现工作并登记候选', specialist: '执行项目交办' };

function resultSummary(raw?: string | null) {
  if (!raw) return [];
  let result:unknown;
  try { result=JSON.parse(raw); } catch { return [{label:'结果',value:raw}]; }
  if (!result || typeof result !== 'object') return [];
  const fields = result as Record<string, unknown>;
  return [
    ...Object.entries({ summary: '结果', cause: '原因', error: '失败原因', recommendation: '建议', acceptanceReason: '验收说明', limitations: '限制' })
      .flatMap(([key, label]) => typeof fields[key] === 'string' && fields[key] ? [{ label, value: fields[key] as string }] : []),
    ...Object.entries({ matched: '匹配需求', created: '新增', updated: '更新', outsideScope: '移出同步范围' })
      .flatMap(([key, label]) => typeof fields[key] === 'number' ? [{ label, value: String(fields[key]) }] : []),
  ];
}

function RunDetails({ run, task }: { run: TaskRun; task: Task }) {
  const summary = resultSummary(run.result);
  return <div className="automation-run-body">
    <p><strong>执行内容</strong> {run.workTitle ?? task.workflowName}</p>
    {run.scheduledAt > 0 && <p><strong>计划触发</strong> {formatSlot(run.scheduledAt, task.timezone)}</p>}
    {run.error && !summary.some(field=>field.value===run.error)&&<p><strong>失败原因</strong> {run.error}</p>}
    {summary.map(field => <p key={field.label}><strong>{field.label}</strong> {field.value}</p>)}
    {!!run.steps?.length && <ol className="automation-run-steps">{run.steps.map(step => {
      const details = resultSummary(step.result);
      return <li key={step.id}>
        <strong>{stepLabels[step.stepKey] ?? step.stepKey}</strong> <small>{statusLabels[step.status] ?? '状态待确认'}</small>
        {step.reason && !details.some(field => field.value === step.reason) && <p>{step.reason}</p>}
        {details.map(field => <p key={field.label}><strong>{field.label}</strong> {field.value}</p>)}
        {step.status === 'failed' && !step.reason && !details.length && <p>这一步未保存失败原因。</p>}
      </li>;
    })}</ol>}
    {!summary.length && !run.error && !run.steps?.length && <p className="muted">这次触发未保存执行明细。</p>}
    {run.caseId && <Link to={runUrl(run.caseId)}>查看完整执行</Link>}
  </div>;
}

export function AutomationRuns({ task, openRuns }: { task: Task; openRuns?:()=>void }) {
  const [runs, setRuns] = useState<TaskRun[]>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void readScheduledTaskRuns(task.id, controller.signal)
      .then(result => { if (!controller.signal.aborted) setRuns(result.runs); })
      .catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [task.id, revision]);
  return <>
    {task.lastError && (openRuns||task.lastError!==runs?.[0]?.error)&&<p role="alert">最近一次触发遇到问题 · {task.lastError}</p>}
    {error ? <p role="alert">{error} <button className="quiet" onClick={() => { setError(''); setRevision(value => value + 1); }}>重新读取</button></p>
      : !runs ? <p role="status">正在读取运行记录…</p>
        : !runs.length ? null
          : openRuns?<section className="last-run"><h3>最近运行</h3>
            <button onClick={openRuns} title="查看运行记录">
              <time>{formatSlot(runs[0].recordedAt,task.timezone)}</time>
              <span data-status={runs[0].status}>{statusLabels[runs[0].status]??'状态待确认'} ›</span>
            </button></section>
          : <ol className="automation-runs">{runs.map((run, index) => <li key={run.id}><details open={index === 0}>
            <summary><time dateTime={new Date(run.recordedAt).toISOString()}>{formatSlot(run.recordedAt, task.timezone)}</time>
              <span className="automation-run-status" data-status={run.status}>{statusLabels[run.status] ?? '状态待确认'}</span></summary>
            <RunDetails run={run} task={task} />
          </details></li>)}</ol>}
  </>;
}
