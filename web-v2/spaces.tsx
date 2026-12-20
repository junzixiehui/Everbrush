import { createRoot } from 'react-dom/client';
import { useState, useEffect, useRef } from 'react';
import { BrowserRouter, useSearchParams, useLocation } from 'react-router';
import type { WorkspaceOverview, WorkspaceProject } from '../shared/overview';
import type { CaseSummary } from '../shared/contracts';
import { api } from './infrastructure/http';
import { projectApi } from './modules/project/api';
import { ProjectSettings } from './modules/project/components/ProjectSettings';
import { AddProject } from './modules/project/components/AddProject';
import { ProjectFiles, ProjectFilePreview } from './modules/project/components/ProjectFiles';
import { ProjectChat } from './modules/project/components/ProjectChat';
import { ProjectActions } from './modules/project/components/ProjectActions';
import { ProjectSessions } from './modules/project/components/ProjectSessions';
import { SpaceWorkDetail } from './modules/project/work/SpaceWorkDetail';
import { RefreshWorkspace } from './modules/work-item/Commands';
import { signalTitle, receivedTime } from './modules/work-item/parts';
import { statuses } from './modules/goal/types';
import { displayTime } from './shared/utils/displayTime';
import './components/markdown/markdown-content.css';
import './components/ui/field-select.css';
import './modules/project/components/project-files.css';
import './modules/project/components/project-chat.css';
import './modules/execution/detail/execution-detail.css';
import './spaces.css';

const glyphs = {
  board: 'M3 4h18v16H3zM9 4v16M15 4v16',
  folder: 'M2 6h7l3 3h10v11H2z',
  plus: 'M4 12h16M12 4v16',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  left: 'M3 4h18v16H3zM9 4v16',
  right: 'M3 4h18v16H3zM15 4v16',
  close: 'M6 6l12 12M18 6L6 18',
  find: 'M17 17l5 5M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
  doc: 'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h5',
  book: 'M12 6v14M2 4q6-1 10 2 5-3 10-2v15q-5-2-10 1-5-2-10-1z',
  target: 'M21 12a9 9 0 1 1-9-9m5 9a5 5 0 1 1-5-5m0 5L22 2',
  cube: 'M12 2l10 5v10l-10 5L2 17V7zM2 7l10 5 10-5M12 12v10',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5',
  send: 'M12 20V4m-7 7 7-7 7 7',
  chat: 'M3 4h18v13H9l-6 4z',
  attach: 'M8 13l7-7a3 3 0 0 1 4 4L9 20a5 5 0 0 1-7-7L13 2',
  branch: 'M6 3v12m2 2q10 0 10-9M8 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0M20 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
};
type Glyph = keyof typeof glyphs;
function icon(name: Glyph) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={glyphs[name]} strokeWidth={name === 'more' ? 3 : 1.65} />
    </svg>
  );
}
function tool(label: string, name: Glyph, act: () => void, active?: boolean) {
  return (
    <button className="tool" type="button" aria-label={label} title={label} aria-pressed={active} onClick={act}>
      {icon(name)}
    </button>
  );
}

const stages = ['待开始', '执行中', '待验收', '已阻塞', '已完成'];
const colors = ['#9299a5', '#517dd9', '#c28127', '#c45656', '#3d9275'];
const resources = ['事项', '文件目录', '记忆与知识库', '技能', '目标'];
const symbols: Glyph[] = ['list', 'folder', 'book', 'cube', 'target'];

