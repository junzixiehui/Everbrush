import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../infrastructure/http';
import { Icon } from '../../components/icons/Icon';
import { FieldSelect } from '../../components/ui/FieldSelect';
import { ListFilters, type FilterValues } from '../../components/ui/ListFilters';
import { ConfirmIconAction } from '../../components/ui/ConfirmIconAction';
import type { FormEvent } from 'react';

const labels = { skill: '技能', prompt: '提示词', experience: '经验', knowledge: '知识' };
const placementLabels = { review: '待确认', pending: '待保存', running: '保存中', failed: '保存失败', saved: '已保存' };
const learningFields = { project: '项目', status: '状态', type: '类型' };
type Candidate = { id: string; kind: keyof typeof labels; title: string; content: string; applicability: string; verification: string;
  project_id: string | null; project_name?: string; reference_json: string; placement_status: 'pending' | 'running' | 'failed' | 'saved' | null;
  placement_reason: string | null; decision_json: string | null; receipt_json: string | null };
type LearningPage = {
  items: Candidate[]; total: number; count: number; page: number; lastPage: number;
  facets: { project: string; status: keyof typeof placementLabels; type: keyof typeof labels }[];
};

const natureOptions = [['fact','事实'],['principle','原理'],['method','方法'],['standard','规范'],['decision','决策'],['acceptance','验收'],['case','案例'],['experience','经验']]
  .map(([value, label]) => ({ value, label }));
const scopeOptions = [['global','全局'],['domain','领域'],['project','项目'],['capability','专项能力']].map(([value, label]) => ({ value, label }));
type SavedDecision = { scope?: string; kind?: string; medium?: string; nature?: string; scopeLabel?: string };

function PlacementForm({ item, busy, submit }: { item: Candidate; busy: boolean; submit: (fields: Record<string, unknown>) => void }) {
  const [scope, setScope] = useState('');
  const [medium, setMedium] = useState('');
  const [nature, setNature] = useState('');
  const [scopeKind, setScopeKind] = useState('');
  const [skillAction, setSkillAction] = useState('');
  const skill = item.kind === 'skill';
  function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit({ ...Object.fromEntries(new FormData(event.currentTarget)), scope, medium, nature, scopeKind, skillAction });
  }
  return <form className="execution-node-action" onSubmit={confirm}>
    <FieldSelect label="保存到" placeholder="选择库" value={scope} onChange={setScope} disabled={busy}
      options={[{ value: 'personal', label: skill ? '个人技能库' : '个人知识库' },
        ...(!skill ? [{ value: 'global', label: '全局知识库（~/.knowledge）' }] : []),
        ...(item.project_id ? [{ value: 'project', label: skill ? '原项目技能库' : '原项目知识库' }] : [])]} />
    {skill ? <>
      <FieldSelect label="生成方式" placeholder="请选择" value={skillAction} onChange={setSkillAction} disabled={busy}
        options={[{ value: 'create', label: '新建技能' }, { value: 'update', label: '生成已有技能的新版' }]} />
      <label>技能名称<input name="name" placeholder="例如 signal-recovery" required maxLength={64} disabled={busy} /></label>
    </> : <>
      {item.kind === 'knowledge' ? <FieldSelect label="知识性质" placeholder="请选择" value={nature} onChange={setNature} options={natureOptions} disabled={busy} />
        : <p>知识性质 · {item.kind === 'prompt' ? '案例（提示词）' : '经验'}</p>}
      <FieldSelect label="适用范围" placeholder="请选择" value={scopeKind} onChange={setScopeKind} options={scopeOptions} disabled={busy} />
      <label>具体范围<input name="scopeLabel" required maxLength={200} disabled={busy} /></label>
      <FieldSelect label="保存形态" placeholder="请选择" value={medium} onChange={setMedium} disabled={busy}
        options={[{ value: 'fragment', label: '数据库片段' }, { value: 'document', label: 'Markdown 文档' }]} />
      {medium && <label>{medium === 'document' ? '库内文档路径' : '片段分类位置'}
        <input name="location" placeholder={medium === 'document' ? '例如 研发/恢复.md' : '例如 研发/恢复'} required maxLength={180} disabled={busy} />
      </label>}
    </>}
    <button className="button" disabled={busy || !scope || (skill ? !skillAction : !medium || !scopeKind || item.kind === 'knowledge' && !nature)}>
      {skill ? '确认并生成技能草稿' : '确认保存知识'}
    </button>
  </form>;
}

