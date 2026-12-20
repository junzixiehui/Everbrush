import { createRoot } from 'react-dom/client';
import { useState, useEffect, useRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { BrowserRouter, useSearchParams } from 'react-router';
import { MarkdownContent } from './components/markdown/MarkdownContent';
import { FieldSelect } from './components/ui/FieldSelect';
import './components/markdown/markdown-content.css';
import './components/ui/field-select.css';
import './knowledge.css';

import {
  knowledgeDocuments,
  type KnowledgeDirectory,
  type KnowledgeKind,
  type KnowledgeCatalog,
  type KnowledgeCard,
  type KnowledgeDocument,
  type KnowledgeUsage,
} from '../shared/knowledge-cards';
import { knowledgeCardApi } from './modules/knowledge/cards/api';
import {
  KnowledgeCardEditor,
  CollectSkillDialog,
  type EditorMode,
} from './modules/knowledge/cards/KnowledgeCardEditor';
import { api } from './infrastructure/http';

function NewDirectory({
  onClose,
  onSaved,
  onRestoreFocus,
}: {
  onClose: () => void;
  onSaved: (value: KnowledgeDirectory) => void;
  onRestoreFocus: () => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    setBusy(true);
    setError('');
    try {
      const directory = await knowledgeCardApi.createDirectory(name);
      onSaved(directory);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="evidence-overlay" />
        <Dialog.Content
          className="command-dialog"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            onRestoreFocus();
          }}
        >
          <Dialog.Title>新增功能目录</Dialog.Title>
          <Dialog.Description>按知识的使用场景命名，例如「UI 审核」。</Dialog.Description>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label>
              目录名称
              <input required maxLength={40} value={name} onChange={(event) => setName(event.target.value)} />
            </label>
            {error && <p role="alert">{error}</p>}
            <div className="actions">
              <Dialog.Close className="quiet" disabled={busy}>
                取消
              </Dialog.Close>
              <button type="submit" className="button primary" disabled={busy}>
                {busy ? '正在创建…' : '创建目录'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const icons = {
  plus: 'M12 4v16M4 12h16',
  folder: 'M3 5h7l2 3h9v12H3z',
  expand: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
  close: 'M5 5l14 14M19 5L5 19',
  edit: 'M4 16L16 4l4 4L8 20H4zM14 6l4 4',
  search: 'M17 17l5 5 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0',
  copy: 'M9 9h11v12H9zM5 15H3V3h11v2',
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
};
function icon(name: keyof typeof icons) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={icons[name]} />
    </svg>
  );
}
function tool(label: string, name: keyof typeof icons, click: () => void) {
  return (
    <button className="tool" title={label} aria-label={label} onClick={click}>
      {icon(name)}
    </button>
  );
}
const options = (list: string[]) => list.map((value) => ({ value, label: value }));

const kinds = Object.keys(knowledgeDocuments) as KnowledgeKind[];
const statuses = {
  pending: '待验收',
  returned: '待补充',
  publishing: '待写入',
  rejected: '已拒绝',
  accepted: '验收通过',
};
type Selection = { directoryId: string; kind: KnowledgeKind };
type Confirmed = {
  id: string;
  title: string;
  content: string;
  applicability: string;
  verification: string;
  project_id?: string;
  receipt_json?: string;
  decision_json?: string;
  placement_status?: string;
  placement_reason?: string;
};
function parse<T>(json?: string): T | undefined {
  try {
    return json ? JSON.parse(json) : undefined;
  } catch {
    return undefined;
  }
}
function receipt(row: Confirmed) {
  return parse<{ location: string; version: number }>(row.receipt_json);
}
function ConfirmedList({ query }: { query: string }) {
  const [items, setItems] = useState<Confirmed[]>();
  const [error, fail] = useState('');
  const [version, retry] = useState(0);
  const [record, open] = useState<Confirmed>();
  const origin = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const c = new AbortController();
    fail('');
    api<{ items: Confirmed[] }>('/api/v2/learning?status=approved&kind=knowledge', { signal: c.signal })
      .then((v) => {
        if (!c.signal.aborted) setItems(v.items);
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message);
      });
    return () => c.abort();
  }, [version]);
  const saved = record && receipt(record);
  const decision = parse<{ medium: string; scopeLabel: string; nature: string }>(record?.decision_json);
  if (error)
    return (
      <p role="alert">
        {error} <button onClick={() => retry((n) => n + 1)}>重试</button>
      </p>
    );
  if (!items) return <p role="status">正在读取已确认的沉淀…</p>;
  return (
    <div>
      <h2>已确认的沉淀</h2>
      {items
        .filter((t) =>
          [t.title, t.content, t.applicability, t.verification, receipt(t)?.location]
            .join(' ')
            .toLowerCase()
            .includes(query),
        )
        .map((t) => {
          const saved = receipt(t);
          return (
            <button
              className="row kb-record"
              key={t.id}
              onClick={(e) => {
                origin.current = e.currentTarget;
                open(t);
              }}
            >
              {icon('book')}
              <span className="grow">
                <strong>{t.title}</strong>
                <small>自进化 · {t.project_id ? '项目' : '个人'}</small>
              </span>
              <small>{saved ? '第 ' + saved.version + ' 版' : '无保存回执'}</small>›
            </button>
          );
        })}
      {record && (
        <Dialog.Root
          open
          onOpenChange={(v) => {
            if (!v) open(undefined);
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="kb-shade" />
            <Dialog.Content
              className="kb-modal"
              aria-describedby={undefined}
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                origin.current?.focus();
              }}
            >
              <div className="row">
                <Dialog.Title className="grow">{record.title}</Dialog.Title>
                <Dialog.Close className="tool" title="关闭" aria-label="关闭">
                  {icon('close')}
                </Dialog.Close>
              </div>
              <p className="kb-text">{record.content}</p>
              {record.applicability && <p>适用条件 · {record.applicability}</p>}
              {record.verification && <p>验证方式 · {record.verification}</p>}
              <p>来源 · 自进化 / {record.project_id ? '项目' : '个人'}</p>
              {decision && (
                <p>
                  {decision.medium === 'document' ? '独立文档' : '数据库片段'} · {decision.scopeLabel}
                </p>
              )}
              {saved ? (
                <p>
                  已保存 · 第 {saved.version} 版<br />
                  <a
                    href={'/api/v2/learning/' + encodeURIComponent(record.id) + '/file'}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {saved.location}
                  </a>
                </p>
              ) : (
                <p>{record.placement_reason || '已确认，暂无保存回执，无法核实保存位置。'}</p>
              )}
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </div>
  );
}

function Reader({
  directory,
  kind,
  change,
  write,
}: {
  directory: KnowledgeDirectory;
  kind: KnowledgeKind;
  change: (k: KnowledgeKind) => void;
  write: () => void;
}) {
  const [doc, setDoc] = useState<KnowledgeDocument>();
  const [usage, setUsage] = useState<KnowledgeUsage>();
  const [error, fail] = useState(''),
    [usageError, usageFail] = useState('');
  const [version, retry] = useState(0),
    [check, recheck] = useState(0);
  const [source, raw] = useState(false),
    [full, expand] = useState(false),
    [notice, tell] = useState('');
  const directoryId = directory.id;
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const c = new AbortController();
    fail('');
    setDoc(undefined);
    tell('');
    knowledgeCardApi
      .document({ directoryId, kind }, c.signal)
      .then((d) => {
        if (!c.signal.aborted) setDoc(d);
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message);
      });
    return () => c.abort();
  }, [directoryId, kind, version]);
  useEffect(() => {
    const c = new AbortController();
    usageFail('');
    setUsage(undefined);
    knowledgeCardApi
      .usage({ directoryId, kind }, c.signal)
      .then((u) => {
        if (!c.signal.aborted) setUsage(u);
      })
      .catch((e) => {
        if (!c.signal.aborted) usageFail(e.message);
      });
    return () => c.abort();
  }, [directoryId, kind, check]);
  const ready = doc && !error;
  const reader = (
    <div className="kb-reader">
      <div className="row kb-top">
        <h2 className="grow">{directory.name}</h2>
        <div className="row segment">
          {['预览', '原文'].map((s, i) => (
            <button key={s} aria-pressed={source === !!i} onClick={() => raw(!!i)}>
              {s}
            </button>
          ))}
        </div>
        {!full && (
          <>
            {ready && tool('写入当前文档', 'edit', write)}
            {tool('全屏阅读', 'expand', () => {
              opener.current = document.activeElement as HTMLElement;
              expand(true);
            })}
          </>
        )}
      </div>
      <div className="row kb-types">
        {kinds.map((k) => (
          <button key={k} aria-pressed={kind === k} onClick={() => change(k)}>
            {knowledgeDocuments[k].label}
          </button>
        ))}
      </div>
      {error ? (
        <p role="alert">
          {error} <button onClick={() => retry((n) => n + 1)}>重试</button>
        </p>
      ) : !doc ? (
        <p role="status">正在读取文档…</p>
      ) : (
        <>
          <details>
            <summary>文件与引用</summary>
            <div className="row">
              <span className="grow">{doc.path}</span>
              {tool('复制文件路径', 'copy', async () => {
                try {
                  await navigator.clipboard.writeText(doc.path);
                  tell('已复制文件路径');
                } catch {
                  tell('复制失败，请手动选择路径。');
                }
              })}
            </div>
            {notice && <p role="status">{notice}</p>}
            {usageError ? (
              <p role="alert">{usageError}</p>
            ) : !usage ? (
              <p>正在检查引用…</p>
            ) : (
              <>
                {!!usage.skills.length && <p>引用技能 · {usage.skills.join('、')}</p>}
                {!!usage.agents.length && <p>引用 Agent · {usage.agents.join('、')}</p>}
                {!usage.skills.length && !usage.agents.length && <p>未发现显式引用</p>}
                {!!usage.skippedSkills && <p>{usage.skippedSkills} 个技能入口未能核对</p>}
              </>
            )}
            <button disabled={!usage && !usageError} onClick={() => recheck((n) => n + 1)}>
              重新检查
            </button>
          </details>
          {source ? (
            <pre>{doc.content}</pre>
          ) : (
            doc.count > 0 && (
              <MarkdownContent
                disallowedElements={['img']}
                components={{ a: ({ children }) => <span>{children}</span> }}
              >
                {doc.content}
              </MarkdownContent>
            )
          )}
        </>
      )}
    </div>
  );
  return full ? (
    <Dialog.Root open onOpenChange={expand}>
      <Dialog.Portal>
        <Dialog.Content
          className="kb-modal kb-full"
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            opener.current?.focus();
          }}
        >
          <div className="row">
            <Dialog.Title className="grow">全屏阅读</Dialog.Title>
            <Dialog.Close className="tool" title="关闭" aria-label="关闭">
              {icon('close')}
            </Dialog.Close>
          </div>
          {reader}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  ) : (
    reader
  );
}