type Item = { id: string; title: string; time: number; stage: number; run?: CaseSummary };
type Data = Awaited<ReturnType<typeof projectApi.workspace>>;
function itemsOf(data?: Data) {
  const rows = new Map<string, Item>();
  for (const run of data?.runs ?? []) {
    const id = run.work_item_id || run.id;
    if (
      run.work_status === 'cancelled' ||
      (rows.has(id) && (!run.attention_id || rows.get(id)?.run?.attention_id))
    )
      continue;
    const stage =
      run.work_status === 'completed'
        ? 4
        : run.work_status === 'awaiting_acceptance'
          ? 2
          : ['failed', 'unknown'].includes(run.status)
            ? 3
            : run.status === 'running' || run.work_status === 'active'
              ? 1
              : 0;
    rows.set(id, {
      id,
      title: run.title,
      stage,
      time: run.work_completed_at ?? run.attention_created_at ?? run.updated_at ?? run.created_at,
      run,
    });
  }
  for (const w of data?.pending ?? []) {
    if (w.status === 'cancelled' || rows.has(w.id)) continue;
    rows.set(w.id, {
      id: w.id,
      title: w.title,
      time: w.created_at,
      stage:
        w.status === 'completed'
          ? 4
          : w.status === 'awaiting_acceptance'
            ? 2
            : String(w.status) === 'blocked'
              ? 3
              : w.status === 'active'
                ? 1
                : 0,
    });
  }
  return [...rows.values()].sort((a, b) => b.time - a.time);
}
function badge(stage: number) {
  return (
    <small className="state">
      <i style={{ background: colors[stage] }} />
      {stages[stage]}
    </small>
  );
}
type Page = {
  kind: 'home' | 'file' | 'work' | 'chat' | 'goal' | 'session' | 'actions';
  id: string;
  title: string;
};
const home: Page = { kind: 'home', id: '', title: '工作' };
const key = (page: Page) => page.kind + ':' + page.id;
const root = document.getElementById('spaces')!;
const goalLink = (id: string) => '/goals#/goals?id=' + encodeURIComponent(id);
function Workspace({
  p,
  current,
  overview,
  revision,
  initial,
}: {
  p: WorkspaceProject;
  current: boolean;
  overview: WorkspaceOverview;
  revision: number;
  initial: URLSearchParams;
}) {
  const [data, setData] = useState<Data>(),
    [error, fail] = useState(''),
    [attempt, retry] = useState(0);
  const [branch, setBranch] = useState<string | null>();
  const [board, toggle] = useState(initial.get('view') === 'board');
  const [page, view] = useState(home),
    [tabs, change] = useState<Page[]>([]);
  const [side, select] = useState(1),
    [long, more] = useState(false);
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const main = useRef<HTMLElement>(null);
  const [chats, setChats] = useState<string[]>([]);
  const deep = useRef(initial);
  const [, writeParams] = useSearchParams();
  const [ready, loaded] = useState(false);
  const [openHistory, setHistory] = useState(false);
  useEffect(() => {
    if (!current) return;
    const c = new AbortController();
    async function load() {
      try {
        const result = await projectApi.workspace(p.id, c.signal);
        if (!c.signal.aborted) {
          setData(result);
          fail('');
        }
      } catch (e) {
        if (!c.signal.aborted) fail((e as Error).message);
      }
    }
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 15000);
    if (p.path)
      projectApi
        .branches(p.id, c.signal)
        .then((r) => {
          if (!c.signal.aborted) setBranch(r.current);
        })
        .catch(() => {
          if (!c.signal.aborted) setBranch(null);
        });
    return () => {
      c.abort();
      clearInterval(timer);
    };
  }, [p.id, p.path, current, revision, attempt]);
  const items = itemsOf(data);
  const selected = items.find((i) => i.id === page.id);
  const source =
    selected && overview.signals.find((s) => s.id === selected.run?.signal_id || s.routed_work_id === selected.id);
  function open(next: Page) {
    if (next.kind !== 'home') change((prev) => (prev.some((t) => key(t) === key(next)) ? prev : [...prev, next]));
    if (next.kind === 'work' || (next.kind === 'chat' && next.id))
      setChats((prev) => (prev.includes(next.id) ? prev : [...prev, next.id]));
    view(next);
    root.classList.remove('mobile-right');
  }
  function work(row: Item) {
    open({ kind: 'work', id: row.id, title: row.title });
  }
  function chat(id = '') {
    open({
      kind: 'chat',
      id,
      title: id ? '事项会话 · ' + (items.find((i) => i.id === id)?.title ?? '事项') : '项目会话',
    });
  }
  useEffect(() => {
    if (ready || !data) return;
    const q = deep.current,
      w = q.get('work'),
      g = q.get('goal'),
      session = q.get('session');
    const file = q.get('file');
    if (file) open({ kind: 'file', id: file, title: file.split('/').at(-1)! });
    else if (q.get('chat') === 'project') chat();
    else if (w && q.get('chat') === 'work') chat(w);
    else if (w) open({ kind: 'work', id: w, title: items.find((i) => i.id === w)?.title ?? '事项' });
    else if (g) open({ kind: 'goal', id: g, title: p.goals.find((i) => i.id === g)?.title ?? '目标' });
    else if (session) open({ kind: 'session', id: session, title: '历史会话' });
    else if (q.get('actions')) open({ kind: 'actions', id: '', title: '里程碑' });
    loaded(true);
  }, [data, ready]);
  useEffect(() => {
    if (!ready || !current) return;
    const q = new URLSearchParams({ project: p.id });
    if (board) q.set('view', 'board');
    if (page.kind === 'chat') {
      q.set('chat', page.id ? 'work' : 'project');
      if (page.id) q.set('work', page.id);
    } else if (page.kind !== 'home') q.set(page.kind, page.id || '1');
    if (q.toString() !== location.search.slice(1)) writeParams(q, { replace: true });
  }, [page, current, ready, board, p.id]);
  useEffect(() => {
    if (!current) return;
    main.current
      ?.querySelector('.tabs [aria-pressed=true]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const area = main.current?.querySelector('.reading');
    if (area) area.scrollTop = page.kind === 'chat' ? area.scrollHeight : 0;
  }, [page, current, board]);
  const focusWork = page.kind === 'work' || page.kind === 'chat' ? page.id : '';
  const toggleRight = () => root.classList.toggle(innerWidth <= 1050 ? 'mobile-right' : 'hide-right');
  function row(i: Item) {
    return (
      <button key={i.id} className="workrow row" onClick={() => work(i)}>
        {badge(i.stage)}
        <span className="grow">{i.title}</span>
        <small>{displayTime(i.time)}</small>
      </button>
    );
  }
  function group(title: string, rows: Item[]) {
    return (
      rows.length > 0 && (
        <>
          <h3>{title}</h3>
          {rows.map(row)}
        </>
      )
    );
  }
  function goal(g: WorkspaceProject['goals'][number]) {
    return (
      <button key={g.id} className="goal row" onClick={() => open({ kind: 'goal', id: g.id, title: g.title })}>
        {icon('target')}
        <strong className="grow">{g.title}</strong>
        <small>{statuses[g.status] || g.status}</small>
      </button>
    );
  }
  const completed = items.filter((i) => i.stage === 4);
  const workView = board ? (
    <div className="lanes">
      {stages.map((s, i) => {
        const rows = items.filter((t) => t.stage === i);
        return (
          <div key={s}>
            <div className="row">
              {badge(i)}
              <small>{rows.length}</small>
            </div>
            {rows.map((t) => (
              <button key={t.id} onClick={() => work(t)}>
                {t.title}
                <small>
                  {t.run?.employee_name} {displayTime(t.time)}
                </small>
              </button>
            ))}
          </div>
        );
      })}
    </div>
  ) : (
    <>
      {p.purpose && <p className="project-intro">{p.purpose}</p>}
      {p.goals.length > 0 && (
        <>
          <h3>项目目标</h3>
          {p.goals.map(goal)}
        </>
      )}
      {group(
        '待决定事项',
        items.filter((i) => i.stage === 2 || i.stage === 3),
      )}
      {group(
        '进行中的工作',
        items.filter((i) => i.stage === 1),
      )}
      {group(
        '待开始',
        items.filter((i) => i.stage === 0),
      )}
      {group('近期交付', openHistory ? completed : completed.slice(0, 5))}
      {completed.length > 5 && (
        <button className="link" onClick={() => setHistory(!openHistory)}>
          {openHistory ? '收起' : '全部交付'}
        </button>
      )}
    </>
  );
  return (
    <div className="project-body" hidden={!current}>
      <section ref={main} className="project-main">
        <div className="row project-heading">
          <h1 className="grow">{p.name}</h1>
          {(!!p.checkpoints?.length || !!p.workReports?.length) && (
            <button className="link" onClick={() => open({ kind: 'actions', title: '里程碑', id: '' })}>
              里程碑
            </button>
          )}
          {tool(board ? '切换到工作概览' : '切换到事项泳道', board ? 'list' : 'board', () => {
            toggle(!board);
            view(home);
          })}
          {tool('项目会话', 'chat', () => chat())}
          {tool('切换项目资源', 'right', toggleRight)}
        </div>
        {tabs.length > 0 && (
          <div className="tabs">
            {[home, ...tabs].map((t) => (
              <div className="row" key={key(t)}>
                <button
                  aria-pressed={key(t) === key(page)}
                  title={t.id && t.kind === 'file' ? t.id : t.title}
                  onClick={() => open(t)}
                >
                  {t.kind === 'home' && board ? '事项泳道' : t.title}
                </button>
                {t.kind !== 'home' &&
                  tool('关闭 ' + t.title, 'close', () => {
                    change(tabs.filter((x) => key(x) !== key(t)));
                    if (key(t) === key(page)) view(home);
                  })}
              </div>
            ))}
          </div>
        )}
        {error && (
          <p role="alert">
            事项读取失败 · {error} <button onClick={() => retry((n) => n + 1)}>重试</button>
          </p>
        )}
        <div className="reading project-center-content">
          {page.kind === 'home' ? (
            data ? (
              workView
            ) : (
              !error && <p role="status">正在读取项目事项…</p>
            )
          ) : page.kind === 'file' ? (
            <ProjectFilePreview key={page.id} projectId={p.id} path={page.id} />
          ) : page.kind === 'actions' ? (
            <ProjectActions project={p} />
          ) : page.kind === 'session' ? (
            <ProjectSessions projectId={p.id} selectedId={page.id || null} />
          ) : page.kind === 'goal' ? (
            <>
              <h2>{page.title}</h2>
              <p>{statuses[p.goals.find((g) => g.id === page.id)?.status ?? '']}</p>
              <a href={goalLink(page.id)}>打开目标</a>
            </>
          ) : page.kind === 'work' ? (
            selected ? (
              <article className="project-detail-document">
                <div className="row spread">
                  <h2 className="grow">{selected.title}</h2>
                  <button className="link" onClick={() => chat(selected.id)}>
                    接着聊
                  </button>
                </div>
                {selected.run ? (
                  <SpaceWorkDetail
                    key={selected.id}
                    work={selected.run}
                    runs={data!.runs.filter((r) => (r.work_item_id || r.id) === selected.id)}
                  />
                ) : (
                  <p>{stages[selected.stage]}</p>
                )}
                {(source || selected.run?.signal_id) && (
                  <section>
                    <h3>来源信号</h3>
                    <a
                      href={
                        '/signals#/signals?signal=' +
                        encodeURIComponent(source?.id ?? selected.run!.signal_id!)
                      }
                    >
                      {source ? signalTitle(source, 40) : '查看来源信号'}
                    </a>
                    {source && (
                      <>
                        <p>
                          {source.source_name} · {receivedTime(source)}
                        </p>
                        <p>{source.payload.content}</p>
                      </>
                    )}
                  </section>
                )}
              </article>
            ) : (
              <p role="alert">找不到此项目的事项。</p>
            )
          ) : null}
          {['', ...chats].map((id) => (
            <ProjectChat
              key={id}
              project={p}
              branch={branch}
              workId={id || undefined}
              workTitle={id ? items.find((i) => i.id === id)?.title : undefined}
              visible={current && focusWork === id}
              showTranscript={page.kind === 'chat' && page.id === id}
              composer={dock}
              onOpen={() => chat(id)}
            />
          ))}
        </div>
        <div className="project-chat-dock" ref={setDock} />
      </section>
      <section className="resources">
        <div className="row spread">
          {resources.map((s, i) => tool(s, symbols[i], () => select(i), side === i))}
        </div>
        <div className="row spread">
          <h3>{resources[side]}</h3>
          {side === 0 && (
            <button className="link" onClick={() => more(!long)}>
              {long ? '最近 30 天' : '最近 7 天'}
            </button>
          )}
        </div>
        {side === 0 ? (
          <>
            <button className="link" onClick={() => open({ kind: 'session', id: '', title: '历史会话' })}>
              历史会话
            </button>
            {stages.map((s, n) => {
              const rows = items.filter((i) => i.stage === n && i.time >= Date.now() - (long ? 30 : 7) * 86400000);
              return (
                rows.length > 0 && (
                  <section key={s}>
                    <h4>
                      {s} · {rows.length}
                    </h4>
                    {rows.map((i) => (
                      <button className="item" key={i.id} onClick={() => work(i)}>
                        {i.title}
                        <small>{displayTime(i.time)}</small>
                      </button>
                    ))}
                  </section>
                )
              );
            })}
          </>
        ) : side === 4 ? (
          p.goals.map(goal)
        ) : (
          <ProjectFiles
            key={side}
            projectId={p.id}
            path={p.path}
            tab={side === 1 ? 'directory' : side === 2 ? 'knowledge' : 'skills'}
            selected={page.kind === 'file' ? page.id : ''}
            onSelect={(id) => open({ kind: 'file', id, title: id.split('/').at(-1)! })}
          />
        )}
      </section>
    </div>
  );
}

