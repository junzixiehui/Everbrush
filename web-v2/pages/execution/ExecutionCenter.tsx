import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { CaseDetail, CaseSummary } from '../../../shared/contracts';
import type { ExecutionInput } from '../../../shared/execution';
import type { SignalRetry, WorkSignal } from '../../../shared/overview';
import {DeleteQueueEntryButton} from '../../modules/work-item/Commands';
import {signalTitle} from '../../modules/work-item/parts';
import {Icon} from '../../components/icons/Icon';
import * as Tabs from '@radix-ui/react-tabs';
import {useQueueRead,showDetail} from './queue-read';
import {deliveryEvidence} from '../../modules/artifact';
import {RunReferences,runReferences,RunInputs,ExecutionContent,RunActivity} from '../../modules/execution/detail/ExecutionDetail';
import { IssueDelivery } from '../issues/IssueDelivery';
import { executionLabels, panoramaGraph, RecoveryHistory, ExecutionAction } from '../../modules/execution';
import { RetryStatus } from '../../modules/signal/components/RetryStatus';
import { displayTime } from '../../shared/utils/displayTime';
import { TaskPanoramaDialog } from './TaskPanoramaDialog';
import { useExecutionInputs, useExecutionView } from './useExecutionPanorama';

const filters = [
  ['all', '全部'], ['active', '运行中'], ['review', '等待执行或处理'], ['issue', '异常'], ['done', '已完成'],
] as const;
type Filter = typeof filters[number][0];
const updatedAt = (item: CaseSummary) => item.updated_at ?? Math.max(item.created_at, item.started_at ?? 0, item.finished_at ?? 0, item.attention_created_at ?? 0);
const week = 7 * 24 * 60 * 60 * 1000;
const boardColumns = [ ['review', '待验收'], ['active', '运行中'], ['waiting', '等待'], ['issue', '异常'], ['done', '已完成'] ] as const;

function inArchive(item: CaseSummary, cutoff: number) {
  if (updatedAt(item) >= cutoff) return false;
  if (item.work_status === 'cancelled') return true;
  if (item.work_status === 'awaiting_acceptance') return false;
  return item.status === 'failed' || item.work_status === 'completed' || item.run_status === 'succeeded';
}

function StatusMenu({ filter, onChange }: { filter: Filter; onChange: (value: Filter) => void }) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  function close() {
    if (disclosure.current) disclosure.current.open = false;
    trigger.current?.focus();
  }
  return <details className="queue-status-menu" ref={disclosure} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  }} onKeyDown={event => {
    if (event.key === 'Escape' && event.currentTarget.open) { event.preventDefault(); close(); }
  }}>
    <summary ref={trigger}>状态：{filters.find(([value]) => value === filter)?.[1]}<span aria-hidden="true">⌄</span></summary>
    <div role="group" aria-label="筛选执行状态">{filters.map(([value, label]) => <button key={value} type="button" aria-pressed={filter === value}
      onClick={() => { onChange(value); close(); }}><span>{label}</span>{filter === value && <span aria-hidden="true">✓</span>}</button>)}</div>
  </details>;
}

function queueState(item: CaseSummary) {
  if (item.work_status === 'cancelled') return { filter: 'all', label: '已废弃' };
  if (item.status === 'running') return { filter: 'active', label: '运行中' };
  if (item.status === 'failed') return { filter: 'issue', label: '失败' };
  if (item.status === 'unknown') return { filter: 'issue', label: '结果待核对' };
  if (item.work_status === 'awaiting_acceptance') return { filter: 'review', label: '待验收' };
  if (item.status === 'completed' && item.work_status !== 'completed') {
    return { filter: 'review', label: '本轮完成 · 事项未结' };
  }
  if (item.status === 'completed') return { filter: 'done', label: '已完成' };
  return { filter: 'review', label: item.status === 'queued' ? '等待执行' : item.status };
}