function App() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('view') === 'confirmed' ? 2 : params.get('view') === 'cards' ? 1 : 0;
  const [catalog, setCatalog] = useState<KnowledgeCatalog>();
  const [selected, select] = useState<Selection>({ directoryId: 'ui-review', kind: 'principle' });
  const [error, fail] = useState(''),
    [notice, tell] = useState(''),
    [revision, reload] = useState(0);
  const [query, search] = useState(''),
    [status, filter] = useState('全部状态'),
    [type, setType] = useState('全部类型');
  const [collapsed, collapse] = useState(false);
  const [editor, setEditor] = useState<{ mode: EditorMode; card?: KnowledgeCard }>();
  const [modal, show] = useState(''),
    [closing, setClosing] = useState<KnowledgeCard>(),
    [busy, setBusy] = useState(false),
    [closeError, closeFail] = useState('');
  const origin = useRef<HTMLElement | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focus = () => {
      if (innerWidth <= 800) document.body.classList.remove('fold');
      input.current?.focus();
    };
    const hotkey = (e: KeyboardEvent) => {
      if (!document.querySelector('[role=dialog]') && (e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        focus();
      }
    };
    document.getElementById('search')!.onclick = focus;
    document.addEventListener('keydown', hotkey);
    return () => document.removeEventListener('keydown', hotkey);
  }, []);

  useEffect(() => {
    const c = new AbortController();
    fail('');
    knowledgeCardApi
      .catalog(c.signal)
      .then((data) => {
        if (c.signal.aborted) return;
        setCatalog(data);
        select((s) =>
          data.directories.some((d) => d.id === s.directoryId) || !data.directories.length
            ? s
            : { ...s, directoryId: data.directories[0].id },
        );
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message);
      });
    return () => c.abort();
  }, [revision]);
  const term = query.trim().toLowerCase(),
    dirs = catalog?.directories ?? [];
  const dir = dirs.find((d) => d.id === selected.directoryId);
  const cards = (catalog?.cards ?? []).filter(
    (c) =>
      (type === '全部类型' || knowledgeDocuments[c.kind].label === type) &&
      (status === '全部状态' || statuses[c.status] === status) &&
      [c.title, c.source, c.body, c.reference, c.applicability, knowledgeDocuments[c.kind].label]
        .join(' ')
        .toLowerCase()
        .includes(term),
  );
  function open(name: string) {
    origin.current = document.activeElement as HTMLElement;
    show(name);
  }
  function edit(mode: EditorMode, card?: KnowledgeCard) {
    origin.current = document.activeElement as HTMLElement;
    setEditor({ mode, card });
  }
  function restore() {
    (origin.current?.isConnected ? origin.current : input.current)?.focus({ preventScroll: true });
  }
  function finish(message: string) {
    tell(message);
    show('');
    reload((n) => n + 1);
  }
  function reset() {
    search('');
    filter('全部状态');
    setType('全部类型');
  }
  function saved(target?: Selection, advance = false) {
    const next =
      advance && editor?.card
        ? cards.slice(cards.findIndex((c) => c.id === editor.card?.id) + 1).find((c) => c.status === 'pending')
        : undefined;
    setEditor(next ? { card: next, mode: 'review' } : undefined);
    if (target) select(target);
    if (editor?.mode === 'manual') reset();
    finish(
      (target
        ? '已写入 ' +
          dirs.find((d) => d.id === target.directoryId)?.name +
          ' / ' +
          knowledgeDocuments[target.kind].file
        : advance
          ? '已移除卡片'
          : editor?.mode === 'manual'
            ? '已新增卡片'
            : '审核状态已更新') + (advance && !next ? '，没有下一张待验收卡片。' : '。'),
    );
  }
  async function close() {
    if (busy || !closing) return;
    setBusy(true);
    closeFail('');
    try {
      await knowledgeCardApi.close(closing.id);
      setClosing(undefined);
      finish('已关闭「' + closing.title + '」。');
    } catch (e) {
      closeFail((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="row">
        <h1 className="grow">知识库</h1>
        {tab === 1 && (
          <>
            <button className="filter" onClick={() => open('collect')}>
              从本地技能收集
            </button>
            {catalog && tool('新增卡片', 'plus', () => edit('manual'))}
          </>
        )}
      </div>
      <div className="tabs">
        {['知识文档', '收集卡片', '已确认的沉淀'].map((title, i) => (
          <button
            key={title}
            aria-pressed={tab === i}
            onClick={() => {
              setParams(i ? { view: i === 1 ? 'cards' : 'confirmed' } : {});
              tell('');
              search('');
            }}
          >
            {title}
            {i === 1 && catalog && <span>{catalog.cards.length}</span>}
          </button>
        ))}
      </div>
      <div className="row kb-filters">
        <label className="row grow">
          {icon('search')}
          <input
            className="grow"
            ref={input}
            type="search"
            aria-label="搜索知识库"
            placeholder={['搜索目录或文件名', '搜索卡片、来源或适用对象', '搜索已确认的知识'][tab]}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        {tab === 1 && (
          <>
            <FieldSelect
              compact
              label="状态"
              value={status}
              onChange={filter}
              options={options(['全部状态', '待验收', '待补充', '待写入', '已拒绝'])}
            />
            <FieldSelect
              compact
              label="类型"
              value={type}
              onChange={setType}
              options={options(['全部类型', ...kinds.map((k) => knowledgeDocuments[k].label)])}
            />
          </>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
      {tab !== 2 &&
        (error ? (
          <p role="alert">
            {error} <button onClick={() => reload((v) => v + 1)}>重试</button>
          </p>
        ) : (
          !catalog && <p role="status">正在读取知识库…</p>
        ))}
      {tab === 0 && (
        <div className="kb-layout">
          <div className="kb-tree">
            <div className="row">
              <button className="grow" aria-expanded={!collapsed} onClick={() => collapse(!collapsed)}>
                功能目录 {collapsed ? '›' : '⌄'}
              </button>
              {tool('新增目录', 'plus', () => open('new'))}
            </div>
            {!collapsed &&
              dirs
                .filter(
                  (d) =>
                    d.name.toLowerCase().includes(term) ||
                    kinds.some((k) => knowledgeDocuments[k].file.includes(term)),
                )
                .map((d) => (
                  <button
                    className="row"
                    key={d.id}
                    aria-pressed={selected.directoryId === d.id}
                    onClick={() => {
                      select({
                        directoryId: d.id,
                        kind:
                          (term && kinds.find((k) => knowledgeDocuments[k].file.includes(term))) || selected.kind,
                      });
                      tell('');
                    }}
                  >
                    {icon('folder')}
                    {d.name}
                  </button>
                ))}
          </div>
          {dir && (
            <Reader
              key={dir.id + revision}
              directory={dir}
              kind={selected.kind}
              change={(kind) => {
                select({ ...selected, kind });
                tell('');
              }}
              write={() => edit('direct')}
            />
          )}
        </div>
      )}
      {tab === 1 && (
        <div className="kb-grid">
          {cards.map((c) => (
            <article className="card" key={c.id}>
              <div className="row spread">
                <span className="tag">{statuses[c.status]}</span>
                <span className="badge">{knowledgeDocuments[c.kind].label}</span>
              </div>
              <h2 className="title">{c.title}</h2>
              <p className="summary">{c.body || c.reference}</p>
              {c.applicability && <small>适用 · {c.applicability}</small>}
              <div className="row">
                <small className="grow">{c.source || '手动录入'}</small>
                <button className="kb-link" onClick={() => edit('review', c)}>
                  审核与归类
                </button>
                {tool('关闭卡片', 'close', () => {
                  origin.current = document.activeElement as HTMLElement;
                  closeFail('');
                  setClosing(c);
                })}
              </div>
            </article>
          ))}
        </div>
      )}
      {tab === 2 && <ConfirmedList query={term} />}
      {modal === 'new' && (
        <NewDirectory
          onClose={() => show('')}
          onRestoreFocus={restore}
          onSaved={(d) => {
            select({ directoryId: d.id, kind: 'principle' });
            collapse(false);
            search('');
            finish('已创建目录。');
          }}
        />
      )}
      {modal === 'collect' && (
        <CollectSkillDialog
          onClose={() => show('')}
          onRestoreFocus={restore}
          onSaved={(result) => {
            reset();
            finish(
              result.existing
                ? '该版本已收集，共 ' + result.count + ' 张卡片。'
                : result.count
                  ? '已生成 ' + result.count + ' 张待验收卡片。'
                  : '未提取到可收集的知识。',
            );
          }}
        />
      )}
      {editor && (
        <KnowledgeCardEditor
          key={editor.card?.id ?? editor.mode}
          {...editor}
          directories={dirs}
          {...selected}
          onClose={() => setEditor(undefined)}
          onSaved={saved}
          onRestoreFocus={restore}
        />
      )}
      {closing && (
        <Dialog.Root
          open
          onOpenChange={(v) => {
            if (!v && !busy) setClosing(undefined);
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="kb-shade" />
            <Dialog.Content
              className="kb-modal"
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                restore();
              }}
            >
              <Dialog.Title>关闭卡片</Dialog.Title>
              <Dialog.Description>从收集卡片中移除「{closing.title}」？</Dialog.Description>
              {closeError && <p role="alert">{closeError}</p>}
              <div className="row kb-actions">
                <Dialog.Close disabled={busy}>取消</Dialog.Close>
                <button className="kb-primary" disabled={busy} onClick={() => void close()}>
                  确认关闭
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </>
  );
}
document.querySelector('.date time')!.textContent = new Date().toLocaleDateString('zh-CN', {
  month: 'long',
  day: 'numeric',
  weekday: 'short',
});
createRoot(document.getElementById('knowledge')!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
);
