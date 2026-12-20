import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../infrastructure/http';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { resultObject } from './presentation';

type IssueWork = {
  workId: string;
  runId?: string;
  employeeId?: string;
  workStatus?: string;
  executionStatus?: string;
  error?: string;
  result?: string;
  phase?: string;
  revision?: number;
  createdAt?: string | number;
};
type Issue = {
  id: string;
  project_id: string;
  subject?: string;
  category?: string;
  title: string;
  owner?: string;
  status: string;
  criteria?: string;
  occurrences: number;
  last_seen?: string | number;
  work: IssueWork[];
  evidence: { source_ref: string; evidence: string; created_at?: string | number }[];
};
const phases: Record<string, string> = { analyze: '分析', implement: '实施', verify: '验证' };
const employeeNames: Record<string, string> = {
  'self-evolution': '能力进化员工',
  'product-evolution': '产品进化员工',
  'content-operations': '内容运营员工',
};
const statusNames: Record<string, string> = {
  pending: '待处理',
  confirmed: '已确认',
  observing: '待观察',
  excluded: '已排除',
  improving: '改进中',
  verifying: '复验中',
  monitoring: '观察中',
  resolved: '已关闭',
  recurred: '问题复发',
  queued: '排队中',
  running: '执行中',
  active: '处理中',
  completed: '执行完成',
  failed: '执行失败',
  cancelled: '已取消',
  awaiting_acceptance: '待验收',
  accepted: '验收通过',
  rejected: '验收未通过',
};
const statusName = (value?: string) => statusNames[value ?? ''] || '状态待核对';
const employeeName = (value?: string) => employeeNames[value ?? ''] || '责任员工待核对';
const directiveLimit = 1800;

export function issuePresentation(issue: Issue) {
  const latest = [...(issue.work ?? [])].sort(
    (left, right) => Number(new Date(right.createdAt ?? 0)) - Number(new Date(left.createdAt ?? 0)),
  )[0];
  const active = (issue.work ?? []).some(
    (work) =>
      ['queued', 'running'].includes(work.executionStatus ?? '') ||
      ['pending', 'active'].includes(work.workStatus ?? ''),
  );
  const closed = ['resolved', 'excluded'].includes(issue.status);
  let label = statusName(issue.status);
  if (!closed && latest?.phase === 'verify' && resultObject(latest.result).verification === 'insufficient')
    label = '证据不足 · 待补证';
  else if (
    !closed &&
    latest?.phase === 'verify' &&
    (resultObject(latest.result).verification === 'fail' ||
      latest.executionStatus === 'failed' ||
      issue.status === 'improving')
  )
    label = '复验未通过';
  else if (!closed && !active && latest?.phase === 'implement' && latest.executionStatus === 'completed')
    label = '待验收';
  const canDispatch =
    issue.project_id === 'ai-work-os' &&
    Boolean(employeeNames[issue.owner ?? '']) &&
    !closed &&
    !active &&
    ['pending', 'confirmed', 'observing', 'recurred', 'improving'].includes(issue.status) &&
    label !== '待验收';
  return { label, canDispatch, latest };
}

function timestamp(value?: string | number) {
  if (value == null || value === '') return '时间未记录';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
}

export function readableResult(value: string) {
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

function DispatchForm({ issue, refresh }: { issue: Issue; refresh: () => Promise<void> }) {
  const requestId = useRef(crypto.randomUUID());
  const [directive, setDirective] = useState('');
  const [approved, setApproved] = useState(false);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState('');
  async function dispatch() {
    if (pending || !approved || !directive.trim() || directive.length > directiveLimit) return;
    setPending(true);
    setFeedback('');
    try {
      await api('/api/commands/evolution-dispatch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId: requestId.current,
          issueId: issue.id,
          approved: true,
          directive: directive.trim(),
        }),
      });
      setFeedback('授权请求已受理，请查看执行详情；受理不代表改进完成。');
      setApproved(false);
      await refresh();
    } catch (error) {
      setFeedback(
        `${error instanceof Error ? error.message : '请求失败'}。请先核对执行记录，再决定是否重新提交。`,
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <details className="issue-dispatch">
      <summary>授权本地改进</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void dispatch();
        }}
      >
        <label>
          本次允许修改的范围与验收要求（最多 1800 字）
          <textarea
            required
            maxLength={directiveLimit}
            value={directive}
            disabled={pending}
            onChange={(event) => {
              setDirective(event.target.value);
              requestId.current = crypto.randomUUID();
              setApproved(false);
            }}
          />
        </label>
        <label className="issue-consent">
          <input
            type="checkbox"
            checked={approved}
            disabled={pending}
            onChange={(event) => setApproved(event.target.checked)}
          />
          我确认授权责任员工按上述范围实施本地改进，不包含发布。
        </label>
        <button className="button" disabled={pending || !approved || !directive.trim()}>
          {pending ? '正在提交…' : '确认授权并执行'}
        </button>
        {feedback && <p role="status">{feedback}</p>}
      </form>
    </details>
  );
}

