import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { hasPersonalRequirementSchedule, requirementAcceptanceBaseline, type RequirementDetail, type RequirementDirectory } from '../../../shared/requirements';
import { FieldMultiSelect } from '../../components/ui/FieldMultiSelect';
import { FieldSelect } from '../../components/ui/FieldSelect';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { RequirementPanorama } from './RequirementPanorama';
import { RequirementTimeline, RequirementWorkspace } from './RequirementWorkspace';
import { Icon } from '../../components/icons/Icon';
import { CreationChat } from '../../components/ui/CreationChat';
import { postJson } from '../../infrastructure/http';

function status(requirement: RequirementDetail) {
  if (requirement.acceptance?.verdict === 'accepted') return '验收通过';
  if (requirement.acceptance?.verdict === 'returned') return '验收退回';
  return '';
}

function requirementLink(id?: string) {
  return '/?' + new URLSearchParams({ ...(id ? { id } : {}) });
}

async function request<T>(url: string, options: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const result = await response.json();
  if (!response.ok) throw new RequirementRequestError(response.status, result.error?.message ?? '需求操作失败。');
  return result;
}

class RequirementRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

type Save = (action: string, fields: Record<string, unknown>) => void;

function NewRequirement({directory,save,close}:{directory:RequirementDirectory;save:Save;close:()=>void}) {
  const review=useRef<HTMLFormElement>(null);
  const projects=directory.projects.filter(p=>p.active);
  const work=directory.work.filter(w=>!directory.requirements.some(r=>r.workIds.includes(w.id)));
  return <CreationChat<{title:string;scope:string;projectId:string;question:string;options:string[]}> title="新增需求" prompt="想解决什么问题？" capability="本地需求" close={close} confirmOnly
    reply={async (messages,signal,model)=>{
      return postJson('/api/commands/v2/work-preview',{kind:'requirement',messages,model,projects:projects.map(({id,name})=>({id,name}))},signal);
    }} question={v=>v.question} options={v=>v.options}
    preview={({title,scope,projectId})=><form className="chat-review" ref={review} onSubmit={e=>e.preventDefault()}>
      需求名称<input key={title} aria-label="需求名称" name="title" maxLength={200} defaultValue={title}/>
      业务范围<textarea key={scope} aria-label="业务范围" name="scope" maxLength={4000} defaultValue={scope}/>
      归属项目<select key={projectId} aria-label="归属项目" name="projectId" defaultValue={projects.length===1?projects[0].id:projects.some(p=>p.id===projectId)?projectId:''}>
        <option value="">请选择项目</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>
      {!!work.length&&<>关联事项（选填）<select multiple name="workIds" aria-label="关联事项">{work.map(w=>
        <option key={w.id} value={w.id}>{w.title}</option>)}</select></>}
    </form>}
    save={async()=>{
      const data=new FormData(review.current!);
      if(!data.get('projectId')||!String(data.get('title')).trim()||!String(data.get('scope')).trim())throw new Error('请填写名称、范围并选择归属项目。');
      await save('create',{title:data.get('title'),scope:data.get('scope'),projectId:data.get('projectId'),workIds:data.getAll('workIds')});
    }}/>;
}