function boardStatus(item: CaseSummary) {
  const state = queueState(item);
  if (state.filter === 'active') return 'active';
  if (state.filter === 'done') return 'done';
  if (state.filter === 'issue' || item.work_status === 'cancelled') return 'issue';
  return state.label === '待验收' ? 'review' : 'waiting';
}

function panoramaTaskState(task: ExecutionInput) {
  const status = task.workStatus ?? '';
  const filter: Filter = status === 'completed' ? 'done' : status === 'running' ? 'active'
    : ['failed', 'unknown', 'blocked'].includes(status) ? 'issue' : 'review';
  return { filter, label: executionLabels[status] ?? status };
}

function CompletionReceipts({ cases }: { cases: CaseSummary[] }) {
  const previous = useRef<CaseSummary[]>([]);
  const [receipts, setReceipts] = useState<CaseSummary[]>([]);
  useEffect(() => {
    const running = new Set(previous.current.filter(item => item.status === 'running').map(item => item.run_id ?? item.id));
    previous.current = cases;
    const completed = cases.filter(item => running.has(item.run_id ?? item.id) && item.status === 'completed'
      && ['completed', 'awaiting_acceptance'].includes(item.work_status));
    if (completed.length) setReceipts(completed);
  }, [cases]);
  useEffect(() => {
    if (!receipts.length) return;
    const timer = setTimeout(() => setReceipts([]), 2600);
    return () => clearTimeout(timer);
  }, [receipts]);
  return <div className="execution-receipts" aria-live="polite">
    {receipts.map(item => <Link key={item.run_id ?? item.id} className="execution-receipt"
      to={'/runs?' + new URLSearchParams({ case: item.id })}>
      <span>{item.title}</span>
      <span className={`execution-badge ${queueState(item).filter}`}>{queueState(item).label}</span>
    </Link>)}
  </div>;
}

function ExecutionBoard({ items, selectedId, retries, onSelect, panoramaTasks, onSelectPanorama }: {
  retries: Map<string, SignalRetry>;
  items: CaseSummary[]; selectedId?: string; onSelect: (event: MouseEvent<HTMLButtonElement>, id: string) => void;
  panoramaTasks: ExecutionInput[]; onSelectPanorama: (event: MouseEvent<HTMLButtonElement>, id: string) => void;
}) {
  return <section className="execution-board" aria-label="执行看板" tabIndex={0}>
    {boardColumns.map(([key, label]) => {
      const records = items.filter(item => boardStatus(item) === key);
      const tasks = panoramaTasks.filter(task => {
        const state = panoramaTaskState(task).filter;
        return (state === 'review' && task.workStatus !== 'awaiting_acceptance' ? 'waiting' : state) === key;
      });
      return <section key={key} className="execution-board-column" aria-label={label}>
        <h2>{label} <small>{records.length + tasks.length}</small></h2>
        <div className="execution-board-cards">{records.map(item => {
          const retry = executionRetry(item, retries.get(item.signal_id));
          return <button type="button" className="execution-board-card"
          key={item.id} data-case-id={item.id} data-running={item.status === 'running' || undefined} aria-pressed={item.id === selectedId} onClick={event => onSelect(event, item.id)}>
          <strong>{item.title}</strong>
          {item.project_name && <small>{item.project_name}</small>}
          {key === 'issue' && <span className="execution-board-reason" title={item.error || undefined}>{item.error || queueState(item).label}</span>}
          {key === 'waiting' && <small>{queueState(item).label}</small>}
          {retry && <RetryStatus retry={retry} />}
          <small>更新 · <time dateTime={new Date(updatedAt(item)).toISOString()}>{displayTime(updatedAt(item))}</time></small>
        </button>})}
        {tasks.map(task => <button type="button" className="execution-board-card" key={task.id}
          aria-pressed={task.id === selectedId} onClick={event => onSelectPanorama(event, task.id)}>
          <strong>{task.title}</strong><small>{panoramaTaskState(task).label}</small>
        </button>)}</div>
      </section>;
    })}
  </section>;
}

