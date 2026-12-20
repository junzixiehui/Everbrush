import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, useLocation } from 'react-router';
import { api, postJson } from './infrastructure/http';
import { SignalConfigurationPanel } from './pages/settings/SignalConfigurationPanel';
import { SystemHealth } from './modules/settings/SystemHealth';
import { KnowledgeLibrary } from './modules/knowledge/KnowledgeLibrary';
import { OrcaComposer } from './components/ui/OrcaComposer';
import type { SignalSource } from '../shared/signal-configuration';
import { readSources, receiveSignal, SignalRequestError, type ManualInput } from './modules/signal/api/api';
import './components/ui/field-select.css';
import './pages/settings/signal-ingestion.css';
import './settings.css';

const sections = [
  [
    'appearance',
    '外观',
    '通用',
    '应用 主题 浅色 深色',
    'M12 3a9 9 0 1 0 0 18c4 0-2-6 3-6h3c5 0 4-12-6-12ZM7 11h.1M10 7h.1M15 8h.1',
  ],
  [
    'model',
    '模型设置',
    '通用',
    '应用 默认模型 Codex AI',
    'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3',
  ],
  [
    'signal-ingestion',
    '信号接入',
    '工作配置',
    '信号源 来源 订阅 Source Subscription',
    'M3 13l4-9h10l4 9v7H3zM3 13h6l1 3h4l1-3h6',
  ],
  [
    'knowledge',
    '个人知识库',
    '工作配置',
    '知识 本地 目录',
    'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0',
  ],
  ['integrations', '联调', '集成与系统', '信号 消息 任务', 'M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4'],
  ['health', '服务状态', '集成与系统', '健康 SQLite 本地 路由', 'M2 12h5l3-9 4 18 3-9h5'],
];