function RequirementEditor({ directory, requirement, locked, save, cancel }: {
  directory: RequirementDirectory; requirement?: RequirementDetail; locked: boolean; save: Save; cancel: () => void;
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    save(requirement ? 'update' : 'create', { projectId: data.get('projectId'), title: data.get('title'),
      scope: data.get('scope'), workIds: data.getAll('workIds') });
  }
  const projects = directory.projects.filter(project => project.active || project.id === requirement?.projectId)
    .map(project => ({ value: project.id, label: project.name }));
  const work = directory.work.filter(item => !directory.requirements.some(other =>
    other.id !== requirement?.id && other.workIds.includes(item.id)));
  const workOptions = work.map(item => ({ value: item.id, label: item.title,
    detail: directory.projects.find(project => project.id === item.projectId)?.name ?? item.projectId }));
  for (const id of requirement?.workIds ?? []) {
    if (!workOptions.some(option => option.value === id)) workOptions.push({ value: id, label: '暂不可读取的事项', detail: id });
  }
  return <form className="goal-edit" onSubmit={submit}>
    <fieldset disabled={locked}>
      <legend>{requirement ? '编辑需求' : '新建需求'}</legend>
      <label>需求名称<input name="title" required maxLength={200} defaultValue={requirement?.title} /></label>
      <FieldSelect label="归属项目" name="projectId" options={projects} defaultValue={requirement?.projectId} required />
      <label>业务范围<textarea name="scope" rows={4} maxLength={4000} required defaultValue={requirement?.scope} /></label>
      <FieldMultiSelect label="关联事项" name="workIds" options={workOptions} defaultValue={requirement?.workIds ?? []} />
      <div className="actions"><button className="button">保存需求</button>
        <button type="button" className="quiet" onClick={cancel}>取消</button></div>
    </fieldset>
  </form>;
}

function AcceptanceEditor({ requirement, locked, save }: { requirement: RequirementDetail; locked: boolean; save: Save }) {
  const [open, setOpen] = useState(false);
  if (!open) return <button type="button" className="quiet" disabled={locked} onClick={() => setOpen(true)}>登记整体验收</button>;
  const canAccept = requirement.goals.length > 0 && requirement.goals.every(goal => goal.status === 'confirmed') &&
    requirement.work.length === requirement.workIds.length && requirement.work.every(item => item.status === 'completed');
  return <form className="goal-edit" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    save('acceptance', { verdict: data.get('verdict'), evidence: data.get('evidence'), baseline: requirementAcceptanceBaseline(requirement) });
  }}>
    <fieldset disabled={locked}>
      <legend>登记整体验收</legend>
      <FieldSelect label="验收结论" name="verdict" required options={[
        { value: 'accepted', label: '通过', disabled: !canAccept }, { value: 'returned', label: '退回' },
      ]} />
      {!canAccept && <p className="copy">通过前请确认全部需求目标，并完成所有关联事项。</p>}
      <label>验收依据<textarea name="evidence" rows={4} maxLength={4000} required /></label>
      <div className="actions"><button className="button">保存验收结论</button>
        <button type="button" className="quiet" onClick={() => setOpen(false)}>取消</button></div>
    </fieldset>
  </form>;
}

