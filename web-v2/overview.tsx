import {OrcaComposer} from './components/ui/OrcaComposer';
import {OrcaRoom} from './modules/project/components/OrcaRoom';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import * as Dialog from '@radix-ui/react-dialog';
import './components/markdown/markdown-content.css';
import './overview.css';
import { MarkdownContent } from './components/markdown/MarkdownContent';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { projectApi, type ProjectOverview } from './modules/project/api';
import {
  preferenceKinds,
  type OverviewPreference,
  type PreferenceKind,
} from '../shared/project-overview-preferences';
import { Icon } from './components/icons/Icon';

const parser = unified().use(remarkParse).use(remarkGfm);
const groups = ['个人', '创意', '工作'] as const;
const actionTitles = ['选择一篇下期稿件', '抽查一篇合集的手机阅读体验'];
const topics = ['待评审事项', '项目改进建议'];
const guidance = [
  '写清读者是谁、要回答什么问题，再决定是否值得成稿。',
  '先检查长文目录和宽图在手机上是否好用，再按阅读障碍排改动。',
];

function readSections(markdown: string) {
  const root = parser.parse(markdown);
  let section = '';
  const tables = new Map<string, string[][]>();
  const notes: string[] = [];
  for (const node of root.children) {
    const source = markdown.slice(node.position?.start.offset, node.position?.end.offset);
    if (node.type === 'heading' && node.depth >= 2) section = source.slice(node.depth + 1).trim();
    if (node.type === 'table')
      tables.set(
        section,
        node.children
          .slice(1)
          .map((row) =>
            row.children.map(({ children }) =>
              children.length
                ? markdown.slice(children[0].position?.start.offset, children.at(-1)?.position?.end.offset).trim()
                : '',
            ),
          ),
      );
    if (section === '待确认是否继续' && node.type === 'list') notes.push(source);
  }
  return { tables, notes };
}

function legacyPreferences() {
  return preferenceKinds.flatMap((kind) => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('ai-work-os.project-overview.' + kind) ?? '[]');
      return Array.isArray(saved)
        ? saved
            .filter(
              (title): title is string =>
                typeof title === 'string' && Boolean(title.trim()) && title.length <= 160,
            )
            .map((title) => ({ kind, title, selected: true }))
        : [];
    } catch {
      return [];
    }
  });
}

function usePreferences(revision: number) {
  const [items, setItems] = useState<OverviewPreference[]>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const legacy = legacyPreferences();
    setError('');
    const request = projectApi.preferences(legacy, controller.signal);
    request
      .then((saved) => {
        if (controller.signal.aborted) return;
        if (legacy.length)
          for (const kind of preferenceKinds) localStorage.removeItem('ai-work-os.project-overview.' + kind);
        setItems(saved);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [revision]);
  async function save(kind: PreferenceKind, title: string, selected: boolean) {
    if (!items || saving) return;
    setSaving(true);
    setError('');
    try {
      const saved = await projectApi.savePreference({ kind, title, selected });
      setItems((current) => {
        const remaining = (current ?? []).filter((item) => item.kind !== kind || item.title !== title);
        return saved.selected ? [...remaining, saved] : remaining;
      });
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : '保存总览状态失败。');
    } finally {
      setSaving(false);
    }
  }
  return { items, error, saving, save };
}

function ConversationLink({ reference }: { reference?: string[] }) {
  const [, title, url] = reference ?? [];
  if (!url || !/^(codex:\/\/threads\/|https:\/\/chatgpt\.com\/c\/)[\da-f-]{36}$/i.test(url)) return null;
  return (
    <a className="overview-conversation" href={url} title={title}>
      {url.startsWith('codex:') ? '打开 Codex 会话' : '打开 ChatGPT 会话'}
    </a>
  );
}

function age(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '进展日期待核对';
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format();
  const days = (Date.parse(today) - Date.parse(date)) / 86_400_000;
  return days === 0 ? '今天更新' : days > 0 ? `${days} 天未更新` : '进展日期待核对';
}