function ExecutionResult({ value }: { value: string }) {
  let result: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return <pre>{readableResult(value)}</pre>;
    result = parsed as Record<string, unknown>;
  } catch {
    return <pre>{value}</pre>;
  }
  const labels: Record<string, string> = {
    summary: '实际结果',
    cause: '检查依据',
    recommendation: '交付内容',
    limitations: '未解决事项',
    acceptanceReason: '验收说明',
  };
  return (
    <>
      {Object.entries(labels).map(([key, label]) =>
        typeof result[key] === 'string' && result[key] ? (
          <section key={key}>
            <h4>{label}</h4>
            <MarkdownContent>{String(result[key])}</MarkdownContent>
          </section>
        ) : null,
      )}
      {typeof result.requiresHumanAcceptance === 'boolean' && (
        <p>
          {result.requiresHumanAcceptance ? '交付声明：需人工验收' : '交付声明：无需人工验收'}
          （以正式验收记录为准）
        </p>
      )}
      <details>
        <summary>原始执行结果</summary>
        <pre>{readableResult(value)}</pre>
      </details>
    </>
  );
}

export function IssueDetails({ issue, refresh }: { issue: Issue; refresh: () => Promise<void> }) {
  const presentation = issuePresentation(issue);
  return (
    <article className="evolution-issue panel">
      <header>
        <h3 className="issue-title">{issue.title}</h3>
        <span>{presentation.label}</span>
      </header>
      <dl>
        <div>
          <dt>责任员工</dt>
          <dd>{employeeName(issue.owner)}</dd>
        </div>
        <div>
          <dt>项目</dt>
          <dd>{issue.project_id}</dd>
        </div>
        <div>
          <dt>出现次数</dt>
          <dd>
            {issue.occurrences ?? '未记录'}
            {issue.occurrences > 1 ? ' · 已重复出现' : ''}
          </dd>
        </div>
        <div>
          <dt>最近出现</dt>
          <dd>{timestamp(issue.last_seen)}</dd>
        </div>
      </dl>
      {presentation.latest && (
        <Link to={`/runs#/runs?case=${encodeURIComponent(presentation.latest.workId)}`}>
          查看最近执行
        </Link>
      )}
      <details>
        <summary>问题详情与验收依据</summary>
        <p>{issue.title}</p>
        {issue.subject && <p>{issue.subject}</p>}
        <section>
          <h4>验收依据</h4>
          {issue.criteria ? (
            <MarkdownContent>{issue.criteria}</MarkdownContent>
          ) : (
            <p>尚未记录验收标准，不能据此认定已通过。</p>
          )}
        </section>
      </details>
      <details>
        <summary>来源证据（{issue.evidence?.length ?? 0}）</summary>
        {(issue.evidence ?? []).map((entry, index) => (
          <section key={`${entry.source_ref}-${index}`}>
            <p>
              {entry.source_ref} · {timestamp(entry.created_at)}
            </p>
            <pre>{readableResult(entry.evidence)}</pre>
          </section>
        ))}
      </details>
      <details>
        <summary>执行详情（{issue.work?.length ?? 0}）</summary>
        {(issue.work ?? []).map((work, index) => (
          <details key={`${work.workId}-${index}`}>
            <summary>
              {phases[work.phase ?? ''] || '阶段待核对'} · {statusName(work.executionStatus || work.workStatus)} ·{' '}
              {employeeName(work.employeeId)}
            </summary>
            <p>
              {timestamp(work.createdAt)} · 修订 {work.revision ?? '未记录'}
            </p>
            <p>
              事项状态：{statusName(work.workStatus)}；执行状态：{statusName(work.executionStatus)}
            </p>
            {work.error && <p role="alert">{work.error}</p>}
            {work.result ? <ExecutionResult value={work.result} /> : null}
            <Link to={`/runs#/runs?case=${encodeURIComponent(work.workId)}`}>打开执行事项</Link>
            {work.runId && <p>运行：{work.runId}</p>}
          </details>
        ))}
        {!issue.work?.length && <p>尚未分派执行，问题登记不代表已实施。</p>}
      </details>
      {presentation.canDispatch && <DispatchForm issue={issue} refresh={refresh} />}
    </article>
  );
}

