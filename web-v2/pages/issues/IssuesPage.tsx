import {useEffect,useState} from 'react';
import {Link,useNavigate,useSearchParams} from 'react-router';
import type {ExecutionInput,ExecutionView} from '../../../shared/execution';
import {Icon} from '../../components/icons/Icon';
import {executionLabels,readExecutionInputs} from '../../modules/execution';
import {useExecutionView} from '../execution/useExecutionPanorama';
import {ExecutionPanoramaContent} from '../execution/ExecutionPanoramaContent';

const assessment:Record<string,string>={queued:'待研判',running:'研判中',succeeded:'研判完成',waiting:'等待补充',failed:'研判失败',unknown:'结果待核对',blocked:'等待必要条件'};
function status(item:ExecutionInput){
  return item.workStatus?executionLabels[item.workStatus]??item.workStatus:assessment[item.assessmentStatus??'']??'待研判';
}
function title(item:ExecutionInput){
  return item.title||item.text?.trim().split('\n')[0]||'问题';
}

function Signals({view,group}:{view:ExecutionView;group?:ExecutionInput}){
  const related=group?.signals?.filter(s=>s.id!==view.input.id)??[];
  const snapshot=view.input.snapshot;
  return <section className="issue-source" role="tabpanel" aria-label="原始信号">
    <article><h3>信号原文</h3>
      <p>{snapshot.text||JSON.stringify(snapshot.data,null,2)||'此信号未附文字。'}</p>
      {snapshot.previousWork?.caseId&&<Link to={'/runs?case='+encodeURIComponent(snapshot.previousWork.caseId)}>查看原任务记录</Link>}
    </article>
    <aside><h3>信号来源</h3>
      <p>{view.input.origin==='module'?'信号接入':'已有消息'}</p>
      {group&&<time>{new Date(group.createdAt).toLocaleString('zh-CN')}</time>}
      {related.length>0&&<h3>关联信号</h3>}
      {related.map((signal,index)=><div className="related-signal" key={signal.id}>
        <details>
          <summary>{signal.text?.trim().split('\n')[0].slice(0,36)||'关联信号 '+(index+1)}{(signal.text?.trim().length??0)>36?'…':''}</summary>
          <p>{signal.text}</p>
        </details>
        <Link to={'/panorama?'+new URLSearchParams({input:signal.id,parent:view.input.id,step:'assessment'})}>查看该信号的研判</Link>
      </div>)}
    </aside>
  </section>;
}

function Detail({view,group,refresh,step,standalone,back}:{view:ExecutionView;group?:ExecutionInput;refresh:()=>void;step:string|null;standalone:boolean;back:string}){
  const [source,setSource]=useState(false);
  const [expanded,setExpanded]=useState(false);
  useEffect(()=>{
    const collapse=()=>setExpanded(false);
    document.addEventListener('issue-search',collapse);
    return ()=>document.removeEventListener('issue-search',collapse);
  },[]);
  const history=view.handover;
  const assessed=view.jobs.find(job=>job.kind==='assessment'&&job.status==='succeeded');
  const decision=assessed?.result_json?JSON.parse(assessed.result_json):null;
  const original=view.input.snapshot.previousWork?.caseId;
  useEffect(()=>{
    function escape(event:KeyboardEvent){
      if(event.key!=='Escape'||document.querySelector('[role=dialog],[role=listbox]'))return;
      setExpanded(false);
      if(innerWidth<=800)document.body.classList.remove('fold');
    }
    document.addEventListener('keydown',escape);
    return ()=>document.removeEventListener('keydown',escape);
  },[]);
  return <div className="issue-detail" data-expanded={expanded}>
    <header className="issue-heading">
      {standalone&&<Link to={back}>‹ 返回问题</Link>}
      <h2>{view.work?.title||(group?title(group):view.input.snapshot.text?.trim().split('\n')[0])||'正在研判收到的消息'}</h2>
      {history&&<p>需求管理平台接管 · {new Date(history.capturedAt).toLocaleDateString('zh-CN')} · {view.sourceObservation?'最近同步 '+view.sourceObservation.state+' · '+new Date(view.sourceObservation.lastReadAt).toLocaleString('zh-CN'):'当前来源不可用'}</p>}
      {decision?.outcome==='ignore'&&<section><h3>研判结束，未新建任务</h3><p>{decision.reason}</p>
        {original&&<Link to={'/runs?case='+encodeURIComponent(original)}>查看原执行</Link>}</section>}
      <div className="issue-tabs">
        <div className="goal-tabs" role="tablist" aria-label="问题详情">
          {['执行全景','原始信号'].map((label,i)=><button key={label} role="tab" aria-selected={source===!!i}
            onClick={()=>setSource(!!i)} onKeyDown={event=>{
              if(['ArrowLeft','ArrowRight'].includes(event.key)){
                event.preventDefault();setSource(!source);
                event.currentTarget.parentElement?.querySelectorAll('button')[1-i].focus();
              }
            }}>{label}</button>)}
        </div>
        {(!source||expanded)&&<button className="ui-icon-action" aria-label={expanded?'还原布局':'展开画布'} title={expanded?'还原布局':'展开画布'} onClick={()=>setExpanded(!expanded)}>
          <Icon name={expanded?'close':'fullscreen'}/></button>}
      </div>
    </header>
    {source&&<Signals view={view} group={group}/>}
    <div className="issue-map" hidden={source} role="tabpanel" aria-label="执行全景">
      <ExecutionPanoramaContent view={view} refresh={refresh} step={step}
        signalDetails={<button className="issue-open-source" onClick={()=>setSource(true)}>查看原始信号{(group?.signals?.length??0)>1?'（'+group?.signals?.length+'）':''}</button>}/>
    </div>
  </div>;
}