function Appearance() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme);
  const [error, setError] = useState('');
  useEffect(() => {
    const sync = () => setTheme(document.documentElement.dataset.theme);
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  return (
    <>
      <h2>颜色主题</h2>
      <div className="theme-options">
        {['light', 'dark'].map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={theme === value}
            onClick={() => {
              try {
                localStorage.setItem('work-os.appearance', value);
                document.documentElement.dataset.theme = value;
                setTheme(value);
                setError('');
              } catch {
                setError('无法保存主题，请检查浏览器存储设置。');
              }
            }}
          >
            <span className={'sample ' + value} aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            {value === 'light' ? '浅色' : '深色 · 靛紫'}
            {value === theme && <b>✓</b>}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function Preferences({ model }: { model: boolean }) {
  const path = model ? 'default-model' : 'personal-knowledge';
  const [saved, save] = useState<string>();
  const [value, change] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [custom, setCustom] = useState(false);
  const [busy, lock] = useState(false);
  const [message, notify] = useState(''),
    [warning, warn] = useState('');
  const [revision, reload] = useState(0);
  const [library, open] = useState(false);
  async function read(signal?: AbortSignal) {
    const url = '/api/settings/' + path;
    if (model) return (await api<{ model: string }>(url, { signal })).model;
    const result = await api<{ provider: string; location: string }>(url, { signal });
    return result.provider === 'local' ? result.location : '';
  }
  useEffect(() => {
    const c = new AbortController();
    notify('');
    read(c.signal)
      .then((data) => {
        if (c.signal.aborted) return;
        save(data);
        change(data);
      })
      .catch((e) => {
        if (!c.signal.aborted) notify(e.message);
      });
    if (model)
      api<string[]>('/api/settings/model-options', { signal: c.signal })
        .then(setModels)
        .catch((e) => {
          if (!c.signal.aborted) warn(e.message);
        });
    return () => c.abort();
  }, [revision, model]);
  async function execute(action: 'save' | 'choose') {
    if (busy) return;
    lock(true);
    notify('');
    try {
      if (action === 'choose') {
        const result = await postJson<{ location: string }>('/api/commands/choose-knowledge-directory', {});
        if (result.location) {
          change(result.location);
          setCustom(false);
        }
      } else {
        const location = value.trim();
        const result = await postJson<{ location: string; model: string }>(
          '/api/commands/' + (model ? path : 'personal-knowledge-settings'),
          model ? { model: location } : { provider: 'local', location },
        );
        const current = await read();
        if (!current || current !== (model ? result.model : result.location))
          throw Error('读取的配置与保存回执不符，请刷新核对。');
        save(current);
        change(current);
        setCustom(false);
        open(false);
        notify('已保存');
      }
    } catch (e) {
      notify((e as Error).message || '操作失败，请刷新核对。');
    } finally {
      lock(false);
    }
  }
  if (saved === undefined)
    return (
      <p role="status">
        {message || '正在读取…'} {message && <button onClick={() => reload(revision + 1)}>重新读取</button>}
      </p>
    );
  const dirty = value.trim() !== saved;
  return (
    <>
      <fieldset disabled={busy}>
        {model ? (
          <>
            <h2>默认模型</h2>
            <p>新启动的项目交办使用此模型。选项来自本机 Codex 缓存。</p>
            <label>
              模型
              <select
                value={custom ? '' : value}
                onChange={(e) => {
                  change(e.target.value);
                  setCustom(!e.target.value);
                  notify('');
                }}
              >
                {[...new Set([saved, ...models])].filter(Boolean).map((id) => (
                  <option key={id} value={id}>
                    {id}
                    {id === saved ? '（当前）' : ''}
                  </option>
                ))}
                <option value="">自定义模型 ID…</option>
              </select>
            </label>
            {warning && <p role="alert">{warning}</p>}
          </>
        ) : (
          <>
            <h2>本地目录</h2>
            {!saved && <p>保存后，个人空间将从所选目录读取知识，不会迁移原有文档。</p>}
            {!custom && value && <p>{value}</p>}
            <button className="quiet" onClick={() => execute('choose')}>
              选择目录…
            </button>
            {!custom && (
              <button className="quiet" onClick={() => setCustom(true)}>
                自定义路径
              </button>
            )}
          </>
        )}
        {custom && (
          <label>
            {model ? '模型 ID' : '本地目录绝对路径'}
            <input
              value={value}
              maxLength={model ? 120 : 1000}
              onChange={(e) => {
                change(e.target.value);
                notify('');
              }}
            />
          </label>
        )}
        <div className="pref-actions">
          {dirty && (
            <button className="button" disabled={!value.trim()} onClick={() => execute('save')}>
              {model ? '保存' : '保存位置'}
            </button>
          )}
          {(dirty || custom) && (
            <button
              className="quiet"
              onClick={() => {
                change(saved);
                setCustom(false);
                notify('');
              }}
            >
              取消
            </button>
          )}
          <span role="status">{busy ? '处理中…' : message}</span>
        </div>
      </fieldset>
      {!model && (
        <>
          <div className="pref-actions">
            {saved && (
              <button className="quiet" aria-expanded={library} onClick={() => open(!library)}>
                {library ? '收起个人空间' : '打开个人空间'}
              </button>
            )}
            <a href="/knowledge">打开知识库 ↗</a>
          </div>
          {library && <KnowledgeLibrary />}
        </>
      )}
    </>
  );
}

function Integration() {
  const [sources, setSources] = useState<SignalSource[]>();
  const [sourceId, select] = useState('');
  const [assess, setAssess] = useState(false);
  const [value, change] = useState('');
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const [revision, reload] = useState(0);
  const [pending, retain] = useState<ManualInput>();
  const [history, append] = useState<{ text: string; signal: string; source: string }[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    fail('');
    readSources(controller.signal)
      .then((config) => {
        if (controller.signal.aborted) return;
        const available = config.sources.filter((s) => s.status === 'enabled' && s.receiveMode === 'manual');
        setSources(available);
        select((previous) => (available.some((s) => s.id === previous) ? previous : (available[0]?.id ?? '')));
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message);
      });
    return () => controller.abort();
  }, [revision]);

  async function send() {
    if (busy || !sourceId || !value.trim()) return;
    const input = pending ?? {
      sourceId,
      text: value.trim(),
      submissionKey: crypto.randomUUID(),
      ...(assess ? { autoAssess: true } : {}),
    };
    lock(true);
    fail('');
    try {
      const { signalId } = await receiveSignal(input);
      if (!signalId) throw Error('未收到信号编号。');
      const source = sources?.find((s) => s.id === input.sourceId)?.name ?? '';
      append((rows) => [...rows, { text: input.text, signal: signalId, source }]);
      retain(undefined);
      change('');
    } catch (e) {
      const uncertain = !(e instanceof SignalRequestError) || e.status >= 500 || e.code === 'SUBMISSION_CONFLICT';
      retain(uncertain ? input : undefined);
      fail((e as Error).message + (uncertain ? ' 已保留原提交标识，重试不会重复创建信号。' : ''));
    } finally {
      lock(false);
    }
  }

  return (
    <>
      <h2>发送信号</h2>
      <div aria-live="polite">
        {history.map((row) => (
          <div className="receipt" key={row.signal}>
            <p>{row.text}</p>
            {row.source} ·{' '}
            <a href={'/signals#/signals?origin=module&signal=' + encodeURIComponent(row.signal)}>已接收，查看信号 →</a>
          </div>
        ))}
      </div>
      {sources === undefined && !error && <p role="status">正在读取信号源…</p>}
      {sources?.length === 0 && (
        <p>
          暂无已启用的人工信号源。<Link to="/settings/signal-ingestion">配置信号接入</Link>
        </p>
      )}
      {!!sources?.length && (
        <>
          <fieldset className="signal-options" disabled={busy || !!pending}>
            <label>
              信号来源
              <select value={sourceId} onChange={(e) => select(e.target.value)}>
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              处理方式
              <select value={assess ? 'assess' : 'save'} onChange={(e) => setAssess(e.target.value === 'assess')}>
                <option value="save">仅保存信号</option>
                <option value="assess">研判正文并分流</option>
              </select>
            </label>
          </fieldset>
          <OrcaComposer
            label="联调内容"
            value={value}
            change={change}
            max={10000}
            disabled={busy || !!pending}
            action="发送信号"
            send={send}
            placeholder="输入信号内容…"
            context={busy ? '正在提交…' : assess ? '提交后可能触发任务' : 'Enter 发送 · Shift + Enter 换行'}
          />
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {pending ? (
        <button className="button" disabled={busy} onClick={send}>
          用原提交重试
        </button>
      ) : (
        (error || sources?.length === 0) && (
          <button className="quiet" onClick={() => reload(revision + 1)}>
            重新读取信号源
          </button>
        )
      )}
    </>
  );
}

function Settings() {
  const { pathname } = useLocation();
  const [query, search] = useState('');
  const [id, title] = sections.find(([key]) => pathname === '/settings/' + key) ?? sections[0];
  const matches = sections.filter((row) =>
    query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .every((word) => row.slice(0, 4).join(' ').toLowerCase().includes(word)),
  );
  useEffect(() => {
    document.title = title + ' · 设置 · EverBrush';
  }, [title]);
  return (
    <>
      <div className="pref-nav">
        <input
          type="search"
          placeholder="搜索设置"
          aria-label="搜索设置"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <div>
          {matches.map(([key, name, group, , icon], i) => (
            <div key={key}>
              {matches[i - 1]?.[2] !== group && <h3>{group}</h3>}
              <Link to={'/settings/' + key} aria-current={id === key ? 'page' : undefined}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d={icon} />
                </svg>
                {name}
              </Link>
            </div>
          ))}
        </div>
      </div>
      <div key={id} className={'pref-content ' + (id === 'signal-ingestion' ? 'ingestion-page' : '')}>
        <h1>{title}</h1>
        {id === 'appearance' ? (
          <Appearance />
        ) : id === 'health' ? (
          <SystemHealth />
        ) : id === 'integrations' ? (
          <Integration />
        ) : id === 'signal-ingestion' ? (
          <SignalConfigurationPanel panorama="/issues#/panorama" />
        ) : (
          <Preferences model={id === 'model'} />
        )}
      </div>
    </>
  );
}
createRoot(document.getElementById('preferences')!).render(
  <BrowserRouter>
    <Settings />
  </BrowserRouter>,
);
