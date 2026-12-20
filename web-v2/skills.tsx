import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState } from 'react';
import { FieldSelect } from './components/ui/FieldSelect';
import { BrowserRouter, Link, useSearchParams } from 'react-router';
import {
  skillDomains,
  skillScopeLabels,
  skillStages,
  type SkillMapEntry,
  type SkillMapCatalog,
  type SkillInstallScope,
} from '../shared/skill-map';
import { workflowRoles, type CatalogCapability } from '../shared/toolbox';
import { skillApi } from './modules/skill/api';
import { toolboxApi } from './modules/toolbox/api';
import { UsageCounts } from './modules/toolbox/UsageCounts';
import { SkillClassificationDialog } from './modules/skill/map/SkillClassificationDialog';
import { SkillUninstallDialog } from './modules/skill/map/SkillUninstallDialog';
import { markSkillRead, syncDiscoveries } from './pages/skills/skillMapSync';
import { SkillDetail } from './pages/skills/SkillDetail';
import './components/ui/field-select.css';
import './skills.css';

const colors = ['#b15a25', '#336cbd', '#8650b4', '#167b70', '#5963bb', '#a44470'];
const paths = [
  'M4 10h4l12-6v16L8 14H4zM8 14l2 6',
  'M8 6l-6 6 6 6m8-12 6 6-6 6m-3-15-2 18',
  'M12 3l10 6-10 6L2 9zM2 14l10 6 10-6',
  'M4 20V9m8 11V4m8 16v-7',
  'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  'M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3z',
];
function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
function Mark({ domain }: { domain?: SkillMapEntry['domain'] }) {
  const i = domain ? skillDomains.indexOf(domain) % 6 : 0;
  return (
    <span className="skill-mark" style={{ color: colors[i] }}>
      <Icon d={paths[i]} />
    </span>
  );
}
const facets = {
  category: '用途',
  role: '标签',
  priority: '优先级',
  ownership: '建设归属',
  scope: '公司归属',
  sourceLabel: '来源',
};
const keys = Object.keys(facets) as (keyof typeof facets)[];
const scopes = [
  { value: 'all', label: '全部技能' },
  { value: 'global', label: '全局技能' },
  { value: 'project', label: '项目技能' },
];
function options(values: string[], label: string) {
  return [
    { value: '', label },
    ...Array.from(new Set(values))
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b, 'zh-CN'))
      .map((value) => ({ value, label: value })),
  ];
}
function status(item: CatalogCapability) {
  return !item.registration
    ? '待匹配本地文件'
    : !item.registration.enabled
      ? '已禁用'
      : item.review === 'accepted'
        ? '验收通过'
        : '已收录';
}
function App() {
  const [params, setParams] = useSearchParams();
  const map = params.get('view') === 'map',
    scope = params.get('scope') || 'all',
    id = params.get('skill');
  const [catalog, setCatalog] = useState<CatalogCapability[]>();
  const [snapshot, setSnapshot] = useState<SkillMapCatalog>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  const [notice, tell] = useState('');
  const [unread, setUnread] = useState(new Set<string>());
  const [onlyNew, setOnlyNew] = useState(false);
  const [query, search] = useState('');
  const [code, setCode] = useState('');
  const [source, setSource] = useState('');
  const [filters, filter] = useState<Record<string, string>>({});
  const [group, setGroup] = useState('role');
  const [edit, setEdit] = useState<SkillMapEntry>();
  const [uninstall, setUninstall] = useState<SkillMapEntry>();
  const [remove, setRemove] = useState<CatalogCapability>();
  const [active, setActive] = useState('');
  const origin = useRef<HTMLElement | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const confirmation = useRef<HTMLDialogElement>(null);
  const [revision, reload] = useState(0);
  const [loading, setLoading] = useState(true);
  function reset() {
    search('');
    setCode('');
    setSource('');
    filter({});
    setOnlyNew(false);
    changeScope('all');
  }
  function changeScope(value: string) {
    const next = new URLSearchParams(params);
    if (value === 'all') next.delete('scope');
    else next.set('scope', value);
    setParams(next, { replace: true });
  }
  function url(isMap: boolean, skill?: string) {
    const next = new URLSearchParams();
    if (isMap) next.set('view', 'map');
    if (scope !== 'all') next.set('scope', scope);
    if (skill) next.set('skill', skill);
    return '/skills' + (next.size ? '?' + next : '');
  }
  useEffect(() => {
    const focus = () => {
      if (innerWidth <= 800) document.body.classList.remove('fold');
      input.current?.focus();
    };
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k' && !document.querySelector('[role=dialog],dialog[open]')) {
        e.preventDefault();
        focus();
      }
    };
    document.getElementById('search')!.onclick = focus;
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    const c = new AbortController();
    setLoading(true);
    Promise.allSettled([toolboxApi.catalog(c.signal), skillApi.catalog(c.signal)]).then(([a, b]) => {
      if (c.signal.aborted) return;
      const issues = [];
      if (a.status === 'fulfilled') setCatalog(a.value);
      else issues.push('清单读取失败，' + a.reason.message);
      if (b.status === 'fulfilled') {
        setSnapshot(b.value);
        setUnread(
          syncDiscoveries(
            b.value.skills.map((s) => s.id),
            !!b.value.errors.length,
          ).unread,
        );
      } else issues.push('大盘和安装范围读取失败，' + b.reason.message);
      fail(issues.join('。'));
      setLoading(false);
    });
    return () => c.abort();
  }, [revision]);
  async function run(task: () => Promise<string>) {
    if (busy || loading) return;
    setBusy(true);
    fail('');
    tell('');
    try {
      tell(await task());
      reload((n) => n + 1);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const skills = snapshot?.skills ?? [];
  const saved = (catalog ?? []).filter((s) => s.kind === '技能' && s.review);
  const installed = new Map<string, Set<SkillInstallScope>>();
  for (const t of saved) if (t.registration) installed.set(t.id, new Set([t.registration.scope]));
  for (const s of skills)
    if (s.toolboxId) {
      const values = installed.get(s.toolboxId) ?? new Set<SkillInstallScope>();
      s.installScopes?.forEach((v) => values.add(v));
      installed.set(s.toolboxId, values);
    }
  const entries = saved.filter((t) => scope === 'all' || installed.get(t.id)?.has(scope as SkillInstallScope));
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const list = entries
    .filter((t) => {
      const text = [
        t.chineseName,
        t.name,
        t.category,
        t.description,
        t.scenario,
        t.problem,
        t.priority,
        t.ownership,
        t.scope,
        t.sourceLabel,
        t.source,
        ...Object.values(t.relations ?? {}).flat(),
        ...t.roles.map((r) => r + '类'),
      ]
        .join(' ')
        .toLowerCase();
      return (
        terms.every((q) =>
          ['自建', '非自建', '公司', '非公司'].includes(q) ? q === t.ownership || q === t.scope : text.includes(q),
        ) &&
        keys.every(
          (k) => !filters[k] || (k === 'role' ? t.roles.some((r) => r === filters[k]) : t[k] === filters[k]),
        )
      );
    })
    .sort(
      (a, b) =>
        (group === 'role'
          ? workflowRoles.indexOf(a.roles[0]) - workflowRoles.indexOf(b.roles[0])
          : a.category.localeCompare(b.category, 'zh-CN')) ||
        a.priority.localeCompare(b.priority) ||
        a.chineseName.localeCompare(b.chineseName, 'zh-CN'),
    );
  const visible = skills.filter(
    (s) =>
      (!onlyNew || unread.has(s.id)) &&
      (scope === 'all' || s.installScopes?.includes(scope as SkillInstallScope)) &&
      (!source || source === s.authorSource) &&
      s.name.toLowerCase().includes(code.trim().toLowerCase()) &&
      terms.every((q) => (s.displayName + ' ' + s.name).toLowerCase().includes(q)),
  );
  const groups = skillDomains
    .map((domain) => ({
      domain,
      rows: visible
        .filter((s) => s.domain === domain)
        .sort((a, b) => skillStages.indexOf(a.stages[0]) - skillStages.indexOf(b.stages[0])),
    }))
    .filter((g) => g.rows.length);
  const registered = saved.find((t) => t.id === id)?.registration;
  const local = map
    ? skills.find((s) => s.id === id || s.name === id)
    : (skills.find((s) => s.toolboxId === id && s.path === registered?.path) ??
      skills.find((s) => s.toolboxId === id));
  const item = saved.find((t) => t.id === (map ? local?.toolboxId : id));
  const newCount = skills.filter((s) => unread.has(s.id)).length;
  useEffect(() => {
    if (!map) return;
    const update = () => {
      const sections = [...document.querySelectorAll<HTMLElement>('.atlas section')];
      setActive((sections.filter((s) => s.getBoundingClientRect().top <= 95).at(-1) ?? sections[0])?.id || '');
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, [map, snapshot, query, scope, code, source, onlyNew, unread]);
  useEffect(() => {
    if (local && unread.has(local.id)) {
      setUnread(markSkillRead(local.id));
      if (newCount === 1) setOnlyNew(false);
    }
  }, [local, unread, newCount]);
  useEffect(() => {
    if (remove) confirmation.current?.showModal();
    else confirmation.current?.close();
  }, [remove]);
  function restore() {
    const node = origin.current;
    requestAnimationFrame(() => {
      (node?.isConnected ? node : input.current)?.focus({ preventScroll: true });
    });
  }
  function tool(label: string, d: string, action: () => void, name = '') {
    return (
      <button
        className="tool"
        title={label}
        disabled={busy || loading}
        aria-label={(label + ' ' + name).trim()}
        onClick={(e) => {
          origin.current = e.currentTarget;
          action();
        }}
      >
        <Icon d={d} />
      </button>
    );
  }
  function track() {
    origin.current = document.activeElement as HTMLElement;
  }
  function sync() {
    void run(async () => {
      const result = await skillApi.sync();
      const { added, unread } = syncDiscoveries(
        result.skills.map((s) => s.id),
        !!result.errors.length,
      );
      setSnapshot(result);
      setUnread(unread);
      if (added.length) {
        reset();
        setOnlyNew(true);
      }
      return (
        '已同步 ' +
        result.skills.length +
        ' 项，新增 ' +
        added.length +
        ' 项。' +
        (result.errors.length ? '请检查下方同步问题。' : '')
      );
    });
  }
  return (
    <>
      <div className="row">
        <h1 className="grow">技能</h1>
        {map && tool('同步本地技能', 'M20 10a8 8 0 0 0-14-4L3 9m0-6v6h6M4 14a8 8 0 0 0 14 4l3-3m0 6v-6h-6', sync)}
      </div>
      <div className="tabs">
        {['技能清单', '技能大盘'].map((name, i) => (
          <Link
            key={name}
            aria-current={map === !!i ? 'page' : undefined}
            to={url(!!i)}
            onClick={() => {
              search('');
              tell('');
            }}
          >
            {name}
            <span>{i ? snapshot?.skills.length : catalog && saved.length}</span>
          </Link>
        ))}
      </div>
      <div className="row skill-filters">
        <label className="row grow">
          <Icon d="M17 17l5 5 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0" />
          <input
            ref={input}
            type="search"
            aria-label="搜索技能"
            className="grow"
            placeholder={map ? '搜索技能名称或 Code' : '搜索技能、数字员工、Agent 或工作流'}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        {map && (
          <label className="row">
            <input
              type="search"
              aria-label="技能 Code"
              placeholder="技能 Code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
        )}
        <FieldSelect compact label="技能范围" value={scope} onChange={changeScope} options={scopes} />
        {map ? (
          <FieldSelect
            compact
            label="来源"
            value={source}
            onChange={setSource}
            options={options(
              skills.map((s) => s.authorSource),
              '全部来源',
            )}
          />
        ) : (
          <FieldSelect
            compact
            label="分组方式"
            value={group}
            onChange={setGroup}
            options={[
              { value: 'role', label: '按工作流角色' },
              { value: 'category', label: '按用途' },
            ]}
          />
        )}
      </div>
      {!map && (
        <div className="facets">
          {keys.map((k) => (
            <FieldSelect
              key={k}
              label={facets[k]}
              value={filters[k] || ''}
              onChange={(v) => filter({ ...filters, [k]: v })}
              options={options(
                k === 'role' ? [...workflowRoles] : entries.map((t) => t[k]).concat(filters[k] || ''),
                '全部',
              )}
            />
          ))}
        </div>
      )}
      <div className="row result-count">
        显示 {map ? visible.length : list.length} / {map ? skills.length : entries.length} 项
        <button onClick={reset}>清除筛选</button>
      </div>
      {error && (
        <p role="alert">
          {error} <button onClick={() => reload((n) => n + 1)}>刷新数据</button>
        </p>
      )}
      <p role="status">{busy ? '正在处理…' : loading ? '正在读取技能…' : notice}</p>
      {!map && list.length > 0 && (
        <>
          <div className="skill-line skill-head">
            <span>技能名称</span>
            <span>用途与标签</span>
            <span>建设 / 公司归属</span>
            <span>数字员工</span>
          </div>
          {list.map((t) => {
            const s = skills.find((v) => v.toolboxId === t.id);
            return (
              <div key={t.id} className="skill-line">
                <Link className="skill-name row" title={t.description} to={url(false, t.id)} onClick={track}>
                  <Mark domain={s?.domain} />
                  <span>
                    {t.chineseName}
                    <small>{t.name}</small>
                    <small>
                      {[...[...(installed.get(t.id) ?? [])].map((k) => skillScopeLabels[k]), status(t)].join(
                        ' · ',
                      )}
                    </small>
                  </span>
                </Link>
                <span>
                  {t.category}
                  <small>{t.roles.join(' · ')}</small>
                </span>
                <span>
                  {t.ownership} · {t.scope}
                  <small>
                    {t.sourceLabel} · {t.priority}
                  </small>
                </span>
                <span>
                  {t.relations?.employees.join('、') || '—'}
                  <small>
                    <UsageCounts item={t} />
                  </small>
                </span>
                <div className="row">{tool('移出清单', 'M4 12h16', () => setRemove(t), t.name)}</div>
              </div>
            );
          })}
        </>
      )}

      {map && !!snapshot?.errors.length && (
        <details>
          <summary>查看 {snapshot.errors.length} 个同步问题</summary>
          {snapshot.errors.map((e, i) => (
            <p key={i}>
              {e.path} · {e.message}
            </p>
          ))}
        </details>
      )}
      {map && (
        <div className="atlas">
          <div className="domain-index">
            {newCount > 0 && (
              <button
                aria-pressed={onlyNew}
                onClick={() => {
                  reset();
                  setOnlyNew(!onlyNew);
                }}
              >
                {onlyNew ? '查看全部' : '仅看新增 ' + newCount}
              </button>
            )}
            {groups.map(({ domain, rows }) => (
              <button
                className="row"
                key={domain}
                aria-current={active === domain ? 'location' : undefined}
                onClick={() => {
                  const area = document.getElementById(domain);
                  area?.scrollIntoView();
                  area?.focus({ preventScroll: true });
                }}
              >
                <Mark domain={domain} />
                <span className="grow">{domain}</span>
                {rows.length}
              </button>
            ))}
          </div>
          <div>
            {groups.map(({ domain, rows }) => (
              <section key={domain} id={domain} tabIndex={-1}>
                <h2>
                  {domain} <small>{rows.length}</small>
                </h2>
                {rows.map((s) => (
                  <div className="skill-line" key={s.id}>
                    <Link className="skill-name row" to={url(true, s.id)} title={s.path} onClick={track}>
                      <Mark domain={domain} />
                      <span>
                        {s.displayName} {unread.has(s.id) && <b>新增</b>}
                        <small>{s.name}</small>
                        <small>{s.authorSource}</small>
                      </span>
                    </Link>
                    <span>{s.stages.join(' · ')}</span>
                    <span>
                      {s.installScopes?.map((k) => skillScopeLabels[k]).join(' · ')}
                      {s.installation && ' · ' + s.installation}
                      {!s.enabled && ' · 已禁用'}
                    </span>
                    <span>
                      {s.review ? (
                        <Link to={url(false, s.toolboxId)} onClick={track}>
                          {s.review === 'accepted' ? '已验收' : '已收录'}
                        </Link>
                      ) : (
                        '未收录'
                      )}
                    </span>
                    <div className="row">
                      {!s.review &&
                        tool(
                          '收录',
                          'M12 4v16M4 12h16',
                          () =>
                            void run(async () => {
                              await skillApi.collect(s.id);
                              return s.displayName + ' 已加入技能清单。';
                            }),
                          s.name,
                        )}
                      {s.review === 'collected' &&
                        s.toolboxId &&
                        tool(
                          '验收通过',
                          'M4 13l5 5L20 6',
                          () =>
                            void run(async () => {
                              await toolboxApi.review(s.toolboxId!, 'accepted');
                              return s.displayName + ' 已验收。';
                            }),
                          s.name,
                        )}
                      {tool('调整分类', 'M4 16L16 4l4 4L8 20H4zM14 6l4 4', () => setEdit(s), s.name)}
                      {tool('卸载', 'M3 6h18M9 3h6M6 6l1 15h10l1-15M10 10v7m4-7v7', () => setUninstall(s), s.name)}
                    </div>
                  </div>
                ))}
              </section>
            ))}
          </div>
        </div>
      )}
      {edit && (
        <SkillClassificationDialog
          item={edit}
          onClose={() => setEdit(undefined)}
          onRestoreFocus={restore}
          onSaved={(value) => {
            setSnapshot(
              (prev) =>
                prev && { ...prev, skills: prev.skills.map((s) => (s.id === edit.id ? { ...s, ...value } : s)) },
            );
            setEdit(undefined);
            tell(edit.displayName + ' 的分类已更新。');
          }}
        />
      )}
      {uninstall && (
        <SkillUninstallDialog
          item={uninstall}
          onClose={() => setUninstall(undefined)}
          onRestoreFocus={restore}
          onRemoved={(result) => {
            setUninstall(undefined);
            tell(uninstall.displayName + (result.kind === 'link' ? ' 的安装链接已删除。' : ' 的安装目录已删除。'));
            reload((n) => n + 1);
          }}
        />
      )}
      <dialog ref={confirmation} className="skill-confirm" onCancel={() => setRemove(undefined)}>
        <h2>移出清单 · {remove?.chineseName}</h2>
        <p>保留本地技能文件和关联关系。</p>
        <div className="row">
          <button onClick={() => setRemove(undefined)}>取消</button>
          <button
            onClick={() => {
              if (remove)
                void run(async () => {
                  setRemove(undefined);
                  await toolboxApi.remove(remove.id);
                  return remove.chineseName + ' 已移出清单。';
                });
            }}
          >
            移出清单
          </button>
        </div>
      </dialog>
      {id && (local || item) ? (
        <SkillDetail
          key={id}
          local={local}
          item={item}
          onRestore={restore}
          close={() => {
            const next = new URLSearchParams(params);
            next.delete('skill');
            setParams(next, { replace: true });
          }}
        />
      ) : (
        id &&
        !loading && (
          <p role="alert">
            找不到该技能。<Link to={url(map)}>返回</Link>
          </p>
        )
      )}
    </>
  );
}
document.querySelector('.date time')!.textContent = new Date().toLocaleDateString('zh-CN', {
  month: 'long',
  day: 'numeric',
  weekday: 'short',
});
createRoot(document.getElementById('skills')!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
);