export function IssuesPage({standalone}:{standalone:boolean}){
  const [params]=useSearchParams();
  const [query,setQuery]=useState('');
  const navigate=useNavigate();
  const keyword=query.trim().toLowerCase();
  const [inputs,setInputs]=useState<ExecutionInput[]>([]);
  const [loaded,setLoaded]=useState(false);
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const requested=params.get('input'),signal=params.get('signal');
  const [mobile,setMobile]=useState(!!(requested||signal));
  useEffect(()=>{
    function focusSearch(){
      document.dispatchEvent(new Event('issue-search'));
      document.body.classList.remove('fold');
      setMobile(false);
      if(standalone)navigate('/');
      requestAnimationFrame(()=>document.querySelector<HTMLInputElement>('[data-goal-search] input')?.focus());
    }
    function shortcut(event:KeyboardEvent){
      if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'&&!document.querySelector('[role=dialog]')){
        event.preventDefault();focusSearch();
      }
    }
    const buttons=document.querySelectorAll('#find,#search');
    buttons.forEach(button=>button.addEventListener('click',focusSearch));
    document.addEventListener('keydown',shortcut);
    return ()=>{
      buttons.forEach(button=>button.removeEventListener('click',focusSearch));
      document.removeEventListener('keydown',shortcut);
    };
  },[navigate,standalone]);
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function load(){
      try{
        const data=await readExecutionInputs(controller.signal,true);
        if(!controller.signal.aborted){setInputs(data.inputs);setLoaded(true);setError('')}
      }catch(e){if(!controller.signal.aborted)setError((e as Error).message)}
      finally{if(!controller.signal.aborted)timer=setTimeout(load,2000)}
    }
    void load();
    return ()=>{controller.abort();clearTimeout(timer)};
  },[revision]);
  const matches=(item:{id:string;signalId:string})=>requested?item.id===requested:item.signalId===signal;
  const visible=inputs.filter(item=>!keyword||[title(item),item.text,item.owner||'未分配',item.issueKind,status(item),
    ...(item.signals??[]).map(entry=>entry.text)].some(value=>value?.toLowerCase().includes(keyword)));
  const group=(requested||signal?visible.find(item=>matches(item)||item.signals?.some(matches)):visible[0])??(keyword?visible[0]:undefined);
  const id=standalone?requested??undefined:group?.id;
  const {value:view,error:readError,refresh}=useExecutionView(id);
  const back=params.get('parent');
  return <section className="issues-layout" data-mobile={mobile||standalone}>
    <nav className="goal-rail" aria-label="问题列表">
      <header><h1>问题</h1><button className="ui-icon-action" title="刷新问题列表" aria-label="刷新问题列表" onClick={()=>setRevision(n=>n+1)}><Icon name="refresh"/></button></header>
      {error&&<p role="alert">刷新问题列表失败，正在重试。{error}</p>}
      {!loaded&&!error&&<p role="status">正在读取问题…</p>}
      <label data-goal-search><Icon name="search"/><input type="search" aria-label="搜索问题" placeholder="搜索问题、信号或负责人"
        value={query} onChange={event=>{setQuery(event.target.value);if(standalone)navigate('/')}}/></label>
      {visible.map(item=><Link key={item.id} className="goal-list-item" aria-current={item.id===(back||group?.id)?true:undefined}
        to={'/?input='+encodeURIComponent(item.id)} onClick={()=>setMobile(true)}>
        <strong>{title(item)}</strong>
        <small><i data-state={status(item)}/>{status(item)}{item.issueKind&&' · '+item.issueKind}{!!item.evidenceBlocked&&' · 取证受阻'}</small>
        <small>{item.owner||'未分配'}</small>
      </Link>)}
    </nav>
    <div className="issue-body" key={id} data-detail-scroll>
      {!standalone&&<button className="goal-mobile-back" onClick={()=>setMobile(false)}>‹ 问题列表</button>}
      {readError&&<p role="alert">全景读取失败，{view?'当前显示上次读取的记录。':''}{readError} <button onClick={refresh}>重新读取</button></p>}
      {!id&&loaded&&!keyword&&(requested||signal)&&<p role="alert">没有找到这条问题，请从列表选择其他问题。</p>}
      {id&&!view&&!readError&&<p role="status">正在读取执行记录…</p>}
      {view&&<Detail view={view} group={standalone?undefined:group} refresh={refresh} step={params.get('step')} standalone={standalone} back={back?'/?input='+encodeURIComponent(back):'/'}/>}
    </div>
  </section>;
}
