import {OrcaComposer} from '../../components/ui/OrcaComposer';
import {ChatModel,useChatModel} from '../../components/ui/ChatModel';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import * as Dialog from '@radix-ui/react-dialog';
import { createPortal } from 'react-dom';
import { api } from '../../infrastructure/http';
import { FieldSelect } from '../../components/ui/FieldSelect';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { IssueDetails, issuePresentation } from './EvolutionIssues';
import { IssueChanges, changes, type IssueChangesData } from './IssueChanges';
import { compactText, issueTitle, executionLabel } from './presentation';

type Work = {
  workId: string;
  runId?: string;
  employeeId?: string;
  workStatus?: string;
  executionStatus?: string;
  error?: string;
  model?: string;
  result?: string;
  phase?: string;
  revision?: number;
  createdAt?: number;
  finishedAt?: number;
  baseline?: string;
  repeat?: boolean;
  supplement?: boolean;
  repairOf?: string;
  purpose?: string;
};
type Action = { id: string; kind: string; input_json: string; work_id?: string; created_at: number };
type Issue = IssueChangesData & {
  id: string;
  project_id: string;
  subject: string;
  displayName?: string;
  title: string;
  owner: string;
  status: string;
  criteria: string;
  occurrences: number;
  last_seen: number;
  work: Work[];
  actions: Action[];
  evidence: { source_ref: string; evidence: string; created_at: number }[];
};
type Person = {
  id: string;
  name: string;
  enabled: boolean;
  workflows: number;
  usable: number;
  bindings: number;
  runs: { total: number; succeeded: number };
  issues: string[];
};
type Feed = { capturedAt: number; issues: Issue[]; health: { people: Person[] } };
type Preview = {
  id: string;
  request: string;
  owner?: string;
  basis?: string;
  matches: {
    id: string;
    title: string;
    owner: string;
    projectId: string;
    kind?: string;
    status?: string;
    basis?: string;
    score?: number;
  }[];
};
const owners = [
  { value: 'self-evolution', label: '能力进化员工' },
  { value: 'product-evolution', label: '产品进化员工' },
];
const views = [
  ['overview', '进化总览'],
  ['results', '进化成果'],
  ['health', '健康检查'],
];
const name = (id?: string, people: Person[] = []) =>
  people.find((person) => person.id === id)?.name ||
  owners.find((owner) => owner.value === id)?.label ||
  '员工信息待核对';
const date = (value?: number) => (value ? new Date(value).toLocaleString('zh-CN') : '时间未记录');
const parse = (value?: string): Record<string, unknown> => {
  try {
    const result: unknown = JSON.parse(value || '{}');
    return result && typeof result === 'object' && !Array.isArray(result)
      ? (result as Record<string, unknown>)
      : { summary: value };
  } catch {
    return { summary: value };
  }
};
const phase = (work: Work) =>
  work.supplement
    ? '补证复验'
    : work.repeat
      ? '重复复测'
      : { analyze: '研判与讨论', implement: '实施', verify: '独立复验' }[work.phase || ''] || '执行';
const state = (value?: string) =>
  ({
    queued: '排队中',
    running: '执行中',
    completed: '已完成',
    failed: '失败',
    pending: '待执行',
    awaiting_acceptance: '待验收',
    active: '处理中',
    cancelled: '已取消',
  })[value || ''] ||
  value ||
  '未记录';
function decision(issue: Issue) {
  return [...issue.actions]
    .reverse()
    .find((action) => action.kind === 'decision' && action.created_at >= issue.last_seen);
}
function needsDecision(issue: Issue) {
  const latest = [...issue.work].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
  return (
    issue.project_id === 'everbrush' &&
    !['resolved', 'excluded', 'verifying', 'monitoring', 'improving'].includes(issue.status) &&
    !decision(issue) &&
    !issue.work.some((work) => ['queued', 'running'].includes(work.executionStatus || '')) &&
    Boolean(
      latest &&
      (latest.workStatus === 'awaiting_acceptance' ||
        (latest.executionStatus === 'completed' && parse(latest.result).requiresHumanAcceptance === true)),
    )
  );
}