function executionRetry(item: CaseSummary, retry?: SignalRetry): SignalRetry | undefined {
  return retry ?? (item.retry_run && item.status === 'running' ? { state: 'recovered' } : undefined);
}


export function ExecutionCenter({cases,signals,revision,refresh,loading}:{
  cases:CaseSummary[];signals:WorkSignal[];revision:number;refresh:()=>void;loading:boolean;
}){
  const [params,setParams]=useSearchParams();
  const [filter,setFilter]=useState<Filter>('all');
  const [query,setQuery]=useState('');
  const [board,setBoard]=useState(false);
  const [wide,setWide]=useState(false);
  const requested=params.get('case');
  const input=params.get('input');
  const cutoff=Date.now()-week;
  const archived=params.get('view')==='archive'||cases.some(item=>item.id===requested&&inArchive(item,cutoff));
  const panoramas=useExecutionInputs(archived?undefined:'');
  const keyword=query.trim().toLowerCase();
  const matches=(...values:unknown[])=>values.join(' ').toLowerCase().includes(keyword);
  const visible=cases.filter(item=>inArchive(item,cutoff)===archived && (archived||filter==='all'||queueState(item).filter===filter)
    && matches(item.title,item.project_name,item.workflow_name,item.id,item.error));
  const tasks=(archived?[]:panoramas.value??[]).filter(t=>t.title&&t.workStatus&&(filter==='all'||panoramaTaskState(t).filter===filter)&&matches(t.title,t.text,t.id));
  const rows=[
    ...visible.map(item=>({id:item.id,title:item.title,time:updatedAt(item),state:queueState(item),item,task:undefined})),
    ...tasks.map(task=>({id:task.id,title:task.title!,time:task.createdAt,state:panoramaTaskState(task),task,item:undefined}))
  ].sort((a,b)=>b.time-a.time);
  const selected=requested||input ? rows.find(row=>row.item?row.id===requested:row.id===input) : rows[0];
  const view=useExecutionView(selected?.task?.id);
  const graph=view.value && panoramaGraph(view.value);
  const delivery=view.value?.work?.delivery;
  const evidence = delivery ? [...new Set(deliveryEvidence(delivery).tasks.flatMap(task => task.result?.evidence ?? []))] : [];
  const activeJobs=view.value?.jobs.filter(job=>['waiting','failed','unknown','running','blocked'].includes(job.status))??[];
  const id=selected?.item?.id;
  const read=useQueueRead<CaseDetail>(id?'/api/cases/'+encodeURIComponent(id):undefined,revision);
  const detail=read.value;
  const referenceCount = detail ? runReferences(detail).length : evidence.length;
  const stateLabel=detail?.work_status==='awaiting_acceptance'?'本轮已完成 · 事项待验收'
    :selected?.state.label;
  const previous=useExecutionInputs(selected?.item?.signal_id);
  const related=selected?.task??previous.value?.find(t=>t.previousCaseId===id);
  const retries=new Map(signals.flatMap(signal=>signal.retry?[[signal.id,signal.retry] as const]:[]));
  const pending=signals.filter(s=>!archived && !s.case_id && s.retry && s.retry.state!=='recovered' && (filter==='all'||filter==='issue') && matches(signalTitle(s)));
  const tab=params.get('tab');
  function select(key:'case'|'input',value:string){
    setParams({[key]:value,...(archived?{view:'archive'}:{})});
    setBoard(false);showDetail();
  }
  useEffect(()=>{showDetail(!!(requested||input))},[requested,input]);
  function reset(){setParams(archived?{view:'archive'}:{},{replace:true});showDetail(false)}
  return <div className="goal-workspace queue" data-wide={wide||board}>
    <CompletionReceipts cases={cases}/>
    <aside className="goal-rail">
      <header><h1>{archived?'任务归档':'任务'} <small>{rows.length}</small></h1>
        <button className="ui-icon-action" title="刷新任务" aria-label="刷新任务" onClick={()=>{refresh();panoramas.refresh();previous.refresh();view.refresh()}}><Icon name="refresh"/></button>
      </header>
      <label data-goal-search><Icon name="search"/><input type="search" aria-label="搜索任务" placeholder="搜索任务、项目或工作流" value={query} onChange={e=>{setQuery(e.target.value);reset()}}/></label>
      <div className="queue-tools">
        {!archived&&<StatusMenu filter={filter} onChange={v=>{setFilter(v);reset()}}/>}
        {!archived&&<button aria-pressed={board} onClick={()=>{setBoard(!board);showDetail(!board)}}>{board?'列表':'看板'}</button>}
        <button onClick={()=>{setQuery('');setFilter('all');setBoard(false);setParams(archived?{}:{view:'archive'});showDetail(false)}}>{archived?'返回任务':'归档'}</button>
      </div>
      {loading&&<p role="status">正在读取任务…</p>}
      {(panoramas.error||previous.error)&&<p role="alert">全景任务暂时无法读取。<button onClick={()=>{panoramas.refresh();previous.refresh()}}>重试</button></p>}
      {pending.map(s=><Link className="queue-row" key={s.id} to={'/signals?signal='+s.id}><strong>{signalTitle(s)}</strong><small>总管路由</small><RetryStatus retry={s.retry!}/></Link>)}
      {rows.map(row=>{
        const retry=row.item&&executionRetry(row.item,retries.get(row.item.signal_id));
        return <div className="queue-entry" key={(row.task?'input':'case')+row.id}>
          <button className="queue-row" aria-pressed={selected===row} onClick={()=>select(row.task?'input':'case',row.id)}>
            <strong title={row.title}>{row.title}</strong>
            {row.item&&<small>{[row.item.project_name,row.item.workflow_name].filter(Boolean).join(' · ')}</small>}
            <small><span data-tone={row.state.filter}>{row.state.label}</span><time title={row.task?'创建时间':'更新时间'}>{displayTime(row.time)}</time></small>
            {retry&&<RetryStatus retry={retry}/>}
          </button>
          {row.item&&<DeleteQueueEntryButton kind="execution" id={row.id} blocker={row.item.delete_blocker} title={row.title} discarded={row.item.work_status==='cancelled'}/>}
        </div>
      })}
    </aside>
    {board?<article className="goal-center"><button className="queue-back" onClick={()=>{setBoard(false);showDetail(false)}}>‹ 返回任务列表</button>
      <ExecutionBoard items={visible} selectedId={selected?.id} retries={retries} onSelect={(_,value)=>select('case',value)} panoramaTasks={tasks} onSelectPanorama={(_,value)=>select('input',value)}/>
    </article>:<>
    <article className="goal-center" key={selected?.id}>
      <button className="queue-back" onClick={()=>showDetail(false)}>‹ 返回任务列表</button>
      {!loading&&!selected&&(requested||input&&panoramas.value)&&<p role="alert">原任务不在列表中，请重新选择。<button onClick={reset}>返回列表</button></p>}
      {selected&&<>
        <div className="queue-heading"><h2>{selected.title}</h2>
          {related&&<TaskPanoramaDialog inputId={related.id} title={selected.title}/>}
          <button className="ui-icon-action" title={wide?'展开执行资料':'收起执行资料'} aria-label={wide?'展开执行资料':'收起执行资料'} onClick={()=>setWide(!wide)}><Icon name="layers"/></button>
        </div>
        <p className="queue-meta">{stateLabel} · {displayTime(selected.time,true)}</p>
        {read.error&&<p role="alert">{read.error} <button onClick={refresh}>重试</button></p>}
        {detail?<Tabs.Root value={tab==='logs'?'logs':'flow'} onValueChange={value=>setParams({case:detail.id,tab:value,...(archived?{view:"archive"}:{})},{replace:true})}>
          <Tabs.List className="goal-tabs" aria-label="任务详情"><Tabs.Trigger value="flow">详情</Tabs.Trigger><Tabs.Trigger value="logs">执行记录</Tabs.Trigger></Tabs.List>
          <Tabs.Content value="flow"><ExecutionContent detail={detail} section={tab==='inputs'||tab==='evidence'?tab:'flow'} deliveryFirst={detail.work_status==='awaiting_acceptance'}/></Tabs.Content>
          <Tabs.Content className="task-records" value="logs"><RunActivity detail={detail}/></Tabs.Content>
        </Tabs.Root>:selected.task?<><Tabs.Root defaultValue="flow">
          <Tabs.List className="goal-tabs" aria-label="任务详情"><Tabs.Trigger value="flow">详情</Tabs.Trigger><Tabs.Trigger value="logs">执行记录</Tabs.Trigger></Tabs.List>
          {view.error&&<p role="alert">{view.error} <button onClick={view.refresh}>重试</button></p>}
          {!view.value&&!view.error&&<p role="status">正在读取全景任务…</p>}
          {view.value&&<>
            <Tabs.Content value="flow">
              {delivery&&<><h3>交付物 · 第 {delivery.version} 版</h3>
                <IssueDelivery view={view.value} heading={selected.title}>
                  {view.value.work?.status==='awaiting_acceptance'&&<ExecutionAction key={view.value.work.revision} work={view.value.work} refresh={()=>{view.refresh();panoramas.refresh()}}/>}
                </IssueDelivery></>}
              {activeJobs.map(job=>{
                const node=graph?.nodes.find(node=>node.id===job.id);
                return <section className="execution-progress-card" key={job.id}>
                  <h3>{node?.title??executionLabels[job.status]}</h3><p>{job.reason||node?.summary}</p>
                  {job.status!=='running'&&<ExecutionAction key={job.revision} job={job} refresh={()=>{view.refresh();panoramas.refresh()}}/>}
                </section>
              })}
              {!delivery&&!activeJobs.length&&<p>{graph?.nodes.find(n=>n.status==='queued')?.title??selected.state.label}</p>}
            </Tabs.Content>
            <Tabs.Content className="task-records" value="logs">
              {graph?.nodes.map(n=><section className="execution-progress-card" key={n.id}><h3>{n.title}</h3>
                <small>{n.statusLabel} · {n.owner}</small>{n.summary&&<p>{n.summary}</p>}</section>)}
              <RecoveryHistory events={view.value.events}/>
            </Tabs.Content>
          </>}
        </Tabs.Root></>:!read.error&&<p role="status">正在读取执行详情…</p>}
      </>}
    </article>
    <aside className="goal-journal task-sidebar" key={'info'+selected?.id}>
      {(detail || selected?.task) && <Tabs.Root defaultValue="info">
        <Tabs.List className="goal-tabs" aria-label="任务资料">
          <Tabs.Trigger value="info">运行信息</Tabs.Trigger>
          <Tabs.Trigger value="references">参考资料{referenceCount > 0 && <span className="ref-count">{referenceCount}</span>}</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="info">
          {detail ? <RunInputs detail={detail} inlineReferences={false}/> : selected?.task && <>
            <h3>来源信号</h3><Link to={'/signals?signal='+selected.task.signalId}>查看信号原文</Link>
            <p className="live-copy">{selected.task.text}</p>
          </>}
        </Tabs.Content>
        <Tabs.Content value="references" className="run-inputs">
          {detail ? <RunReferences detail={detail}/> : evidence.map(line => <p className="execution-progress-card live-copy" key={line}>{line}</p>)}
        </Tabs.Content>
      </Tabs.Root>}
    </aside>
    </>}
  </div>;
}
