import {OrcaDialog} from '../project/components/OrcaDialog';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { GoalJournal } from './GoalJournal';
import { CreationChat } from '../../components/ui/CreationChat';
import { GoalControlsHost, GoalOptions } from './GoalLifecycle';
import { GoalAction } from './GoalAction';
import { GoalPanoramaDialog } from './GoalPanorama';
import * as Menu from '@radix-ui/react-dropdown-menu';
import * as Tabs from '@radix-ui/react-tabs';
import './workspace.css';
import { FieldSelect } from '../../components/ui/FieldSelect';
import { FieldMultiSelect } from '../../components/ui/FieldMultiSelect';
import type { GoalConfiguration } from '../../../shared/goal-configuration';
import { Link, useSearchParams } from 'react-router';
import { Icon } from '../../components/icons/Icon';
import { goalStatus, statuses, type GoalIndex } from './types';

type Directory = { owner: string; goals: GoalConfiguration[]; projects: { id: string; name: string; status: string }[]; requirements: { id: string; title: string }[] };

async function read<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error?.message ?? '暂时无法读取或保存目标。');
  return value;
}

type Preview={
  title:string;question:string;options:string[];objective:string;projectId:string;deadline:string;
  purpose:'delivery'|'value';includes:string;excludes:string;deliverable:string;constraint:string;
  criteria:{requirement:string;method:string;evidence:string;suggested:boolean}[];
};

function CreateGoal({directory,requirementId,close,created}:{
  directory:Directory;requirementId?:string;close:()=>void;created:(goal:GoalConfiguration)=>void;
}) {
  const requirement=directory.requirements.find(item=>item.id===requirementId);
  const project=(item:Preview)=>directory.projects.find(p=>p.id===item.projectId&&p.status!=='archived');
  return <CreationChat<Preview> title="新增目标" prompt="你想实现什么？" capability="目标创建助手"
    close={close} question={item=>item.question} options={item=>item.options}
    reply={async(messages,signal,model)=>{
      if(requirementId&&!requirement)throw new Error('关联需求已不可用，请关闭后重新选择。');
      const item=await read<Preview & {modelUsed?:string}>('/api/commands/v2/goals/preview',{
        method:'POST',headers:{'Content-Type':'application/json'},signal,body:JSON.stringify({messages,requirementId,model})
      });
      if(!item.question){
        if(!requirement&&item.projectId&&!project(item))throw new Error('未找到匹配的项目，请说明项目名称或指定为全局目标。');
        if(!item.criteria.length||!item.title||!item.objective||item.deadline&&!Number.isFinite(Date.parse(item.deadline)))
          throw new Error('预览不完整，请补充预期结果后重试。');
      }
      return item;
    }}
    preview={item=><article>
      <h3>{item.title}</h3>
      <small>{requirement?.title??project(item)?.name??'全局目标'} · {item.deadline?new Date(item.deadline).toLocaleString():'未指定期限'}</small>
      <p>{item.objective}</p>
      <strong>验收标准</strong>
      <ul>{item.criteria.map((criterion,i)=><li key={i}>{criterion.requirement} {criterion.suggested&&<small>AI 建议</small>}</li>)}</ul>
      <details><summary>范围与验证方法</summary>
        <p>用途　{item.purpose==='delivery'?'交付':'价值'}<br/>纳入　{item.includes}<br/>排除　{item.excludes}</p>
        {item.deliverable&&<p>交付　{item.deliverable}</p>}{item.constraint&&<p>约束　{item.constraint}</p>}
        {item.criteria.map((c,i)=><p key={i}>{i+1}. {c.method}<br/>证据　{c.evidence}</p>)}
      </details>
    </article>}
    save={async(item,conversation,confirm,operationKey)=>{
      const input={...item,subjectType:requirement?'requirement':item.projectId?'project':'global',
        subjectId:requirement?.id??(item.projectId||null),contributingProjectRefs:[],
        criteria:item.criteria.map(c=>({...c,required:true})),dueAt:item.deadline?Date.parse(item.deadline):null};
      const result=await read<GoalConfiguration>('/api/commands/v2/goals',{method:'POST',headers:{'Content-Type':'application/json'},
        signal:AbortSignal.timeout(15000),body:JSON.stringify({operationKey,action:'create',reason:'对话创建目标',input,conversation,confirm})});
      created(result);
    }}/>;
}