export function EvolutionWorkbench() {
  const [params, setParams] = useSearchParams();
  const view = views.some(([id]) => id === params.get('view')) ? params.get('view')! : 'overview';
  const employee = params.get('employee') || '';
  const detailId = params.get('issue');
  const [feed, setFeed] = useState<Feed>();
  const [error, setError] = useState('');
  const query = params.get('q') || '';
  const [creating, setCreating] = useState(false);
  const [metric, setMetric] = useState<string>();
  const [node, setNode] = useState<string>();
  const [composer, setComposer] = useState<HTMLDivElement | null>(null);
  const [newDraft, setNewDraft] = useState('');
  const [left, showLeft] = useState(innerWidth > 900);
  const [rightOpen, setRightOpen] = useState(innerWidth > 1060);
  useEffect(() => {
    function resize() {
      showLeft(innerWidth > 900);
      setRightOpen(innerWidth > 1060);
    }
    function close(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('[role=dialog]')) {
        if (innerWidth <= 900) showLeft(false);
        if (innerWidth <= 1060) setRightOpen(false);
      }
    }
    window.addEventListener('resize', resize);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', close);
    };
  }, []);
  const [rightTab, setRightTab] = useState('execution');
  const content = useRef<HTMLDivElement | null>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const contentKey = detailId || `${view}:${employee}:${query}`;
  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    document
      .querySelector('.ew-workspace-tabs [aria-pressed=true]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    element.scrollTop = scrollPositions.current.get(contentKey) || 0;
    return () => {
      scrollPositions.current.set(contentKey, element.scrollTop);
    };
  }, [contentKey]);
  const tabIds = [
    ...new Set([...(params.get('tabs') || '').split(',').filter(Boolean), ...(detailId ? [detailId] : [])]),
  ];
  function openDrawer(issueId: string, trigger: HTMLElement) {
    void trigger;
    if (innerWidth <= 900) showLeft(false);
    setMetric(undefined);
    setRightOpen(innerWidth > 1060);
    setRightTab('execution');
    navigate({ issue: issueId, tabs: [...new Set([...tabIds, issueId])].join(',') });
  }
  function closeTab(id: string) {
    const remaining = tabIds.filter((tab) => tab !== id);
    navigate({ tabs: remaining.join(','), issue: detailId === id ? remaining.at(-1) || '' : detailId || '' });
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('.ew-workspace-tabs [aria-pressed="true"]')?.focus(),
    );
  }
  async function refresh(signal?: AbortSignal) {
    try {
      const next = await api<Feed>('/api/evolution/workbench', { signal });
      if (!signal?.aborted) {
        setFeed(next);
        setError('');
      }
    } catch (failure) {
      if (!signal?.aborted) setError(String(failure));
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const timer = setInterval(() => void refresh(controller.signal), 5000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, []);
  function navigate(values: Record<string, string>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: 'q' in values });
  }
  const issues = (feed?.issues || []).filter((issue) => !employee || issue.owner === employee);
  const selected = feed?.issues.find((issue) => issue.id === detailId);
  const summary = (issue: Issue) =>
    compactText(
      parse(issue.work.find((work) => work.result)?.result).summary || '尚无研判结论，需核对原始证据。',
      150,
    );
  const row = (issue: Issue) => (
    <button
      className="ew-row"
      title={issue.title}
      aria-pressed={detailId === issue.id}
      key={issue.id}
      onClick={(event) => openDrawer(issue.id, event.currentTarget)}
    >
      <span>
        <strong>{issueTitle(issue)}</strong>
        <small>
          {name(issue.owner)} · {issue.project_id === 'everbrush' ? '本项目' : '跨项目 · 只读'}
        </small>
      </span>
      <span className="ew-badge">{issuePresentation(issue).label}</span>
    </button>
  );
  const people = (feed?.health.people || []).filter(
    (person) => owners.some((owner) => owner.value === person.id) && (!employee || person.id === employee),
  );
  const healthPeople = (feed?.health.people || []).filter(
    (person) =>
      people.some((owner) => owner.id === person.id) || issues.some((issue) => issue.subject === person.id),
  );
  const pending = issues.filter(needsDecision);
  function details(issue: Issue) {
    return (
      <>
        <div className="ew-stages" aria-label="事项阶段">
          {[
            '发现',
            ...['analyze', 'implement', 'verify'].map((stage) => {
              const work = issue.work.find((work) => work.phase === stage);
              return `${{ analyze: '研判', implement: '实施', verify: '复验' }[stage]} · ${work ? executionLabel(work) : '未执行'}`;
            }),
            issue.status === 'resolved' ? '闭环 · 已解决' : '闭环 · 待验证',
          ].map((stage) => (
            <span key={stage}>{stage}</span>
          ))}
        </div>
        <p className="ew-lead">{summary(issue)}</p>
        <p>
          <button className="link" onClick={() => setMetric(issue.owner)}>
            {name(issue.owner)}
          </button>{' '}
          · {issuePresentation(issue).label} · 出现 {issue.occurrences} 次
        </p>
        <details className="ew-panel">
          <summary>执行全景 · {issue.work.length}</summary>
          <p className="muted">仅呈现已登记运行；未启动的阶段不推断为已完成。</p>
          <div className="ew-nodes">
            {[...issue.work].reverse().map((work) => (
              <button
                key={work.runId || work.workId}
                className={node === work.workId ? 'selected' : ''}
                onClick={() => setNode(work.workId)}
              >
                {phase(work)}
                <small>
                  {name(work.employeeId, feed?.health.people)} · {executionLabel(work)}
                </small>
              </button>
            ))}
          </div>
          {issue.work
            .filter((work) => work.workId === node)
            .map((work) => (
              <div key={work.workId}>
                <p>{work.error || String(parse(work.result).summary || '')}</p>
                <p>
                  {work.baseline && (
                    <>
                      基线事项：
                      <Link to={`/runs#/runs?case=${encodeURIComponent(work.baseline)}`}>
                        查看基线
                      </Link>
                    </>
                  )}
                  {work.repairOf && (
                    <>
                      {' '}
                      · 失败修复分支：
                      <Link to={`/runs#/runs?case=${encodeURIComponent(work.repairOf)}`}>
                        查看失败运行
                      </Link>
                    </>
                  )}
                </p>
                <Link to={`/runs#/runs?case=${encodeURIComponent(work.workId)}`}>
                  打开原执行与日志
                </Link>
              </div>
            ))}
        </details>
        <details className="ew-panel">
          <summary>改进方案与发布 · {issue.proposals.length}</summary>
          <IssueChanges key={issue.id} issue={issue} refresh={() => refresh()} />
        </details>
        {issue.status === 'resolved' && (
          <section className="ew-panel">
            <h2>成果对比</h2>
            <div className="ew-comparison">
              <div>
                <h3>此前</h3>
                <p>{compactText(parse(issue.evidence[0]?.evidence).request || issue.criteria, 160)}</p>
              </div>
              <div>
                <h3>现在</h3>
                <p>{summary(issue)}</p>
              </div>
            </div>
            <p>
              复验完成：
              {date(
                issue.work.find((work) => work.phase === 'verify' && parse(work.result).verification === 'pass')
                  ?.finishedAt,
              )}
              ；量化收益未记录。
            </p>
          </section>
        )}
        <details className="ew-panel">
          <summary>原始问题、指令、证据与授权操作</summary>
          <IssueDetails issue={issue} refresh={() => refresh()} />
        </details>
      </>
    );
  }
  return (
    <div className="ew-workspace" data-left={left} data-right={Boolean(selected && rightOpen)}>
      {(left || (selected && rightOpen)) && (
        <button
          className="veil"
          aria-label="关闭侧栏"
          onClick={() => {
            if (innerWidth <= 900) showLeft(false);
            setRightOpen(false);
          }}
        />
      )}
      {left && (
        <section className="ew-left">
          <div className="row spread">
            <h1>进化事项</h1>
            <button className="tool" aria-label="发起进化" title="发起进化" onClick={() => setCreating(true)}>
              ＋
            </button>
          </div>
          <div className="ew-views" role="navigation" aria-label="自进化视图">
            {views.map(([id, label]) => (
              <button
                className="row"
                key={id}
                aria-pressed={!detailId && view === id}
                onClick={() => {
                  navigate({ view: id, issue: '' });
                  if (innerWidth <= 900) showLeft(false);
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d={id === 'overview'
                    ? 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z'
                    : id === 'results'
                      ? 'M8 3h8v8a4 4 0 0 1-8 0z M8 5H3q0 7 5 7 M16 5h5q0 7-5 7 M12 15v5 M8 21h8'
                      : 'M2 12h5l3-9 4 18 3-9h5'} />
                </svg>
                {label}
              </button>
            ))}
          </div>
          <input
            className="ew-search"
            aria-label="搜索事项"
            value={query}
            placeholder="搜索事项、责任员工、结论"
            onChange={(event) => {
              navigate({ q: event.target.value });
            }}
          />
          <div className="ew-filters">
            {[{ value: '', label: '全部' }, ...owners].map((owner) => (
              <button
                key={owner.value}
                aria-pressed={employee === owner.value}
                onClick={() => navigate({ employee: owner.value, issue: '' })}
              >
                {owner.label.replace('进化员工', '')}
              </button>
            ))}
          </div>
          {['待你决定', '进行中', '待处理', '已完成', '已排除'].map((label) => {
            const group = issues.filter(
              (issue) =>
                (needsDecision(issue)
                  ? '待你决定'
                  : issue.status === 'resolved'
                    ? '已完成'
                    : issue.status === 'excluded'
                      ? '已排除'
                      : issue.status === 'pending'
                        ? '待处理'
                        : '进行中') === label &&
                (
                  issue.title +
                  (issue.displayName || '') +
                  issue.subject +
                  issue.evidence.map((entry) => entry.evidence).join('') +
                  name(issue.owner) +
                  summary(issue)
                )
                  .toLowerCase()
                  .includes(query.toLowerCase()),
            );
            return group.length ? (
              <section key={label}>
                <h3>
                  {label} · {group.length}
                </h3>
                {group.map(row)}
              </section>
            ) : null;
          })}
        </section>
      )}
      <section className="ew-center" aria-label="进化工作区">
        <div className="ew-center-bar row">
          <button
            className="tool"
            title="切换事项列表"
            aria-expanded={left}
            aria-label="切换事项列表"
            onClick={() => {
              showLeft(!left);
              if (innerWidth <= 900) setRightOpen(false);
            }}
          >
            <svg viewBox="0 0 24 24">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M9 4v16" />
            </svg>
          </button>
          <div className="ew-workspace-tabs row grow">
            {tabIds.map((id) => {
              const issue = feed?.issues.find((issue) => issue.id === id);
              return (
                <div className="ew-open-tab" key={id}>
                  <button
                    aria-pressed={detailId === id}
                    title={issue ? issueTitle(issue) : '正在读取事项'}
                    onClick={() => {
                      navigate({ issue: id });
                      setRightOpen(innerWidth > 1060);
                    }}
                  >
                    {issue ? compactText(issueTitle(issue), 18) : '正在读取…'}
                  </button>
                  <button
                    title="关闭事项"
                    aria-label={`关闭事项 ${issue ? issueTitle(issue) : id}`}
                    onClick={() => closeTab(id)}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
          {selected && (
            <button
              className="tool"
              title="切换辅助信息"
              aria-expanded={rightOpen}
              aria-label="切换辅助信息"
              onClick={() => {
                setRightOpen(!rightOpen);
                if (innerWidth <= 900) showLeft(false);
              }}
            >
              <svg viewBox="0 0 24 24">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M15 4v16" />
              </svg>
            </button>
          )}
        </div>
        <div className="ew-center-content" ref={content}>
          {error && (
            <p role="alert">
              读取失败：{error}。{feed ? '保留上次结果。' : ''}
              <button onClick={() => void refresh()}>重新读取</button>
            </p>
          )}
          {!feed && !error && <p role="status">正在读取…</p>}
          {detailId ? (
            selected ? (
              <>
                <h1>{selected.displayName || selected.title}</h1>
                <div key={selected.id}>{details(selected)}</div>
              </>
            ) : (
              <p>
                事项不存在或尚未读到。<button onClick={() => navigate({ issue: '' })}>返回</button>
              </p>
            )
          ) : (
            <>
              {view === 'overview' && (
                <>
                  {pending.length > 0 && (
                    <section className="ew-panel">
                      <h2>待你决定 · {pending.length}</h2>
                      {pending.slice(0, 3).map((issue) => (
                        <div key={issue.id}>
                          {row(issue)}
                          <p>{summary(issue)}</p>
                          <button onClick={() => navigate({ issue: issue.id })}>查看依据并与员工讨论</button>
                        </div>
                      ))}
                    </section>
                  )}
                  <div className="ew-columns">
                    <div>
                      <section className="ew-panel">
                        <h2>推进与待研判</h2>
                        {issues
                          .filter(
                            (issue) => !['resolved', 'excluded'].includes(issue.status) && !needsDecision(issue),
                          )
                          .slice(0, 4)
                          .map(row)}
                      </section>
                      {issues.some((i) => i.status === 'resolved') && (
                        <section className="ew-panel">
                          <h2>近期成果</h2>
                          {issues
                            .filter((issue) => issue.status === 'resolved')
                            .slice(0, 3)
                            .map(row)}
                        </section>
                      )}
                    </div>
                    <div>
                      <section className="ew-panel">
                        <h2>责任员工动态</h2>
                        {people.map((person) => {
                          const related = issues.filter((issue) => issue.owner === person.id);
                          const recent = related
                            .flatMap((issue) => issue.actions.map((action) => ({ ...action, issue })))
                            .sort((a, b) => b.created_at - a.created_at)[0];
                          return (
                            <div key={person.id}>
                              <button onClick={() => navigate({ employee: person.id })}>{person.name}</button>
                              <p>
                                {recent
                                  ? `${recent.kind === 'decision' ? '本人决定已记录' : recent.kind === 'discuss' ? '讨论已登记' : '发起已确认'} · ${issueTitle(recent.issue)}`
                                  : `${related.length}项问题 · ${related.filter((issue) => issue.status === 'resolved').length}项已解决`}
                              </p>
                            </div>
                          );
                        })}
                      </section>
                      <section className="ew-panel">
                        <h2>客观健康</h2>
                        {people.map((person) => (
                          <button
                            className="ew-row"
                            key={person.id}
                            onClick={() => {
                              navigate({ view: 'health' });
                              setMetric(person.id);
                            }}
                          >
                            {person.name}：工作流{person.workflows} · 技能{person.usable}
                          </button>
                        ))}
                      </section>
                    </div>
                  </div>
                </>
              )}

              {view === 'results' && (
                <section className="ew-panel">
                  {issues.some((i) => i.status === 'resolved') && <h2>已验证成果</h2>}
                  {issues
                    .filter((issue) => issue.status === 'resolved')
                    .map((issue) => (
                      <article className="ew-result" key={issue.id}>
                        <small>
                          复验完成：
                          {date(
                            issue.work.find(
                              (work) => work.phase === 'verify' && parse(work.result).verification === 'pass',
                            )?.finishedAt,
                          )}{' '}
                          · {name(issue.owner)}
                        </small>
                        <button onClick={(event) => openDrawer(issue.id, event.currentTarget)}>
                          {issueTitle(issue)}
                        </button>
                        <div className="ew-comparison">
                          <div>
                            <h3>此前证据</h3>
                            <p>{compactText(parse(issue.evidence[0]?.evidence).request || issue.criteria, 160)}</p>
                          </div>
                          <div>
                            <h3>改进后交付</h3>
                            <p>{summary(issue)}</p>
                          </div>
                        </div>
                        <p>正式人工验收时间：当前接口未提供，不以问题出现时间代替。</p>
                        <p>收益、节省工时及长期复发率：未记录，不推算。</p>
                      </article>
                    ))}
                </section>
              )}
              {view === 'health' && (
                <section className="ew-panel">
                  <h2>健康快照 · {date(feed?.capturedAt)}</h2>
                  {healthPeople.map((person) => (
                    <button className="ew-row" key={person.id} onClick={() => setMetric(person.id)}>
                      <strong>{person.name}</strong>
                      <span>
                        工作流{person.workflows} · 可用技能{person.usable} · 运行{person.runs.total} / 成功
                        {person.runs.succeeded}
                      </span>
                    </button>
                  ))}
                  <p>自动化覆盖、漏跑与持续产品体验检查：未接入可核对指标，状态未知；不打分。</p>
                  <p>运行成功不是业务验收通过。零技能不直接证明业务失败。</p>
                </section>
              )}
            </>
          )}
          {tabIds.map((id) => {
            const issue = feed?.issues.find((issue) => issue.id === id);
            return issue ? (
              <div key={`${id}:${issue.owner}`} hidden={detailId !== id}>
                <IssueConversation
                  issue={issue}
                  refresh={() => refresh()}
                  composer={composer}
                  visible={detailId === id}
                />
              </div>
            ) : null;
          })}
        </div>
        <div className="ew-composer-host" ref={setComposer} />
        {!detailId && (
          <div className="ew-constant-composer">
            <OrcaComposer label="发起新的进化" placeholder="希望改善什么？" action="预览并查重" value={newDraft} max={1500} change={setNewDraft} context="发起进化 · 先查重，确认后登记" send={()=>setCreating(true)}/>
          </div>
        )}
      </section>
      {selected && rightOpen && (
        <section className="ew-right">
          <div className="ew-right-bar">
            <div role="tablist" aria-label="事项辅助信息">
              {[
                ['execution', '执行'],
                ['changes', '变更'],
                ['evidence', '证据'],
                ['timeline', '时间线'],
              ].map(([id, label], index) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={rightTab === id}
                  aria-label={label}
                  title={label}
                  onKeyDown={(event) => {
                    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                      event.preventDefault();
                      const next =
                        event.key === 'Home'
                          ? 0
                          : event.key === 'End'
                            ? 3
                            : (index + (event.key === 'ArrowRight' ? 1 : 3)) % 4;
                      setRightTab(['execution', 'changes', 'evidence', 'timeline'][next]);
                      event.currentTarget.parentElement
                        ?.querySelectorAll<HTMLButtonElement>('button')
                        [next]?.focus();
                    }
                  }}
                  onClick={() => setRightTab(id)}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d={
                        [
                          'M8 5l11 7-11 7z',
                          'M5 4h10l4 4v12H5z M9 12h6 M12 9v6',
                          'M7 3h10v18H7z M10 8h4 M10 12h4 M10 16h4',
                          'M12 7v5l4 2 M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0',
                        ][index]
                      }
                    />
                  </svg>
                </button>
              ))}
            </div>
          </div>
          <div key={selected.id + rightTab} className="ew-right-content">
            <RightRecords
              key={selected.id + rightTab}
              issue={selected}
              tab={rightTab}
              people={feed?.health.people}
            />
          </div>
        </section>
      )}
      <Dialog.Root open={creating} onOpenChange={setCreating}>
        <Dialog.Portal>
          <Dialog.Overlay className="ew-overlay" />
          <Dialog.Content className="ew-dialog" aria-describedby={undefined}>
            <Dialog.Title>发起进化</Dialog.Title>
            <Dialog.Close aria-label="关闭发起">×</Dialog.Close>
            <CreateIssue
              initialRequest={newDraft}
              onComplete={async (id) => {
                await refresh();
                setCreating(false);
                setNewDraft('');
                if (innerWidth <= 900) showLeft(false);
                navigate({ issue: id });
              }}
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={Boolean(metric)} onOpenChange={(open) => !open && setMetric(undefined)}>
        <Dialog.Portal>
          <Dialog.Overlay className="ew-overlay" />
          <Dialog.Content className="ew-dialog" aria-describedby={undefined}>
            <Dialog.Title>健康指标下钻</Dialog.Title>
            <Dialog.Close aria-label="关闭指标">×</Dialog.Close>
            {feed?.health.people
              .filter((person) => person.id === metric)
              .map((person) => (
                <div key={person.id}>
                  <h2>{person.name}</h2>
                  <p>
                    启用：{person.enabled ? '是' : '否'}；工作流关联：{person.workflows}；技能绑定：
                    {person.bindings}；实际可用：{person.usable}
                  </p>
                  <p>
                    运行累计{person.runs.total}，技术成功{person.runs.succeeded}。
                  </p>
                  {person.issues.map((message, index) => (
                    <p key={index} role="alert">
                      {message}
                    </p>
                  ))}
                  {feed?.issues
                    .filter((issue) => issue.owner === person.id || issue.subject === person.id)
                    .map(row)}
                </div>
              ))}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

function RightRecords({ issue, tab, people = [] }: { issue: Issue; tab: string; people?: Person[] }) {
  if (tab === 'timeline')
    return (
      <section className="ew-panel">
        <h2>时间线与决定审计</h2>
        {[
          ...issue.work.map((work) => ({
            at: work.createdAt || 0,
            text: `${phase(work)} · ${executionLabel(work)} · ${name(work.employeeId, people)}`,
            workId: work.workId,
          })),
          ...issue.actions.map((action) => ({
            at: action.created_at,
            text:
              action.kind === 'decision'
                ? `本人决定：${parse(action.input_json).direction === 'defer' ? '暂缓' : '继续研判'}；理由：${parse(action.input_json).reason}`
                : action.kind === 'discuss'
                  ? `已发送讨论：${parse(action.input_json).message}`
                  : (changes[action.kind] ?? '确认发起'),
            workId: action.work_id,
          })),
        ]
          .sort((a, b) => a.at - b.at)
          .map((entry, index) => (
            <p key={index}>
              <small>{date(entry.at)}</small> {compactText(entry.text, 180)}{' '}
              {entry.workId && (
                <Link to={`/runs#/runs?case=${encodeURIComponent(entry.workId)}`}>查看事项</Link>
              )}
            </p>
          ))}
      </section>
    );
  if (tab === 'execution')
    return (
      <>
        <h2>执行</h2>
        {issue.work.map((work) => (
          <article key={work.workId}>
            <strong>
              {phase(work)} · {executionLabel(work)}
            </strong>
            <p>
              {name(work.employeeId, people)} · {date(work.createdAt)}
            </p>
            <Link to={`/runs#/runs?case=${encodeURIComponent(work.workId)}`}>打开原执行</Link>
            {work.error && <p role="alert">{work.error}</p>}
            <details>
              <summary>交付与原始指令</summary>
              <p>{work.purpose}</p>
              <MarkdownContent>
                {String(parse(work.result).recommendation || parse(work.result).summary || '')}
              </MarkdownContent>
            </details>
          </article>
        ))}
      </>
    );
  if (tab === 'changes') {
    const changes = issue.work
      .filter((work) => work.phase === 'implement' && work.executionStatus === 'completed' && work.result)
      .map((work) => ({
        work,
        lines: String((parse(work.result).summary || '') + '\n' + (parse(work.result).recommendation || ''))
          .split(/\n/)
          .filter(
            (line) =>
              /(技能|版本|页面|文件|工作流|\.[cm]?[jt]sx?\b|\.md\b)/.test(line) &&
              !/^(MANUSCRIPT|SITE_|node |npm |npx |实际结果|验证命令|测试)/.test(line.trim()),
          ),
      }))
      .filter((entry) => entry.lines.length);
    return (
      <>
        <h2>变更</h2>
        <p>仅提取实施交付的变更声明，不以复验摘要代替；尚未核对文件差异。</p>
        {changes.map(({ work, lines }) => (
          <article key={work.workId}>
            <Link to={`/runs#/runs?case=${encodeURIComponent(work.workId)}`}>
              实施来源 · {date(work.finishedAt)}
            </Link>
            {lines.slice(0, 6).map((line, index) => (
              <p key={index}>{compactText(line.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'), 130)}</p>
            ))}
            <details>
              <summary>完整实施交付</summary>
              <MarkdownContent>
                {String(parse(work.result).recommendation || parse(work.result).summary)}
              </MarkdownContent>
            </details>
          </article>
        ))}
      </>
    );
  }
  return (
    <>
      <h2>证据</h2>
      <p>{issue.criteria || '验收依据尚未提供。'}</p>
      {issue.evidence.map((entry, index) => (
        <details key={index}>
          <summary>来源 · {date(entry.created_at)}</summary>
          <p>{entry.source_ref}</p>
          <pre>{entry.evidence}</pre>
        </details>
      ))}
      {issue.work
        .filter((work) => work.phase === 'verify')
        .map((work) => (
          <article key={work.workId}>
            <strong>{executionLabel(work)}</strong>
            <p>{compactText(parse(work.result).summary || '等待复验交付', 180)}</p>
            <Link to={`/runs#/runs?case=${encodeURIComponent(work.workId)}`}>
              验证依据与原执行
            </Link>
            <details>
              <summary>完整验证结果</summary>
              <pre>{work.result || ''}</pre>
            </details>
          </article>
        ))}
    </>
  );
}

function CreateIssue({
  onComplete,
  initialRequest = '',
}: {
  onComplete: (id: string) => Promise<void>;
  initialRequest?: string;
}) {
  const [request, setRequest] = useState(initialRequest),
    [owner, setOwner] = useState(''),
    [existing, setExisting] = useState(''),
    [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const key = useRef(crypto.randomUUID());
  async function submit(confirm: boolean) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (confirm && preview) {
        const result = await api<{ issueId: string }>('/api/commands/evolution-confirm', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            requestId: key.current,
            previewId: preview.id,
            owner,
            existingIssueId: existing || undefined,
          }),
        });
        await onComplete(result.issueId);
      } else {
        const next = await api<Preview>('/api/commands/evolution-preview', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ requestId: crypto.randomUUID(), request }),
        });
        setPreview(next);
        setOwner(next.owner || '');
        setExisting('');
        key.current = crypto.randomUUID();
      }
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="ew-create">
      <div className="ew-create-body">
        {!preview && <p>希望改善什么？说说发生了什么、你期望的结果。</p>}
        {preview && <p style={{whiteSpace:'pre-wrap',textAlign:'right'}}>{preview.request}</p>}
        {preview && (
          <section aria-label="识别与查重结果">
            <p className="ew-preview-summary">
              {owner ? '依据员工职责及已有事项匹配推荐，可修改责任员工。' : '尚无明确责任员工，请选择。'}找到{' '}
              {preview.matches.length} 项相关事项，词项匹配不代表同一问题。
            </p>
            <FieldSelect
              label="责任员工（可纠正）"
              value={owner}
              onChange={(value) => {
                setOwner(value);
                key.current = crypto.randomUUID();
              }}
              placeholder="显式选择员工"
              options={owners}
            />
            <div className="ew-preview-matches">
              {preview.matches.map((match) => (
                <article key={match.id}>
                  <div className="ew-preview-meta">
                    <span>{match.kind === 'exact' ? '精确重复' : '疑似重复'}</span>
                    <span>
                      {match.status === 'resolved'
                        ? '已解决，只读'
                        : match.projectId !== 'everbrush'
                          ? '跨项目，只读'
                          : '可续接'}
                    </span>
                  </div>
                  <a target="_blank" rel="noopener" href={`/memory?issue=${encodeURIComponent(match.id)}`}>
                    {issueTitle(match)}
                  </a>
                  <p>
                    {match.kind === 'exact'
                      ? '规范化标题一致，需保留原事项。'
                      : '标题或证据存在词项重合，请核对实际问题。'}
                    词项覆盖 {Math.round((match.score || 0) * 100)}%。
                  </p>
                  <details>
                    <summary>完整标题与匹配依据</summary>
                    <p>{match.title}</p>
                    <p>{match.basis || '未提供进一步依据。'}</p>
                  </details>
                </article>
              ))}
            </div>
            {preview.matches.length > 0 && (
              <FieldSelect
                label="续接或独立登记"
                value={existing}
                onChange={(value) => {
                  setExisting(value);
                  if (value) setOwner(preview.matches.find((match) => match.id === value)?.owner || '');
                  key.current = crypto.randomUUID();
                }}
                options={[
                  { value: '', label: '疑似重复仍可选择独立登记' },
                  ...preview.matches
                    .filter(
                      (match) =>
                        match.projectId === 'everbrush' && !['resolved', 'excluded'].includes(match.status || ''),
                    )
                    .map((match) => ({ value: match.id, label: issueTitle(match) })),
                ]}
              />
            )}
            <details className="ew-preview-evidence">
              <summary>完整推荐依据与本次输入</summary>
              <p>{preview.basis || '未提供推荐依据。'}</p>
              <p>{preview.request}</p>
            </details>
          </section>
        )}
        {error && <p role="alert">{error}。保留输入，请核对后重试。</p>}
      </div>
      <OrcaComposer label="希望改善什么" placeholder="描述问题或补充细节…" value={request} max={1500}
        context={busy?'正在处理…':'发送后识别建议并查重'} disabled={busy} action="识别建议与查重预览"
        change={value=>{setRequest(value);setPreview(undefined)}} send={()=>void submit(false)}/>
      <footer className="ew-create-actions">
        {preview && (
          <button
            className="button"
            disabled={busy || !owner || (preview.matches.some((match) => match.kind === 'exact') && !existing)}
            onClick={() => void submit(true)}
          >
            确认登记并开始只读分析
          </button>
        )}
      </footer>
    </div>
  );
}

function IssueConversation({
  issue,
  refresh,
  composer,
  visible,
}: {
  issue: Issue;
  refresh: () => Promise<void>;
  composer: HTMLElement | null;
  visible: boolean;
}) {
  const [message, setMessage] = useState(''),
    [sent, setSent] = useState<Action>(),
    [direction, setDirection] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const key = useRef(crypto.randomUUID());
  const [copied, setCopied] = useState('');
  const chatModel = useChatModel('evolution:' + issue.id);
  const readOnly =
    issue.project_id !== 'everbrush' ||
    ['resolved', 'excluded', 'improving', 'verifying', 'monitoring'].includes(issue.status);
  const savedSent = issue.actions.find((action) => action.id === sent?.id);
  const reply = issue.work.find((work) => work.workId === savedSent?.work_id);
  const readyReply =
    reply?.executionStatus === 'completed' &&
    Boolean(parse(reply.result).summary || parse(reply.result).recommendation);
  async function command(kind: 'discuss' | 'decide') {
    if (busy || (kind === 'discuss' && chatModel.unavailable)) return;
    setBusy(true);
    setError('');
    try {
      const input =
        kind === 'discuss'
          ? { requestId: key.current, issueId: issue.id, message, model: chatModel.selected }
          : {
              requestId: key.current,
              issueId: issue.id,
              messageId: sent?.id,
              direction,
              reason: parse(sent?.input_json).message,
            };
      await api('/api/commands/evolution-' + kind, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      if (kind === 'discuss') {
        setMessage('');
        setDirection('');
        setSent({ id: key.current, input_json: JSON.stringify(input), kind, created_at: Date.now() });
      } else {
        setSent(undefined);
        setDirection('');
      }
      key.current = crypto.randomUUID();
      await refresh();
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="ew-panel">
      <h2>与{name(issue.owner)}讨论</h2>
      <p>{readOnly ? '历史讨论' : '讨论和决定仅用于分析，实施改进需要单独授权。'}</p>
      {issue.actions
        .filter((action) => action.kind === 'discuss')
        .map((action) => {
          const work = issue.work.find((entry) => entry.workId === action.work_id);
          return (
            <article className="project-chat-turn" key={action.id}>
              <div className="project-chat-question">{String(parse(action.input_json).message)}</div>
              <small>
                {name(issue.owner)} · {date(action.created_at)}{work?.model ? ' · '+work.model : ''}
              </small>
              {work?.result ? (
                <>
                  <MarkdownContent>
                    {String(parse(work.result).recommendation || parse(work.result).summary || work.result)}
                  </MarkdownContent>
                  <button
                    className="tool"
                    title="复制回复"
                    aria-label="复制回复"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(
                          String(parse(work.result).recommendation || parse(work.result).summary || work.result),
                        );
                        setCopied(action.id);
                        setTimeout(() => setCopied(''), 1800);
                      } catch {
                        setError('请手动复制回复');
                      }
                    }}
                  >
                    {copied === action.id ? (
                      '✓'
                    ) : (
                      <svg viewBox="0 0 24 24">
                        <rect x="8" y="8" width="13" height="13" rx="2" />
                        <path d="M15 5V3H3V15H5" />
                      </svg>
                    )}
                  </button>
                </>
              ) : (
                <p>{work?.error || `员工回复${state(work?.executionStatus)}，可从原执行核对。`}</p>
              )}
              {action.work_id && (
                <Link to={`/runs#/runs?case=${encodeURIComponent(action.work_id)}`}>
                  查看讨论执行
                </Link>
              )}
            </article>
          );
        })}
      {composer &&
        visible &&
        createPortal(
          <div className="ew-constant-composer">
            {readOnly ? (
              <p>{issue.project_id !== 'everbrush' ? '跨项目事项，仅可查看。' : '当前阶段仅可查看历史讨论。'}</p>
            ) : (
              <>
                <OrcaComposer label="讨论内容" placeholder={'与'+name(issue.owner)+'讨论…'} action="发送只读讨论"
                  value={message} max={1800} disabled={busy} blocked={chatModel.unavailable}
                  context={<ChatModel model={chatModel} disabled={busy}/>}
                  change={text=>{setMessage(text);setSent(undefined);key.current=crypto.randomUUID()}}
                  send={()=>void command('discuss')}/>
                <details className="ew-decision-tools">
                  <summary>决定与只读规划</summary>
                  {issue.actions
                    .filter((action) => action.kind === 'discuss')
                    .slice(-1)
                    .map((action) => (
                      <button
                        key={action.id}
                        disabled={busy}
                        onClick={() => {
                          setSent(action);
                          setDirection('');
                          key.current = crypto.randomUUID();
                        }}
                      >
                        使用最近已发送理由作决定
                      </button>
                    ))}
                  {sent && <p>本次决定依据 · {String(parse(sent.input_json).message)}</p>}
                  <FieldSelect
                    label="显式决定方向"
                    placeholder="请选择，文本不代选"
                    value={direction}
                    onChange={(value) => {
                      setDirection(value);
                      key.current = crypto.randomUUID();
                    }}
                    options={[
                      { value: 'proceed', label: '继续只读规划，不授权实施' },
                      { value: 'defer', label: '暂缓，等待条件' },
                    ]}
                  />
                  {sent && !readyReply && <p>等待所选讨论的真实完成回复；失败请核对原执行后重新发送。</p>}
                  <button
                    disabled={busy || !sent || !readyReply || !direction}
                    onClick={() => void command('decide')}
                  >
                    确认决定：
                    {direction === 'defer' ? '暂缓' : direction === 'proceed' ? '继续只读规划' : '未选择'}
                  </button>
                </details>
              </>
            )}
            {error && <p role="alert">{error}。请先回读原执行，再重试。</p>}
          </div>,
          composer,
        )}
    </section>
  );
}