function RequirementSummary({ requirement, directory, locked, save, edit, resourceTarget, refresh, readError }: {
  readError: string;
  requirement: RequirementDetail; directory: RequirementDirectory; locked: boolean; save: Save; edit: () => void; resourceTarget: HTMLElement | null; refresh: () => void;
}) {
  const projectName = (id: string) => directory.projects.find(project => project.id === id)?.name ?? id;
  const accepted = requirement.acceptance?.verdict === 'accepted';
  const [removing, setRemoving] = useState(false);
  const [chatting, setChatting] = useState(false);
  const scope = requirement.scope;
  return <>
    <header className="requirement-detail-heading">
      <div className="requirement-heading-body">
        <div className="requirement-title-row">
          <h2>{requirement.title}</h2>
          <RequirementPanorama requirement={requirement} refresh={refresh} readError={readError}/>
        </div>
        <p>{projectName(requirement.projectId)}
        {requirement.issueTracker && <small className="requirement-sync-time">最近同步 {new Date(requirement.issueTracker.lastReadAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</small>}
        {requirement.issueTracker && <><span className="requirement-personal-schedule">{requirement.issueTracker.state}</span>
          <small>个人排期 · {hasPersonalRequirementSchedule(requirement.issueTracker) ? '已排期' : '未排期'}</small></>}</p></div>
      <Menu.Root><Menu.Trigger className="requirement-more" disabled={locked} title="更多需求操作" aria-label="更多需求操作">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>
      </Menu.Trigger><Menu.Portal><Menu.Content className="field-select-menu" align="end">
        {!accepted && !requirement.archived && <Menu.Item className="field-select-option" onSelect={edit}>编辑需求</Menu.Item>}
        {!requirement.archived && <Menu.Item className="field-select-option" onSelect={() => save('archive', {})}>归档需求</Menu.Item>}
        <Menu.Item className="field-select-option" onSelect={() => setRemoving(true)}>删除需求</Menu.Item>
      </Menu.Content></Menu.Portal></Menu.Root>
    </header>
    {requirement.archived && <p role="status">已归档 · 仅供查阅</p>}
    {removing && <section className="goal-related" aria-label="确认删除需求">
      <h3>删除「{requirement.title}」？</h3>
      <p>删除本地需求、聊天和文档，无法撤销。有关联目标或事项时，请使用归档。</p>
      <div className="actions"><button className="quiet" disabled={locked} onClick={() => setRemoving(false)}>取消</button>
        <button className="button" disabled={locked} onClick={() => save('delete', {})}>确认删除</button></div>
    </section>}
    <div className="goal-tabs" role="tablist" aria-label="需求视图"><button role="tab" aria-selected={!chatting} onClick={() => setChatting(false)}>需求详情</button><button role="tab" aria-selected={chatting} onClick={() => setChatting(true)}>沟通</button></div>
    <div hidden={chatting}>
    <RequirementTimeline requirement={requirement} />
    {scope&&<section className="goal-related"><h3>目标与背景</h3>
    {scope && <p>{scope}</p>}
    </section>}
    {(requirement.goals.length>0||(!accepted&&!requirement.archived))&&<section className="goal-related">
      <h3>需求目标
        {!accepted && !locked && !requirement.archived && <Link title="新建需求目标" aria-label="新建需求目标" to={'/goals?' + new URLSearchParams({ new: '1', requirement: requirement.id })}><Icon name="plus"/></Link>}
      </h3>
      {requirement.goals.length ? <ul>{requirement.goals.map(goal => <li key={goal.id}>
        <Link to={'/goals?' + new URLSearchParams({ goal: goal.id })}>{goal.title}</Link> · {goal.status === 'confirmed' ? '已确认' : '草拟'}
      </li>)}</ul> : null}
    </section>}
    {(requirement.acceptance || requirement.goals.some(goal => goal.status === 'confirmed')) && <section className="goal-related">
      <h3>整体验收</h3>
      {requirement.acceptance && <p>{status(requirement)}</p>}
      {requirement.acceptance && <>
        <p className="requirement-scope">{requirement.acceptance.evidence}</p>
        <p className="copy">{requirement.acceptance.actor} · {new Date(requirement.acceptance.recordedAt).toLocaleString()}</p>
        <details><summary>查看验收时的目标和事项</summary>
          <ul>{requirement.acceptance.goals.map(goal => <li key={goal.id}>{goal.title} · 版本 {goal.version}</li>)}</ul>
          <ul>{requirement.acceptance.work.map(item => <li key={item.id}>{item.title} · {projectName(item.projectId)} · 修订 {item.revision}</li>)}</ul>
        </details>
      </>}
      {!accepted && !requirement.archived && requirement.goals.some(goal => goal.status === 'confirmed') &&
        <AcceptanceEditor key={requirement.revision} requirement={requirement} locked={locked} save={save} />}
    </section>}
    </div>
    <div className={chatting ? 'requirement-chat-mode' : 'requirement-detail-chat'}>
      <RequirementWorkspace key={requirement.id} projectName={projectName} requirement={requirement} resourceTarget={resourceTarget} chatVisible={chatting} onChat={() => setChatting(true)} onUpdated={refresh} />
    </div>
  </>;
}

export function RequirementsPage() {
  const [params, setParams] = useSearchParams();
  const [directory, setDirectory] = useState<RequirementDirectory>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [readError, setReadError] = useState('');
  const [editing, setEditing] = useState<'create' | 'update'>();
  const [pending, setPending] = useState<string>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const detailHeading = useRef<HTMLElement>(null);
  const id = params.get('id');
  const directDetail=useRef(!!id);
  const view = params.get('view') === 'archived' ? 'archived' : 'active';
  const [notice, setNotice] = useState('');
  const [query,setQuery]=useState('');
  const [wide,setWide]=useState(false);
  const [resourceTarget, setResourceTarget] = useState<HTMLDivElement | null>(null);
  const requirement = directory?.requirements.find(item => item.id === id);
  const visibleItems=useMemo(()=>{
    if(!directory)return [];
    const released = (item: RequirementDetail) => ['已上线','已投产'].includes(item.issueTracker?.state ?? '');
    const recent = directory.requirements.filter(released)
      .sort((a,b)=>(b.issueTracker?.updatedAt ?? 0)-(a.issueTracker?.updatedAt ?? 0));
    const regular = directory.requirements.filter(item=>!released(item) && !!item.archived===(view==='archived'));
    return [...regular,...(view==='active'?recent.slice(0,5):recent)];
  },[directory,view]);
  const locked = busy || !!pending;
  useEffect(() => {
    const controller = new AbortController();
    request<RequirementDirectory>('/api/v2/requirements?view=all', { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setReadError('');
      if (!controller.signal.aborted) setDirectory(result);
    })
      .catch(error => { if (!controller.signal.aborted) setReadError(error.message); });
    return () => controller.abort();
  }, [reload, view]);
  useEffect(() => {
    detailHeading.current?.scrollTo(0,0);
    resourceTarget?.scrollTo(0,0);
    if(editing||directDetail.current)document.body.classList.add('mobile-goal');
    directDetail.current=false;
    if (id && matchMedia('(max-width: 800px)').matches) detailHeading.current?.focus({preventScroll:true});
  }, [id,editing,resourceTarget]);
  useEffect(() => {
    if (!id && !editing && visibleItems.length) {
      setParams({id:visibleItems[0].id,...(view === 'archived' ? {view} : {})},{replace:true});
    } else if(requirement?.archived && view==='active' && !visibleItems.includes(requirement)) {
      setParams({id:requirement.id,view:'archived'},{replace:true});
    }
  }, [visibleItems, requirement, id, editing, view, setParams]);

  async function save(action: string, fields: Record<string, unknown>) {
    if (inFlight.current) return;
    inFlight.current = true;
    const body = pending ?? JSON.stringify({ operationKey: crypto.randomUUID(), action, id,
      expectedRevision: requirement?.revision, ...fields });
    setBusy(true);
    setError('');
    try {
      const result = await request<RequirementDetail & { disposition?: string }>('/api/commands/v2/requirements', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(15000),
      });
      setDirectory(current => current && { ...current,
        requirements: [...(result.disposition ? [] : [result]), ...current.requirements.filter(item => item.id !== result.id)] });
      setParams({ ...(view === 'archived' ? { view } : {}), ...(!result.disposition ? { id: result.id } : {}) });
      setReload(value=>value+1);
      setNotice(result.disposition === 'deleted' ? '需求已删除，后续同步不会重新导入。' : result.disposition === 'archived' ? '需求已归档，可在“已归档”查看。' : '');
      setEditing(undefined);
      setPending(undefined);
    } catch (error) {
      const uncertain = !(error instanceof RequirementRequestError) || error.status >= 500;
      setPending(uncertain ? body : undefined);
      setError(uncertain ? '保存结果待核对，请重试原操作。' : (error as Error).message);
      if(action==='create'){
        if(uncertain)throw new TypeError('保存结果待核对，请用原提交重试。');
        throw new Error((error as Error).message);
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const matching = visibleItems.filter(item=>[item.title,item.issueTracker?.state,...Object.values(item.issueTracker?.people??{}),directory?.projects.find(project=>project.id===item.projectId)?.name].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="goal-workspace requirements-layout" data-wide={wide||!!editing}><aside className="goal-rail">
  <header className="goal-header"><h1>{view === 'archived' ? '已归档需求' : '需求'}</h1>
    {view === 'active' && <button className="ui-icon-action" title="新建需求" aria-label="新建需求" disabled={locked || !directory} onClick={() => { document.body.classList.add('mobile-goal');setEditing('create'); setError(''); }}><Icon name="plus" /></button>}
  </header>
    <label data-goal-search><Icon name="search"/><input aria-label="搜索需求" placeholder="搜索需求、项目或负责人" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <div className="goal-filter">{['active','archived'].map(key=><button key={key} disabled={locked} aria-pressed={view===key} onClick={()=>{
      if(key===view)return;
      setDirectory(undefined); setEditing(undefined);setError('');setNotice('');setQuery('');setParams(key==='active'?{}:{view:key});
    }}>{key==='active'?'当前':'已归档'}</button>)}</div>
    {matching?.map((item,index) => <Link key={item.id} className="goal-list-item" data-recent={view==='active'&&item.archived&&!matching[index-1]?.archived}
      to={requirementLink(item.id) + (view === 'archived' ? '&view=archived' : '')} aria-current={item.id === id ? true : undefined} onClick={event => {
        if (locked) event.preventDefault();
        else { setEditing(undefined); setError('');setNotice('');document.body.classList.add('mobile-goal'); }
      }}>
      <div><strong>{item.title}</strong><small><i data-state={item.issueTracker?.state}/>{item.issueTracker?.state ?? (status(item)||'新建')}</small>
        <div className="requirement-owners">
          {item.issueTracker?.people?.product && <span>产品 {item.issueTracker.people.product}</span>}
          {item.issueTracker?.people?.technical && <span>技术 {item.issueTracker.people.technical}</span>}
          {item.issueTracker?.people?.frontend && <span>前端 {item.issueTracker.people.frontend}</span>}
        </div>
      </div>
    </Link>)}
  </aside><article className="goal-center" aria-label="需求详情" ref={detailHeading} tabIndex={-1}>
    <button className="goal-mobile-back" onClick={()=>document.body.classList.remove('mobile-goal')}>‹ 需求列表</button>
    {!editing&&requirement&&<button className="req-fold" aria-label={wide?'展开资料栏':'收起资料栏'} title={wide?'展开资料栏':'收起资料栏'} onClick={()=>setWide(!wide)}><Icon name="panel"/></button>}
    {notice && <p role="status">{notice}</p>}
    {readError && <p role="alert">需求读取失败，{readError} <button onClick={() => setReload(value => value + 1)}>重新读取</button></p>}
    {error && <p role="alert">{error}</p>}
    {pending && <button className="button" disabled={busy} onClick={() => void save('', {})}>核对并重试原操作</button>}
    {!pending && error && <button className="quiet" onClick={() => { setError(''); setReload(value => value + 1); }}>重新读取</button>}
    {!directory && !error && !readError && <p role="status">正在读取需求…</p>}
    {directory && editing==='create' && <NewRequirement directory={directory} save={save} close={()=>setEditing(undefined)}/>}
    {directory && editing==='update' && <RequirementEditor key={editing + id} directory={directory} requirement={requirement}
      locked={locked} save={save} cancel={() => setEditing(undefined)} />}
    {directory && !editing && (requirement ? <RequirementSummary key={requirement.id} requirement={requirement} directory={directory} readError={readError}
      locked={locked} save={save} edit={() => setEditing('update')} resourceTarget={resourceTarget} refresh={() => setReload(value=>value+1)} />
      : id&&<p role="alert">找不到此需求。</p>)}
  </article><div className="goal-journal" ref={setResourceTarget} /></div>;
}