export function LearningCandidates({ approved = false, projectId, skills = false }: { approved?: boolean; projectId?: string; skills?: boolean }) {
  const [items, setItems] = useState<Candidate[]>([]);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState<string>();
  const [filters, setFilters] = useState<FilterValues>({});
  const [page, setPage] = useState(1);
  const [resultPage, setResultPage] = useState<LearningPage>();
  const [filtering, setFiltering] = useState(false);
  const [placementId, setPlacementId] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ status: approved ? 'approved' : 'pending', ...(approved ? { kind: skills ? 'skill' : 'knowledge' } : {}),
      ...(projectId ? { project: projectId } : {}) });
    if (!approved) {
      query.set('view', 'now');
      query.set('page', String(page));
      query.set('content', filters.content ?? '');
      query.set('projectName', filters.project ?? '');
      query.set('placementStatus', Object.entries(placementLabels).find(([, label]) => label === filters.status)?.[0] ?? '');
      query.set('kind', Object.entries(labels).find(([, label]) => label === filters.type)?.[0] ?? '');
    }
    const load = () => api<LearningPage | { items: Candidate[] }>('/api/v2/learning?' + query, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) {
        setItems(result.items);
        if ('facets' in result) setResultPage(result);
        setLoaded(true);
        setLoadError('');
      } })
      .finally(() => { if (!controller.signal.aborted) setFiltering(false); })
      .catch(() => { if (!controller.signal.aborted) setLoadError('暂时无法读取经验条目。'); });
    const initial = setTimeout(load, filters.content ? 160 : 0);
    const timer = setInterval(load, 10000);
    return () => { controller.abort(); clearTimeout(initial); clearInterval(timer); };
  }, [approved, filters, page, projectId, revision, skills]);
  async function decide(id: string, action: 'approve' | 'dismiss' | 'retry', fields: Record<string, unknown> = {}) {
    setBusy(id);
    setError('');
    try {
      await api('/api/commands/v2/learning', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, action, ...fields }) });
      setItems(items => action === 'dismiss' ? items.filter(item => item.id !== id)
        : items.map(item => item.id === id ? { ...item, placement_status: 'pending', placement_reason: null } : item));
      setPlacementId(current => current === id ? undefined : current);
      setRevision(value => value + 1);
    } catch (error) {
      if (action === 'dismiss') throw error;
      setError(error instanceof Error ? error.message : '暂时无法保存决定。');
    }
    finally { setBusy(undefined); }
  }
  const visible = projectId ? items.filter(item => item.project_id === projectId) : items;
  const filterActive = Object.values(filters).some(value => value.trim());
  const heading = approved ? skills ? '技能草稿' : '已确认的沉淀' : '自进化';
  function changePage(next: number) {
    setPage(next);
    setFiltering(true);
    document.getElementById('now-learning-heading')?.focus();
  }
  return <section className="panel now-section" aria-label={heading}>
    {approved ? <h3>{heading}</h3> : <header className="now-section-header">
      <Icon name="spark" /><h2 id="now-learning-heading" tabIndex={-1}>自进化{resultPage && !loadError
        ? `（${filterActive ? resultPage.count + ' / ' : ''}${resultPage.total}）` : ''}</h2>
      <Link className="now-section-link ui-text-link" to="/personal">查看已确认条目 →</Link>
    </header>}
    {!approved && <ListFilters label="自进化筛选" fields={learningFields} rows={(resultPage?.facets ?? []).map(row => ({
      project: row.project, status: placementLabels[row.status], type: labels[row.type],
    }))} values={filters} onChange={values => { setPage(1); setFiltering(true); setFilters(values); }} />}
    {error && <p role="alert">{error}</p>}
    {loadError ? <p role="alert">{loadError}</p> : !loaded ? <p role="status">正在读取…</p> :
      null}
    {filtering && <p className="now-filter-status" role="status">正在更新自进化列表…</p>}
    {!filtering && !!visible.length && <div className={approved ? 'now-decisions' : 'now-decisions now-attention-grid'}>{visible.map((item, index) => {
      const source = JSON.parse(item.reference_json) as { inputId?: string; threadId?: string; turnId?: string };
      const receipt = item.receipt_json ? JSON.parse(item.receipt_json) as { location: string; version: number } : undefined;
      const decision = item.decision_json ? JSON.parse(item.decision_json) as SavedDecision : undefined;
      const placementLabel = item.kind === 'skill' ? '选择技能落点' : '选择知识落点';
      return <article className="now-decision" data-tone={index % 3} key={item.id}>
        <header className="attention-card-heading"><h3>{item.title}</h3><span>{labels[item.kind]}</span></header>
        {!approved && <dl className="attention-card-meta">
          {item.project_id && <div><dt>项目</dt><dd>{item.project_name ?? item.project_id}</dd></div>}
          <div><dt>状态</dt><dd>{placementLabels[item.placement_status ?? 'review']}</dd></div>
        </dl>}
        <p className="copy">{item.content}</p>
        <details>
          <summary>适用条件与来源</summary>
          <p><strong>适用条件</strong> {item.applicability}</p>
          <p><strong>验证方式</strong> {item.verification}</p>
          <p><strong>来源归属</strong> {item.project_id ? '项目' : '个人'}</p>
          {source.inputId ? <Link className="ui-icon-action" title="查看原执行" aria-label="查看原执行" to={'/panorama?input=' + encodeURIComponent(source.inputId)}><Icon name="external" /></Link>
            : source.threadId && <><p>Codex 会话 {source.threadId}</p><p>轮次 {source.turnId}</p></>}
        </details>
        {decision && <p>{decision.scope === 'global' ? '全局' : decision.scope === 'project' ? '项目' : '个人'}{decision.kind === 'skill' ? '技能库 · 草稿'
          : `知识库 · ${decision.medium === 'document' ? '文档' : '数据库片段'} · ${natureOptions.find(item => item.value === decision.nature)?.label ?? '知识'}${decision.scopeLabel ? ' · ' + decision.scopeLabel : ''}`}</p>}
        {receipt && <p style={{ overflowWrap: 'anywhere' }}>已保存 · 第 {receipt.version} 版 · <a href={'/api/v2/learning/' + encodeURIComponent(item.id) + '/file'}>{receipt.location}</a></p>}
        {!approved && !item.placement_status && <>
          <div className="now-decision-actions card-action-bar">
            <button type="button" className="ui-icon-action" title={placementLabel} aria-label={placementLabel}
              aria-expanded={placementId === item.id} aria-controls={`learning-placement-${item.id}`}
              onClick={() => setPlacementId(current => current === item.id ? undefined : item.id)}><Icon name="layers" /></button>
            <ConfirmIconAction title="关闭候选" label={`关闭候选：${item.title}`} subject={item.title}
              description="这条候选会从自进化列表移除，原始执行记录会保留。"
              disabled={!!busy} onConfirm={() => decide(item.id, 'dismiss')} />
          </div>
          <div className="learning-placement" id={`learning-placement-${item.id}`} hidden={placementId !== item.id}>
            {placementId === item.id && <PlacementForm item={item} busy={!!busy} submit={fields => void decide(item.id, 'approve', fields)} />}
          </div>
        </>}
        {item.placement_status === 'pending' || item.placement_status === 'running' ? <p role="status">已确认，正在处理保存请求。</p> : null}
        {item.placement_status === 'failed' && <>
          <p role="alert">{item.placement_reason?.replace(/^PLACEMENT_EXISTS:\s*/, '')}</p>
          <button className="quiet" disabled={!!busy} onClick={() => void decide(item.id, 'retry')}>重试原决定</button>
          {item.placement_reason?.startsWith('PLACEMENT_EXISTS:') && <details><summary>选择新的知识落点</summary>
            <PlacementForm item={item} busy={!!busy} submit={fields => void decide(item.id, 'approve', fields)} />
          </details>}
        </>}
      </article>;
    })}</div>}
    {!approved && !filtering && resultPage && resultPage.lastPage > 1 && <nav className="now-list-pagination" aria-label="自进化分页">
      <button type="button" className="quiet" disabled={resultPage.page === 1} onClick={() => changePage(resultPage.page - 1)}>上一页</button>
      <span>{resultPage.page} / {resultPage.lastPage}</span>
      <button type="button" className="quiet" disabled={resultPage.page === resultPage.lastPage} onClick={() => changePage(resultPage.page + 1)}>下一页</button>
    </nav>}
  </section>;
}