function App() {
  const [overview, setOverview] = useState<WorkspaceOverview>();
  const [params, setParams] = useSearchParams();
  const { pathname, search: routeQuery } = useLocation();
  const [revision, revise] = useState(0),
    [error, fail] = useState(''),
    [query, search] = useState('');
  const [visited, remember] = useState<string[]>([]);
  const projects = overview?.projects ?? [];
  const id = params.get('project') ?? projects.find((p) => p.id === 'ai-work-os')?.id ?? projects[0]?.id;
  useEffect(() => {
    if (pathname !== '/spaces')
      location.replace(pathname === '/now' ? '/' : (['/runs','/signals'].includes(pathname) ? pathname+'#' : '/runs#') + pathname + routeQuery);
  }, [pathname, routeQuery]);
  function refresh() {
    revise((n) => n + 1);
  }
  useEffect(() => {
    const c = new AbortController();
    fail('');
    api<WorkspaceOverview>('/api/overview', { signal: c.signal })
      .then((v) => {
        if (!c.signal.aborted) setOverview(v);
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message);
      });
    return () => c.abort();
  }, [revision]);
  useEffect(() => {
    if (id) remember((ids) => (ids.includes(id) ? ids : [...ids, id]));
  }, [id]);
  function close() {
    root.classList.remove('mobile-left', 'mobile-right');
  }
  useEffect(() => {
    function dismiss(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('[role=dialog],[role=menu]')) close();
    }
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, []);
  function choose(id: string) {
    setParams({ project: id });
    close();
  }
  function toggle() {
    root.classList.remove('mobile-right');
    root.classList.toggle(innerWidth <= 800 ? 'mobile-left' : 'hide-left');
  }
  return (
    <RefreshWorkspace.Provider value={refresh}>
      <div className="project-switch">{tool('切换项目列表', 'left', toggle)}</div>
      <div className="project-list">
        <div className="row spread">
          <h2>项目</h2>
          <AddProject
            onAdded={(id) => {
              search('');
              choose(id);
            }}
          />
        </div>
        <label className="row search">
          {icon('find')}
          <input
            className="grow"
            type="search"
            placeholder="搜索项目"
            aria-label="搜索项目"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        {projects
          .filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()))
          .map((p) => (
            <div className="row project-choice" key={p.id} data-on={p.id === id}>
              <button className="row grow" title={p.name} onClick={() => choose(p.id)}>
                {icon('folder')}
                <span>{p.name}</span>
              </button>
              <ProjectSettings
                id={p.id}
                name={p.name}
                purpose={p.purpose}
                onDeleted={() => {
                  if (p.id === id) setParams({});
                }}
              />
            </div>
          ))}
      </div>
      {error && (
        <p role="alert">
          {error}
          <button onClick={refresh}>重试</button>
        </p>
      )}
      {!overview && !error && <p role="status">正在读取项目…</p>}
      {overview &&
        projects
          .filter((p) => p.id === id || visited.includes(p.id))
          .map((p) => (
            <Workspace
              key={p.id}
              p={p}
              current={p.id === id}
              overview={overview}
              revision={revision}
              initial={params}
            />
          ))}
      {overview && id && !projects.some((p) => p.id === id) && (
        <p role="status">
          项目不存在或已经移除。<button onClick={() => setParams({})}>返回项目</button>
        </p>
      )}
      <button className="shade" aria-label="收起面板" onClick={close} />
    </RefreshWorkspace.Provider>
  );
}
document.querySelector('.date time')!.textContent = new Date().toLocaleDateString('zh-CN', {
  month: 'long',
  day: 'numeric',
  weekday: 'short',
});
createRoot(root).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
);