function GoalEditor({ goal, directory, requirementId, save }: {
  goal?: GoalConfiguration; directory: Directory; requirementId?: string; save: (input: unknown, reason: string) => Promise<void>;
}) {
  const [subject, setSubject] = useState<GoalConfiguration['subjectType']>(goal?.subjectType ?? (requirementId ? 'requirement' : 'global'));
  const [count, setCount] = useState(goal?.acceptanceCriteria.length ?? 0);
  const [busy, setBusy] = useState(false);
  const projects = directory.projects.filter(project => project.status !== 'archived').map(project => ({ value: project.id, label: project.name }));
  const requirements = directory.requirements.map(requirement => ({ value: requirement.id, label: requirement.title }));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const deadline = String(form.get('deadline') ?? '');
    const criteria = Array.from({ length: count }, (_, index) => ({
      requirement: form.get(`requirement-${index}`), method: form.get(`method-${index}`),
      evidence: form.get(`evidence-${index}`), required: form.has(`required-${index}`),
    }));
    setBusy(true);
    try { await save({ ...Object.fromEntries(form), subjectType: subject, subjectId: goal?.subjectId ?? form.get('subjectId'),
      contributingProjectRefs: subject === 'global' ? form.getAll('projects') : [], criteria,
      dueAt: deadline ? new Date(deadline).getTime() : null }, String(form.get('reason'))); }
    finally { setBusy(false); }
  }
  return <form className="goal-edit goal-composer" onSubmit={submit}><fieldset disabled={busy}>
    <label className="goal-name">目标名称<input name="title" placeholder="希望达成什么？" required defaultValue={goal?.title} /></label>
    <FieldSelect<GoalConfiguration['subjectType']> label="归属" value={subject} disabled={!!goal} onChange={setSubject}
      options={[{value:'global',label:'全局'},{value:'project',label:'项目',disabled:!projects.length},{value:'requirement',label:'需求',disabled:!requirements.length}]} />
    {subject === 'project' && <FieldSelect label="归属项目" name="subjectId" defaultValue={goal?.subjectId ?? undefined} disabled={!!goal} options={projects} required />}
    {subject === 'requirement' && <FieldSelect label="归属需求" name="subjectId" defaultValue={goal?.subjectId ?? requirementId} disabled={!!goal} options={requirements} required />}
    {subject === 'global' && <FieldMultiSelect label="贡献项目" name="projects" options={projects} defaultValue={goal?.contributingProjectRefs ?? []} />}
    <FieldSelect label="用途" name="purpose" defaultValue={goal?.purpose ?? 'delivery'} options={[{value:'delivery',label:'交付'},{value:'value',label:'价值'}]} />
    <label>预期期限<input name="deadline" type="datetime-local" defaultValue={goal?.dueAt ? new Date(goal.dueAt - new Date(goal.dueAt).getTimezoneOffset() * 60000).toISOString().slice(0,16) : ''} /></label>
    <label className="goal-wide">预期结果<textarea name="objective" placeholder="描述可以验证的结果" required defaultValue={goal?.objective} /></label>
    <label>纳入范围<textarea name="includes" required defaultValue={goal?.scopeRef.includes} /></label>
    <label>排除范围<textarea name="excludes" required defaultValue={goal?.scopeRef.excludes} /></label>
    <label>预期交付<textarea name="deliverable" defaultValue={goal?.deliverableSpecRefs[0]?.description} /></label>
    <label>目标约束<textarea name="constraint" defaultValue={goal?.constraintRefs[0]?.description} /></label>
    {Array.from({ length: count }, (_, index) => <fieldset key={index}><legend>验收标准 {index + 1}</legend>
      <label>要求<input name={`requirement-${index}`} required defaultValue={goal?.acceptanceCriteria[index]?.requirement} /></label>
      <label>验证方法<input name={`method-${index}`} required defaultValue={goal?.acceptanceCriteria[index]?.verificationSpecRef.method} /></label>
      <label>证据要求<input name={`evidence-${index}`} required defaultValue={goal?.acceptanceCriteria[index]?.evidenceSpecRef.requirement} /></label>
      <label><input type="checkbox" name={`required-${index}`} defaultChecked={goal?.acceptanceCriteria[index]?.required ?? true} />必需</label>
    </fieldset>)}
    <div className="goal-wide">完成条件 <GoalAction icon="plus" type="button" disabled={count >= 30} onClick={() => setCount(count + 1)}>添加标准</GoalAction>
    {count > 0 && <GoalAction icon="trash" type="button" onClick={() => setCount(count - 1)}>移除最后一条</GoalAction>}</div>
    {goal ? <label className="goal-wide">变更依据<input name="reason" required /></label> : <input type="hidden" name="reason" value="人工登记目标" />}
    <footer className="goal-wide"><small>负责人 · {directory.owner}</small><GoalAction icon="check">{busy ? '保存中…' : goal?.status === 'confirmed' ? '确认调整并重新核验' : '保存草稿'}</GoalAction></footer>
  </fieldset></form>;
}