function InputTopic({
  topic,
  decision = false,
  onBusy,
}: {
  topic: string;
  decision?: boolean;
  onBusy: (value: boolean) => void;
}) {
  const form=useRef<HTMLFormElement>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [caseId, setCaseId] = useState('');
  const request = useRef<{ description: string; id: string } | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!value.trim() || busy) return;
    setError('');
    setCaseId('');
    setBusy(true);
    onBusy(true);
    const description = decision
      ? `记录${topic}并给内部下一步建议，不执行外联：${value.trim()}`
      : `请评估${topic}并给下一步建议，不发布或部署：${value.trim()}`;
    if (request.current?.description !== description) request.current = { description, id: crypto.randomUUID() };
    try {
      const result = await projectApi.delegate(request.current.id, description);
      setCaseId(result.caseId ? run(result.caseId) : '/spaces?project=ai-work-os&work=' + request.current.id);
      setValue('');
      request.current = null;
    } catch (error) {
      setError(error instanceof Error ? error.message : '提交失败，请重试。');
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }
  const action = decision ? '提交决定' : '请 AI 给建议';
  const limit = Math.min(
    75,
    120 -
      topic.length -
      (decision ? '记录并给内部下一步建议，不执行外联：' : '请评估并给下一步建议，不发布或部署：').length,
  );
  return (
    <form ref={form} className="ov-form" onSubmit={submit}>
      {caseId && (
        <p role="status">
          已交办 · <a href={caseId}>查看交办记录</a>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <OrcaComposer value={value} label={action} action={action} max={Math.max(limit,0)} disabled={busy||limit<=0}
        placeholder={decision?'输入你的决定…':'输入想推进的方向…'} change={setValue} send={()=>form.current?.requestSubmit()}
        context={decision?'记录决定 · 不执行外联':'请 AI 给建议 · 不发布或部署'}/>
      {limit <= 0 && <p role="alert">标题过长，无法在交办字数限制内提交。</p>}
    </form>
  );
}
const run = (id: string) => '/runs#/runs?case=' + encodeURIComponent(id);
type Detail = {
  title: string;
  brief?: ProjectOverview['latest'];
  status?: string;
  progress?: string;
  next?: string;
  target?: string;
  date?: string;
  category?: string;
  topic?: string;
  decision?: boolean;
  kind?: PreferenceKind;
  restore?: boolean;
};
const sections = ['正在跟进', '待你决定', '待确认继续', '已移除'];
export function ProjectOverviewPage() {
  const [loading, load] = useState(true);
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<ProjectOverview>();
  const [error, setError] = useState('');
  const [group, setGroup] = useState<string>('全部');
  const preferences = usePreferences(revision);
  const titles = (kind: PreferenceKind) =>
    preferences.items?.filter((item) => item.kind === kind).map((item) => item.title) ?? [];
  const hidden = titles('hidden');
  const followed = titles('follow');
  const dismissed = titles('dismissed-decisions');
  const updating = !preferences.items || preferences.saving;

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    load(true);
    projectApi
      .overview(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message || '暂时无法读取项目总览。');
      })
      .finally(() => {
        if (!controller.signal.aborted) load(false);
      });
    return () => controller.abort();
  }, [revision]);

  const { tables, notes } = readSections(data?.markdown ?? '');
  const briefRows =
    readSections(data?.latest?.brief ?? '')
      .tables.values()
      .next().value ?? [];
  const actions = tables.get('每日维护') ?? [];
  const pending = tables.get('待确认是否继续') ?? [];
  const existing = tables.get('项目进展') ?? [];
  const pendingRows = pending
    .filter(([title]) => followed.includes(title) && !existing.some((row) => row[0] === title))
    .map(([title, category, progress, next]) => [
      title,
      category,
      '待启动',
      '',
      '确认首个可交付成果',
      progress,
      next,
    ]);
  const projects = groups.flatMap((category) =>
    [...existing, ...pendingRows].filter((row) => row[1] === category),
  );

  const references = new Map(tables.get('会话入口')?.map((row) => [row[0], row]));
  const [filter, setFilter] = useState(0),
    [query, search] = useState(''),
    [status, select] = useState(''),
    [board, toggle] = useState(false),
    [item, open] = useState<Detail>();
  const [talk,showTalk]=useState(false);
  const [submitting, setSubmitting] = useState(false);

  const anchor = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  function show(detail: Detail) {
    opener.current = document.activeElement as HTMLElement;
    open(detail);
  }
  const tracking: Detail[] = projects
    .filter(([title]) => !hidden.includes(title))
    .map(([title, category, status, date, target, progress, next]) => ({
      title,
      category,
      status,
      date,
      target,
      progress,
      next,
      kind: 'hidden',
      topic: title,
    }));
  const decisions: Detail[] = (tables.get('待你决定') ?? [])
    .filter(([title]) => !dismissed.includes(title))
    .map(([title, next]) => ({
      title,
      next,
      decision: true,
      topic: title + '的决定',
      kind: 'dismissed-decisions',
    }));
  const waiting: Detail[] = pending
    .filter(([title]) => !projects.some((row) => row[0] === title))
    .map(([title, category, progress, next]) => ({ title, category, progress, next, kind: 'follow' }));
  const removed: Detail[] = [
    ...hidden.map((title) => ({ title, kind: 'hidden' as const, status: '跟进项目', restore: true })),
    ...dismissed.map((title) => ({
      title,
      kind: 'dismissed-decisions' as const,
      status: '决定提醒',
      restore: true,
    })),
  ];
  const lists = [tracking, decisions, waiting, removed];
  const today: Detail[] = [
    ...actions
      .slice(0, 2)
      .map(([title, progress, next], i) => ({
        title,
        progress,
        next: briefRows.find((row) => row[0] === title)?.[2] || next || actionTitles[i] + '。' + guidance[i],
        topic: topics[i],
      })),
    ...(tables.get('可继续推进的工作流') ?? [])
      .filter(([title]) => !hidden.includes(title))
      .map(([title, status, next]) => ({ title, status, next, topic: title })),
  ];
  const statuses = [...new Set(tracking.map((p) => p.status))];
  const rows = lists[filter].filter(
    (p) =>
      (filter !== 0 || ((group === '全部' || p.category === group) && (!status || p.status === status))) &&
      [p.title, p.target, p.progress, p.next, p.category, p.status]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  function change(i: number) {
    setFilter(i);
    search('');
    select('');
    setGroup('全部');
    requestAnimationFrame(() => anchor.current?.scrollIntoView({ block: 'start' }));
  }
  function action(p: Detail) {
    return p.restore
      ? p.kind === 'hidden'
        ? '恢复项目'
        : '恢复提醒'
      : p.kind === 'follow'
        ? '加入项目跟进'
        : p.decision
          ? '移除提醒'
          : '从总览移除';
  }
  async function apply(p: Detail) {
    if (!p.kind) return;
    if (await preferences.save(p.kind, p.title, !p.restore)) {
      open(undefined);
      if (p.kind === 'follow' || p.restore) change(p.kind === 'dismissed-decisions' ? 1 : 0);
    }
  }
  const card = (p: Detail) => (
    <button className="ov-entry" key={p.title + p.kind} onClick={() => show(p)}>
      <strong>{p.title}</strong>
      <span>{p.next || p.progress || p.status}</span>
    </button>
  );
  const detailAction = item?.kind && (
    <button className="ov-action" disabled={updating} onClick={() => void apply(item)}>
      {action(item)}
    </button>
  );
  return (
    <div className="ov-wrap">
      <div className="row ov-title">
        <h1 className="grow">项目总览</h1>
        {data?.latest && (
          <button
            className="row ov-brief"
            onClick={() => show({ title: '最近简报', brief: data.latest })}
            title="查看最近简报"
          >
            最近简报 ·{' '}
            {new Date(data.latest.finishedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}
            <span aria-hidden="true">›</span>
          </button>
        )}
        <button
          className="tool"
          aria-label="刷新台账"
          title="刷新台账"
          disabled={preferences.saving || loading}
          onClick={() => setRevision((r) => r + 1)}
        >
          <Icon name="refresh" />
        </button>
      </div>
      {error && <p role="alert">{error}，请刷新台账重试。</p>}
      {preferences.error && <p role="alert">{preferences.error}</p>}
      {(loading || (!preferences.items && !preferences.error)) && <p role="status">正在读取项目台账…</p>}
      {data && preferences.items && (
        <>
          <div className="ov-metrics">
            {sections.map((s, i) => (
              <button key={s} aria-pressed={filter === i} onClick={() => change(i)}>
                <span>{s}</span>
                <b>{lists[i].length}</b>
              </button>
            ))}
          </div>
          <div className="ov-focus">
            <section>
              <h2>今天可以推进</h2>
              <div className="ov-today">{today.map(card)}</div>
            </section>
            {!!decisions.length && (
              <section className="ov-decisions">
                <h2>待你决定</h2>
                {decisions.map(card)}
              </section>
            )}
          </div>
          <div ref={anchor} className="ov-list">
            <div className="row ov-options">
              <h2>
                {filter ? sections[filter] : '跟进项目'} <small>{rows.length}</small>
              </h2>
              {filter === 0 && (
                <div className="row ov-groups">
                  {['全部', ...groups].map((g) => (
                    <button key={g} aria-pressed={group === g} onClick={() => setGroup(g)}>
                      {g}
                    </button>
                  ))}
                </div>
              )}
              <input
                type="search"
                value={query}
                aria-label="搜索总览"
                placeholder="搜索项目、进展、下一步"
                onChange={(e) => search(e.target.value)}
              />
              {!filter && (
                <>
                  <select aria-label="项目状态" value={status} onChange={(e) => select(e.target.value)}>
                    <option value="">全部状态</option>
                    {statuses.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                  <button
                    className="tool"
                    aria-label={board ? '切换到列表' : '切换到看板'}
                    title={board ? '切换到列表' : '切换到看板'}
                    onClick={() => toggle(!board)}
                  >
                    <svg viewBox="0 0 24 24">
                      <path d={board ? 'M3 5h18M3 12h18M3 19h18' : 'M3 4h7v16H3z M14 4h7v11h-7z'} />
                    </svg>
                  </button>
                </>
              )}
            </div>
            {board && !filter ? (
              <div className="ov-board">
                {statuses.map((s) => {
                  const items = rows.filter((p) => p.status === s);
                  return (
                    !!items.length && (
                      <section key={s}>
                        <h3>
                          {s} · {items.length}
                        </h3>
                        {items.map((p) => (
                          <button key={p.title} onClick={() => show(p)}>
                            <strong>{p.title}</strong>
                            <span>{p.next || p.progress}</span>
                            <small>
                              {p.category} · {age(p.date || '')}
                            </small>
                          </button>
                        ))}
                      </section>
                    )
                  );
                })}
              </div>
            ) : filter ? (
              <div className="ov-alt">
                {rows.map((p) => (
                  <div className="row" key={p.title + p.kind}>
                    {card(p)}
                    {p.kind !== 'dismissed-decisions' || p.restore ? (
                      <button className="ov-action" disabled={updating} onClick={() => void apply(p)}>
                        {action(p)}
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <div className="ov-table">
                {!!rows.length && (
                  <div className="ov-line">
                    {['项目', '分类', '状态', '当前进展', '下一步', '最近更新'].map((t) => (
                      <span key={t}>{t}</span>
                    ))}
                  </div>
                )}
                {rows.map((p) => (
                  <button key={p.title} className="ov-line" onClick={() => show(p)}>
                    <strong>{p.title}</strong>
                    <span>{p.category}</span>
                    <span>{p.status}</span>
                    <span>{p.progress}</span>
                    <span>{p.next}</span>
                    <small title={p.date}>{age(p.date || '')}</small>
                  </button>
                ))}
              </div>
            )}
            {filter === 2 && notes.length > 0 && <MarkdownContent>{notes.join('\n')}</MarkdownContent>}
          </div>
        </>
      )}
      <Dialog.Root
        open={!!item}
        onOpenChange={(v) => {
          if (!v && !preferences.saving && !submitting) {showTalk(false);open(undefined)}
        }}
      >
        {item && (
          <Dialog.Portal>
            <Dialog.Overlay className="ov-shade" />
            <Dialog.Content
              className={item.brief ? 'ov-detail ov-report' : 'ov-detail'}
              aria-describedby={undefined}
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                opener.current?.focus({ preventScroll: true });
              }}
            >
              <div className="row">
                <Dialog.Title className="grow">{item.title}</Dialog.Title>
                {item.topic&&<button className="ov-action" disabled={submitting} onClick={()=>showTalk(!talk)}>{talk?"返回详情":"项目对话"}</button>}
                <Dialog.Close
                  disabled={submitting || preferences.saving}
                  className="tool"
                  aria-label="关闭详情"
                  title="关闭详情"
                >
                  ×
                </Dialog.Close>
              </div>
              {talk&&<OrcaRoom topic={item.title}/>}
              <div hidden={talk} className="ov-content">
                {item.brief && (
                  <>
                    <MarkdownContent>{item.brief.brief}</MarkdownContent>
                    <a href={run(item.brief.caseId)}>查看简报执行记录 ↗</a>
                  </>
                )}
                <small>{[item.category, item.status, item.date].filter(Boolean).join(' · ')}</small>
                {[
                  ['项目目标', item.target],
                  ['当前进展', item.progress],
                  [item.decision ? '待决定事项' : '下一步', item.next],
                ].map(
                  ([label, body]) =>
                    body && (
                      <section key={label}>
                        <h3>{label}</h3>
                        <MarkdownContent components={{ a: ({ children }) => <span>{children}</span> }}>
                          {body}
                        </MarkdownContent>
                      </section>
                    ),
                )}
                <ConversationLink reference={references.get(item.title)} />
                {preferences.error && <p role="alert">{preferences.error}</p>}
                {detailAction}
              </div>
              {item.topic && (
                <div hidden={talk}><InputTopic onBusy={setSubmitting} key={item.title} topic={item.topic} decision={item.decision} /></div>
              )}
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </Dialog.Root>
    </div>
  );
}
document.querySelector('.date time')!.textContent = new Date().toLocaleDateString('zh-CN', {
  month: 'long',
  day: 'numeric',
  weekday: 'short',
});
createRoot(document.getElementById('overview')!).render(<ProjectOverviewPage />);

