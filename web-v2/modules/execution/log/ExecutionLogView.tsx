import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { CaseDetail, ExecutionLog } from '../../../../shared/contracts';
import { api } from '../../../infrastructure/http';
import { MarkdownDocument } from '../../../components/markdown/MarkdownDocument';

import { displayTime } from '../../../shared/utils/displayTime';

const logTime = (timestamp: number) => displayTime(timestamp, true);
const actionNames: Record<string, string> = {
  'application.input': '接收执行输入', 'codex.thread.workspace': '确认 Codex 工作目录',
  'turn/completed': '结束 Codex 轮次', 'diagnosis.failed': '记录执行失败', error: '报告执行错误',
  'routing.applied': '确定工作流路由', 'planning.evidence.collected': '采集并固定证据',
  commandExecution: '执行命令', mcpToolCall: '调用 MCP 工具', dynamicToolCall: '调用工具',
  webSearch: '搜索资料', fileChange: '处理文件变更', agentMessage: '输出阶段说明',
};
const statuses: Record<string, string> = {
  succeeded: '已完成', completed: '已完成', failed: '失败', running: '运行中', inProgress: '运行中',
  interrupted: '已中断', declined: '已拒绝', pending: '待执行', unknown: '待核对', queued: '等待执行', blocked: '等待前置步骤',
};

interface ActionPayload {
  item?: {
    id: string; type: string; status?: string; exitCode?: number; command?: string; cwd?: string;
    tool?: string; query?: string; arguments?: unknown; aggregatedOutput?: string; text?: string; result?: unknown; error?: unknown;
  };
  turn?: { status?: string; error?: unknown };
  message?: string; reason?: string; prompt?: string; promptHash?: string; reportedCwd?: string; requestedCwd?: string;
}
type LogAction = { log: ExecutionLog; payload: ActionPayload; ended: boolean };
const isExecuting = (detail: CaseDetail) => [detail.status, detail.requirementDelivery?.status]
  .some(status => status === 'running' || status === 'queued');

function groupActions<Key>(actions: LogAction[], keyOf: (action: LogAction) => Key) {
  const groups = new Map<Key, LogAction[]>();
  for (const action of actions) {
    const key = keyOf(action);
    const group = groups.get(key);
    if (group) group.push(action);
    else groups.set(key, [action]);
  }
  return groups;
}

function actionsOf(logs: ExecutionLog[]) {
  const actions = new Map<string, LogAction>();
  for (const log of logs) {
    const payload = JSON.parse(log.content) as ActionPayload;
    const itemId = payload.item?.id;
    const key = itemId && log.invocation_id ? `${log.invocation_id}:${itemId}` : String(log.sequence);
    const first = actions.get(key);
    if (first) {
      actions.set(key, { log: first.log, payload: { ...payload, item: { ...first.payload.item, ...payload.item! } }, ended: true });
    } else {
      actions.set(key, { log, payload, ended: log.event_type !== 'item/started' });
    }
  }
  return [...actions.values()];
}