export function V2Goals({execution}: {execution: (id: string, configured: boolean, reload: () => void, sidebar: HTMLElement|null, version:number) => ReactNode}) {
  const [params,setParams] = useSearchParams();
  const [sidebar, setSidebar] = useState<HTMLElement|null>(null);
  const [directory, setDirectory] = useState<Directory>();
  const [existing, setExisting] = useState<GoalIndex>();
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [filter,setFilter]=useState('全部');
  const [wide,setWide]=useState(false);
  const [pane,setPane]=useState('概览');
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    read<GoalIndex>('/api/goals', { signal: controller.signal }).then(setExisting)
      .catch(() => { if (!controller.signal.aborted) setMessage('暂无法读取已有目标。'); });
    return () => controller.abort();
  }, [reload]);
  useEffect(() => {
    setEditing(false);
    setMessage('');
  }, [params]);
  useEffect(() => {
    const controller = new AbortController();
    read<Directory>('/api/v2/goals', { signal: controller.signal }).then(setDirectory)
      .catch(error => { if (!controller.signal.aborted) setMessage(error.message); });
    return () => controller.abort();
  }, [reload]);
  const items = new Map(existing?.goals.map(item => [item.id,{...item,label: statuses[goalStatus(item)],updated:item.execution_updated_at ?? 0}]));
  const configured = directory?.goals.map(item => ({
    id:item.id,title:item.title,label:items.get(item.id)?.label ?? (item.status === 'draft' ? '草拟' : '已确认'),
    updated:items.get(item.id)?.updated || item.updatedAt,
  })) ?? [];
  const ids = new Set(configured.map(item => item.id));
  const ordered = [...configured,...Array.from(items.values()).filter(item => !ids.has(item.id))]
    .sort((a,b)=>b.updated-a.updated || a.id.localeCompare(b.id));
  const matches=ordered.filter(item=>(filter==='全部'||item.label===filter)&&item.title.toLowerCase().includes(query.trim().toLowerCase()));
  const requested=params.get('goal')??params.get('id');
  const keepRequested=requested&&((!query&&filter==='全部')||matches.some(item=>item.id===requested));
  const selected=params.has('new')?'':keepRequested?requested:matches[0]?.id??'';
  const goal = directory?.goals.find(item => item.id === selected);
  const active = existing?.goals.find(item => item.id === selected);
  useEffect(()=>{setPane('概览');setWide(false)},[selected]);
  useEffect(()=>{document.body.classList.toggle('mobile-goal',!!requested||params.has('new'))},[params,requested]);
  async function submit(action: string, reason: string, input?: unknown) {
    if (busy) return;
    const body = pending ?? JSON.stringify({ operationKey: crypto.randomUUID(), action, id: goal?.id, expectedRevision: goal?.revision, reason, input });
    setBusy(true);
    try {
      const result = await read<GoalConfiguration>('/api/commands/v2/goals', { method: 'POST', headers: {'Content-Type':'application/json'}, body, signal: AbortSignal.timeout(15000) });
      setDirectory(current => current && { ...current, goals: [result, ...current.goals.filter(item => item.id !== result.id)] });
      setQuery('');setFilter('全部');setParams({goal:result.id}); setEditing(false); setPending(undefined); setReload(value => value + 1);
      setMessage(result.status === 'confirmed' ? '目标版本已确认。' : '目标草稿已保存。');
    } catch (error) {
      const uncertain = error instanceof TypeError || error instanceof DOMException || error instanceof SyntaxError;
      setPending(uncertain ? body : undefined);
      setMessage(uncertain ? '结果待核对。可使用同一操作标识重试。' : (error as Error).message);
    } finally { setBusy(false); }
  }
  const detail = !editing && active && execution(selected,!!goal,() => setReload(value => value+1),sidebar,goal?.version ?? active.version);
  return <div className="goal-workspace project-workspace" data-wide={wide} data-pane={pane}><aside className="goal-rail">
    <header><h1>目标</h1><button aria-label="新增目标" title="新增目标" disabled={busy || !!pending || !directory}
      onClick={() => setParams({...Object.fromEntries(params),new:'1'},{replace:true})}>＋</button></header>
    {params.has('new')&&directory&&<CreateGoal directory={directory} requirementId={params.get('requirement')??undefined}
      close={()=>{const next=new URLSearchParams(params);next.delete('new');setParams(next,{replace:true})}}
      created={result=>{
        setDirectory({...directory,goals:[result,...directory.goals.filter(g=>g.id!==result.id)]});
        setQuery('');setFilter('全部');setParams({goal:result.id},{replace:true});setReload(n=>n+1);
      }}/>}
    <form data-goal-search onSubmit={event => event.preventDefault()}>
      <Icon name="search"/><input type="search" aria-label="搜索目标列表" placeholder="搜索目标" disabled={busy||!!pending} value={query} onChange={event => {setQuery(event.target.value);setEditing(false);if(params.has('new'))setParams({})}} /></form>
    <div className="goal-filter">{['全部',...new Set(ordered.map(item=>item.label))].map(label=>
      <button key={label} disabled={busy||!!pending} aria-pressed={filter===label} onClick={()=>{setFilter(label);setEditing(false);setParams({})}}>{label}</button>)}</div>
    <nav aria-label="目标列表">{matches.map(item =>
      <button className="goal-list-item" key={item.id} disabled={busy || !!pending} aria-current={selected === item.id}
        onClick={() => {setParams({goal:item.id}); setEditing(false);}}>
        <div><strong>{item.title}</strong><small><i data-state={item.label}/>{item.label}
          {item.updated>0&&<time>{new Date(item.updated).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})}</time>}</small></div>
      </button>)}</nav>
    </aside><article className="goal-center goal-detail" key={selected}>
    <button className="goal-mobile-back" onClick={()=>{setParams({});document.body.classList.remove('mobile-goal')}}>‹ 返回目标</button>
    <p role="status">{message}</p>
    {pending && <GoalAction icon="refresh" disabled={busy} onClick={() => void submit('', '')}>核对并重试原操作</GoalAction>}
    {!directory||!existing ? message?<GoalAction icon="refresh" onClick={() => {setMessage('');setReload(value => value + 1)}}>重新读取</GoalAction>:<p role="status">正在读取目标…</p> : <>
      {!editing&&requested&&selected===requested&&!active&&!goal&&<p role="alert">找不到这项目标，请在左侧重新选择。</p>}
      {editing && goal && <><div className="goal-title"><h2>调整目标</h2><GoalAction icon="close" disabled={busy} onClick={() => setEditing(false)}>取消</GoalAction></div>
        <GoalEditor key={selected} directory={directory} goal={goal} requirementId={params.get('requirement') ?? undefined}
          save={(input, reason) => submit(goal.status === 'confirmed' ? 'revise' : 'update', reason, input)} /></>}
      {!editing && goal && <GoalSummary pane={pane} setPane={setPane} wide={wide} toggle={()=>setWide(!wide)} goal={goal} status={active && statuses[goalStatus(active)]} directory={directory}
        locked={busy || !!pending} edit={() => setEditing(true)} confirm={() => void submit('confirm', '用户确认目标版本')}>
        {detail || <GoalJournal sidebar={sidebar} id={selected} version={goal.version} />}
      </GoalSummary>}
    </>}
    {directory&&existing&&!goal && detail && <><GoalTabs pane={pane} setPane={setPane}/>{detail}</>}
  </article><aside ref={setSidebar} className="goal-journal">
    {editing && <p>保存后可查看上下文和进展。</p>}
  </aside></div>;
}

