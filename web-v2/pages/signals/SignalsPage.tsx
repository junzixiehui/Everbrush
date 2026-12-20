import {useEffect,useState} from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import {DeleteQueueEntryButton} from '../../modules/work-item/Commands';
import {SignalDetails} from '../../modules/signal/components/LegacySignalDetails';
import {ModuleSignalDetails} from '../../modules/signal/components/SignalDetails';
import {CreateSignalAction} from '../../modules/signal/components/CreateSignalAction';
import {useSignalFeed} from '../../modules/signal/hooks/useSignalFeed';
import {inboxEntries,type InboxEntry} from '../../modules/signal/model/inbox';
import {TaskPanoramaDialog} from '../execution/TaskPanoramaDialog';
import {showDetail} from '../execution/queue-read';
import { useSearchParams } from 'react-router';
import type { CaseSummary } from '../../../shared/contracts';
import type { WorkspaceOverview } from '../../../shared/overview';
import { calendarDay, calendarDayBefore, displayTime } from '../../shared/utils/displayTime';
import { Icon } from '../../components/icons/Icon';
import { useExecutionInputs } from '../execution/useExecutionPanorama';

export function SignalsPage({ data, cases, refresh, revision }: { data?: WorkspaceOverview; cases: CaseSummary[]; refresh: () => void; revision:number }) {
  const [params, setParams] = useSearchParams();
  const feed = useSignalFeed(params.get('signal'),revision);
  const query = params.get('q') || '';
  const visible = inboxEntries(data, cases, feed.signals, feed.sources).filter(entry => entry.search.includes(query.trim().toLowerCase()));
  const selected = params.has('signal') ? visible.find(entry => entry.id === params.get('signal')) : visible[0];
  const panoramas = useExecutionInputs(selected?.id);
  const linkedInputs = panoramas.value?.filter(input => input.signalId === selected?.id);
  const inputId = (linkedInputs?.find(input => input.origin === selected?.kind) ?? linkedInputs?.[0])?.id;
  const [wide,setWide]=useState(false);
  const requested=params.get('signal');
  useEffect(()=>showDetail(!!requested),[requested]);
  const now = Date.now(), today = calendarDay(now), yesterday = calendarDayBefore(now);
  const buckets = ['今天', '昨天', '更早'].map(label => ({ label, entries: visible.filter(entry => {
    const day = calendarDay(entry.receivedAt);
    return label === (day === today ? '今天' : day === yesterday ? '昨天' : '更早');
  }) }));
  function select(entry: InboxEntry) { setParams(previous => { const next = new URLSearchParams(previous); next.set('signal', entry.id); next.set('origin', entry.kind); return next; }, { replace: true }); }
  function reload() { refresh(); panoramas.refresh(); }

  return <div className="goal-workspace queue" data-wide={wide}>
    <aside className="goal-rail" aria-label="信号列表">
      <header><h1>信号 <small>{visible.length}</small></h1>
        <button className="ui-icon-action" title="刷新信号" aria-label="刷新信号" onClick={reload}><Icon name="refresh"/></button>
        <CreateSignalAction sources={feed.sources} onCreated={id=>{setParams({signal:id,origin:'module'});reload();showDetail()}}/>
      </header>
      <label data-goal-search><Icon name="search"/><input type="search" aria-label="搜索信号" placeholder="搜索信号、来源或项目" value={query}
        onChange={e=>setParams({q:e.target.value},{replace:true})}/></label>
      {(feed.error||feed.sourceError)&&<p role="alert">{feed.error||feed.sourceError}<button onClick={reload}>重试</button></p>}
      {buckets.filter(b=>b.entries.length).map(b=><section key={b.label}><h3>{b.label} <small>{b.entries.length}</small></h3>
        {b.entries.map(entry=><div className="queue-entry" key={entry.key}>
          <button className="queue-row" aria-pressed={selected?.key===entry.key} onClick={()=>{select(entry);showDetail()}}>
            <strong title={entry.body}>{entry.title}</strong>
            <small>{entry.source}</small>
            <small><span>{entry.status}</span><time>{displayTime(entry.receivedAt)}</time></small>
          </button>
          {entry.kind==='connected'&&<DeleteQueueEntryButton kind="signal" id={entry.id} blocker={entry.value.delete_blocker} title={entry.title}/>}
        </div>)}
      </section>)}
      {!visible.length&&feed.busy&&<p role="status">正在读取信号…</p>}
      {feed.cursor!==null&&<button className="queue-more" disabled={feed.busy} onClick={feed.more}>读取更早的信号</button>}
    </aside>
    {selected?<Tabs.Root key={selected.key} className="signal-view" defaultValue="original">
      <header className="signal-top">
        <button className="queue-back" onClick={()=>showDetail(false)}>‹ 返回信号列表</button>
        <div className="queue-heading"><h2>{selected.kind==='connected'&&selected.value.title||selected.title}</h2>
          {inputId&&<TaskPanoramaDialog key={inputId} inputId={inputId} title={selected.title}/>}
          <button className="ui-icon-action" aria-label={wide?'展开信号资料':'收起信号资料'} title={wide?'展开信号资料':'收起信号资料'} onClick={()=>setWide(!wide)}><Icon name="layers"/></button>
        </div>
        <p className="queue-meta">{selected.status}{selected.kind==="module" && " · "+selected.source}</p>
        {panoramas.error&&<p role="alert">全景暂时不可用。<button onClick={panoramas.refresh}>重试</button></p>}
        <Tabs.List className="goal-tabs" aria-label="信号详情"><Tabs.Trigger value="original">原文</Tabs.Trigger><Tabs.Trigger value="events">处理记录</Tabs.Trigger></Tabs.List>
      </header>
      {selected.kind==='module'?<ModuleSignalDetails id={selected.id} revision={revision} displayedInputId={inputId}/>:
        <SignalDetails revision={revision} signal={selected.value} statusLabel={selected.status}
          work={cases.find(item=>item.id===selected.value.case_id)} project={data?.projects.find(p=>p.id===selected.value.project_id)?.name}/>}
    </Tabs.Root>:requested&&!feed.busy&&<article className="goal-center"><button className="queue-back" onClick={()=>showDetail(false)}>‹ 返回信号列表</button><p role="alert">没有找到指定信号，请刷新或重新选择。</p></article>}
  </div>;
}