function Action({ action, compact }: { action: LogAction; compact?: boolean }) {
  const { log, payload, ended } = action;
  const { item, turn } = payload;
  const command = item?.command?.replace(/^\S*sh\s+-[a-z]*c\s+['"]?/, '');
  const hint = item?.tool || item?.query || command?.match(/^[\w.-]+(?=\s|$)/)?.[0];
  const time = logTime(log.received_at);
  const name = actionNames[item?.type || log.event_type] || log.event_type;
  const status = ended ? item?.status || turn?.status : 'inProgress';
  const failed = status === 'failed' || log.event_type === 'diagnosis.failed' || log.event_type === 'error';
  const outcome = failed ? '失败' : status ? statuses[status] || status : '';
  const input = item?.command || item?.arguments || item?.query || payload.prompt || payload.requestedCwd ||
    (payload.promptHash && `完整提示未保存。指纹 ${payload.promptHash}`);
  const output = item?.aggregatedOutput || item?.text || item?.result || item?.error || turn?.error ||
    payload.message || payload.reportedCwd || payload.reason;
  const abnormal = item?.exitCode != null && item.exitCode !== 0;
  const title = <>
    <time title={time} dateTime={new Date(log.received_at).toISOString()}>{time.replace(/^今天 /, '')}</time>
    <strong>{name}{hint && <small className="execution-log-subject">{hint}</small>}</strong>
    <span className={failed || abnormal ? 'execution-log-failed' : 'muted'}>
      {abnormal ? [failed && outcome, '退出码 ' + item.exitCode].filter(Boolean).join(' · ') : outcome}
    </span>
  </>;
  if (input == null && output == null && !item?.cwd && item?.exitCode == null)
    return <div className="execution-log-action"><div className="record-line">{title}</div></div>;
  return <details className="execution-log-action">
    <summary className="record-line">{title}</summary>
    {input != null && <Field label={item?.command ? '命令' : compact ? '输入与参数' : '输入'} value={input} />}
    {item?.cwd && <Field label="工作目录" value={item.cwd} />}
    {output != null && <Field label="输出" value={output} />}
    {item?.exitCode != null && <small>退出码 {item.exitCode}</small>}
  </details>;
}

function Field({ label, value }: { label: string; value: unknown }) {
  return <div className="execution-log-field"><strong>{label}</strong>
    <pre className="live-copy">{value != null ? typeof value === 'string' ? value : JSON.stringify(value, null, 2) : '未记录'}</pre></div>;
}

function ActionGroup({ actions, compact }: { actions: LogAction[]; compact?: boolean }) {
  const attempts = groupActions(actions, ({ log }) => log.invocation_id);
  return <>{[...attempts].map(([invocation, entries]) => invocation
    ? <div className="execution-log-attempt" key={invocation}>
      {attempts.size > 1 && <h4>第 {entries[0].log.attempt_no ?? '—'} 次调用</h4>}
      {entries[0].log.attempt_error && <p className="execution-log-failed">失败原因 · {entries[0].log.attempt_error}</p>}
      {entries.map(action => <Action key={action.log.sequence} action={action} compact={compact} />)}
    </div>
    : entries.map(action => <Action key={action.log.sequence} action={action} compact={compact} />))}</>;
}

type Props = {
  detail: CaseDetail;
  labels: Record<string, string>;
  actor: (step: string) => string | undefined;
  evidence: (detail: CaseDetail, ids: string[]) => ReactNode;
  compact?: boolean;
};

function StepLogs({ detail, labels, actor, evidence, actions, compact }: Props & { actions: LogAction[] }) {
  const byRun = groupActions(actions, ({ log }) => log.run_id);
  const current = byRun.get(detail.run_id) ?? [];
  const unassigned = byRun.get(null) ?? [];
  const previous = [...byRun].filter(([run]) => run && run !== detail.run_id);
  const conclusion = compact && detail.result_json ? JSON.parse(detail.result_json).summary : undefined;
  return <>
    {detail.retry_reason && <details className="record-note" open={detail.status === 'failed'}>
      <summary>本轮调整说明</summary><p className="live-copy">{detail.retry_reason}</p>
    </details>}
    {detail.steps.map((step, index) => {
      const { step_key: key } = step;
      const result = step.result_json ? JSON.parse(step.result_json) : null;
      const records = current.filter(({ log }) => log.step_key === key);
      const summary = String(result?.summary || result?.error || (step.status === 'failed' ? detail.error || '' : ''));
      const brief = summary.trim().match(/^[^。！？\n]+[。！？]?/)?.[0] || summary;
      const showSummary = summary && (!compact || typeof conclusion !== 'string' || !conclusion.trim().startsWith(brief));
      const citedIds: string[] = Array.isArray(result?.evidenceIds) ? result.evidenceIds : [];
      const invocationIds = new Set(records.map(({ log }) => log.invocation_id).filter(Boolean));
      if (step.invocation_id) invocationIds.add(step.invocation_id);
      const ids = detail.evidence.filter(item => citedIds.includes(item.id) || [...invocationIds].some(invocationId =>
        item.id === 'context-' + invocationId || item.id.startsWith('skill-' + invocationId + '-'))
        || records.some(({ log }) => item.id === 'tool-' + log.sequence)).map(item => item.id);
      const originalInput = key === 'controller' || detail.workflow_version_id === 'project-delegation-v1' ? detail.signal.content : null;
      const awaitingAcceptance = key === 'acceptance' && detail.work_status === 'awaiting_acceptance' && step.status === 'pending';
      const stepStatus = key === 'acceptance' && detail.acceptance ? '已验收'
        : key === 'acceptance' && detail.work_status === 'cancelled' && step.status !== 'succeeded' ? '已废弃'
        : step.executor_ref === 'not-connected' ? '待接入'
        : awaitingAcceptance ? '待验收' : statuses[step.status] || step.status;
      const runner = actor(key) || step.executor_ref || '系统';
      const expanded = ['failed', 'running'].includes(step.status) || (!compact && (detail.steps.length === 1 || awaitingAcceptance));
      return <details className="execution-progress-card execution-log-step" data-status={step.status} key={`${key}:${step.status}`} open={expanded || undefined}>
        <summary aria-current={step.status === 'running' ? 'step' : undefined}><strong>{labels[key] || key}</strong>{!compact && <span className="record-owner">{runner}</span>}
          <span className={step.status === 'failed' ? 'execution-log-failed' : 'muted'}>{compact && ' · '}{stepStatus}</span>
          {showSummary && <small className="execution-log-summary" title={compact ? summary : undefined}>{compact ? brief : summary}</small>}</summary>
        <div className="execution-log-details">
          {compact && <p className="copy muted">执行者 · {runner}</p>}
          {records.length > 0 && <ActionGroup actions={records} compact={compact} />}
          <details className="record-note"><summary>步骤输入、输出和证据</summary>
            <Field label="输入" value={originalInput || (index > 0 ? '查看本步骤归档的输入及上方动作' : null)} />
            <strong>输出</strong>
            {result?.recommendation ? <MarkdownDocument>{result.recommendation}</MarkdownDocument> : <Field label="执行结果" value={result || summary} />}
            {result?.limitations && <Field label="局限" value={result.limitations} />}
            <strong>证据</strong>{evidence(detail, ids)}
          </details>
        </div>
      </details>;
    })}
    {unassigned.length > 0 && <details className="execution-progress-card"><summary>运行级动作 · {unassigned.length} 条</summary><ActionGroup actions={unassigned} compact={compact} /></details>}
    {previous.map(([id, entries], index) => <details className="execution-progress-card" key={id}>
      <summary>{id === detail.requirementDelivery?.id ? '当前研发运行' : `同一事项的历史运行 ${index + 1}`} · {entries.some(({ log }) => log.event_type === 'diagnosis.failed') ? '执行失败' : logTime(entries[0].log.received_at)}</summary>
      {[...groupActions(entries, ({ log }) => log.step_key)].map(([key, group]) => <div key={key}>
        <h4>{key && (labels[key] || key)} · {key && actor(key)}</h4><ActionGroup actions={group} compact={compact} />
      </div>)}
    </details>)}</>;
}

export function ExecutionLogView(props: Props) {
  const { detail } = props;
  const runStatus = detail.work_status === 'cancelled' ? '已废弃'
    : detail.acceptance ? '已验收' : detail.status === 'completed' && detail.work_status === 'awaiting_acceptance' ? '执行完成 · 待验收' : statuses[detail.status] || detail.status;
  const [raw, setRaw] = useState(false);
  const [page, setPage] = useState<CaseDetail>();
  const latestPage = useRef<CaseDetail | undefined>(undefined);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const events = raw ? 'all' : 'actions';
  useEffect(() => {
    const request = new AbortController();
    let active = isExecuting(detail);
    let busy = false;
    const refresh = async () => {
      if (busy || latestPage.current?.hasMoreLogs) return;
      busy = true;
      try {
        const previous = latestPage.current;
        const next = await api<CaseDetail>(`/api/cases/${detail.id}?events=${events}&after=${previous?.nextCursor ?? 0}`, { signal: request.signal });
        if (!raw && typeof next.hasMoreLogs !== 'boolean') throw new Error('当前服务尚未加载新版日志接口。可打开原始日志。');
        next.hasMoreLogs ??= next.logs.length === 100;
        if (!request.signal.aborted) {
          const merged = { ...next, logs: [...(previous?.logs ?? []), ...next.logs] };
          latestPage.current = merged;
          setPage(merged);
          active = isExecuting(next);
          setError('');
        }
      } catch (failure) {
        if (!request.signal.aborted) setError((failure as Error).message);
      } finally { busy = false; }
    };
    void refresh();
    const timer = window.setInterval(() => { if (active) void refresh(); }, 3000);
    return () => { request.abort(); window.clearInterval(timer); };
  }, [detail.id, detail.status, detail.requirementDelivery?.status, events, raw]);
  async function more() {
    if (!page) return;
    setLoading(true);
    try {
      const next = await api<CaseDetail>(`/api/cases/${detail.id}?events=${events}&after=${page.nextCursor}`);
      next.hasMoreLogs ??= next.logs.length === 100;
      const merged = { ...next, logs: [...page.logs, ...next.logs] };
      latestPage.current = merged;
      setPage(merged);
      setError('');
    } catch (failure) { setError((failure as Error).message); } finally { setLoading(false); }
  }
  return <><div className="execution-panel-title">{props.compact ? <h3>执行记录</h3> : <strong>{raw ? '原始日志' : <>本次运行 <small>{runStatus}</small></>}</strong>}
    <button className="execution-link" disabled={loading} onClick={() => { latestPage.current = undefined; setPage(undefined); setError(''); setRaw(!raw); }}>
      {raw ? '返回执行记录' : '查看原始日志'}
    </button></div>
    {error && <p role="alert">{error}</p>}
    {!page && !error && <p role="status">正在读取执行记录…</p>}
    {page && (raw ? page.logs.map(log => <details className="execution-log-action" key={log.sequence}>
      <summary className="record-line"><time>{logTime(log.received_at).replace(/^今天 /, '')}</time><strong>{log.event_type}</strong><small>#{log.sequence}</small></summary>
      <pre className="live-copy">{JSON.stringify(JSON.parse(log.content), null, 2)}</pre>
    </details>) : <StepLogs {...props} actions={actionsOf(page.logs)} />)}
    {page?.hasMoreLogs && <button className="button" disabled={loading} onClick={() => void more()}>加载后续记录</button>}
  </>;
}