function GoalTabs({pane,setPane}:{pane:string;setPane:(tab:string)=>void}){
  return <Tabs.Root value={pane} onValueChange={setPane}><Tabs.List className="goal-tabs" aria-label="目标详情">
    {['概览','进展','沟通'].map(name=><Tabs.Trigger key={name} value={name}>{name}</Tabs.Trigger>)}
  </Tabs.List></Tabs.Root>
}

function GoalSummary({goal,status,directory,locked,edit,confirm,children,pane,setPane,wide,toggle}: {
  pane:string;setPane:(tab:string)=>void;wide:boolean;toggle:()=>void;
  children: ReactNode;
  status?: string;
  goal: GoalConfiguration; directory: Directory;
  locked: boolean; edit: () => void; confirm: () => void;
}) {
  const requirement = directory.requirements.find(item => item.id === goal.subjectId);
  const [controls,setControls] = useState<HTMLDivElement|null>(null);
  const historyTab = useRef<HTMLButtonElement>(null);
  function openHistory() {
    if(wide)toggle();
    requestAnimationFrame(() => {
      historyTab.current?.click();
      historyTab.current?.focus({preventScroll:true});
      historyTab.current?.scrollIntoView({block:'nearest'});
    });
  }
  const options = <>
    <Menu.Item onSelect={edit}><Icon name="settings" />调整目标</Menu.Item>
    <Menu.Item onSelect={openHistory}><Icon name="wait" />查询历史</Menu.Item>
  </>;
  const project = directory.projects.find(item => item.id === goal.subjectId);
  return <>
    <div className="goal-title goal-summary-title">
      <span className="goal-state"><i data-state={status}/>{status ?? (goal.status === 'draft' ? '草稿' : '已确认')}</span>
      <div className="goal-command-bar" ref={setControls} />
      <OrcaDialog key={goal.id} projectId={project?.id} topic={('目标 '+goal.id+' · '+goal.title).slice(0,400)}/>
      {!status && <div className="goal-controls">
        <GoalPanoramaDialog id={goal.id} busy={locked} />
        {goal.status === 'draft' && <GoalAction icon="check" disabled={locked || !goal.acceptanceCriteria.length} onClick={confirm}>确认目标版本</GoalAction>}
        <GoalOptions locked={locked}>{options}</GoalOptions>
      </div>}
      <button className="goal-action collapse-context" onClick={toggle} title={wide?'展开上下文':'收起上下文'} aria-label={wide?'展开上下文':'收起上下文'}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"><path d="M3 4h18v16H3zM15 4v16"/></svg>
      </button>
    </div>
    <h2 className="goal-subject">{goal.title}</h2>
    <div className="goal-meta">{requirement ? <Link to={'/goals?tab=requirements&id='+requirement.id}>{requirement.title}</Link> : project?.name ?? '全局目标'}
      <span>{goal.purpose==='delivery'?'交付':'价值'} · 第 {goal.version} 版</span>
      {goal.dueAt && <time>{new Date(goal.dueAt).toLocaleDateString()} 截止</time>}
    </div>
    <GoalTabs pane={pane} setPane={setPane}/>
    <div className="overview-pane"><section className="goal-background"><h3>目标背景</h3><p>{goal.objective}</p>
      <h4>范围与约束</h4>
      <p>{goal.scopeRef.includes}</p>
      {goal.scopeRef.excludes && <p>排除 · {goal.scopeRef.excludes}</p>}
      {goal.constraintRefs.map(item => <p key={item.description}>{item.description}</p>)}
      {goal.contributingProjectRefs.length>0&&<p>贡献项目 · {goal.contributingProjectRefs.map(id=>directory.projects.find(p=>p.id===id)?.name??id).join('、')}</p>}
    </section>
    {goal.deliverableSpecRefs.length > 0 && <section><h3>预期交付</h3>{goal.deliverableSpecRefs.map(item => <p key={item.description}>{item.description}</p>)}</section>}
    <details className="criteria"><summary>验收要求与验证方法 · {goal.acceptanceCriteria.length}</summary>
      {goal.acceptanceCriteria.map((item,i)=><section key={i}><strong>{i+1}. {item.requirement} · {item.required?'必需':'可选'}</strong>
        <p>验证方法 · {item.verificationSpecRef.method}</p><p>证据要求 · {item.evidenceSpecRef.requirement}</p></section>)}
      <button disabled={locked} onClick={edit}>调整验收要求</button>
    </details>
    </div>
    <GoalControlsHost.Provider key={goal.revision} value={{container:controls,options,locked,historyTab,reveal:()=>{if(wide)toggle()}}}>{children}</GoalControlsHost.Provider>
  </>;
}
