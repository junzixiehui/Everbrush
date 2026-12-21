import '@xyflow/react/dist/style.css';
import {createRoot} from 'react-dom/client';
import {useEffect,useState,useMemo} from 'react';
import {Panorama} from './components/data-display/panorama/Panorama';
import {panoramaGraph} from './modules/execution/panorama/panorama-graph';
import type {ExecutionView} from '../shared/execution';

const id=new URLSearchParams(location.search).get('input')||'';
function Graph(){
  const [view,setView]=useState<ExecutionView>();
  const [error,setError]=useState(false);
  const [revision,setRevision]=useState(0);
  const refresh=()=>setRevision(n=>n+1);
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function load(){
      try{
        const r=await fetch('/api/v2/panorama/'+encodeURIComponent(id),{signal:controller.signal});
        if(!r.ok)throw Error();
        const data=await r.json();
        if(!controller.signal.aborted){setView(data);setError(false)}
      }catch{if(!controller.signal.aborted)setError(true)}
      finally{if(!controller.signal.aborted)timer=setTimeout(load,5000)}
    }
    load();
    return ()=>{controller.abort();clearTimeout(timer)}
  },[revision]);
  const graph=useMemo(()=>view&&panoramaGraph(view),[view]);
  if(error)return <p role="alert">全景读取失败。<button onClick={refresh}>重新读取</button></p>;
  if(!view||!graph)return <p>正在读取全景…</p>;
  const current=view.handover?.steps.find(s=>s.status==='checking')?.key??
    view.jobs.find(j=>['running','unknown','failed','waiting','blocked'].includes(j.status))?.id??
    (view.work&&['awaiting_acceptance','completed'].includes(view.work.status)?'review':view.jobs.find(j=>j.status==='queued')?.id??'signal');
  return <Panorama locateInCanvas graph={graph} currentIds={[current]} onRefresh={refresh} canvasLabel="执行全景画布"
    renderDetails={node=>{
      const job=view.jobs.find(j=>j.id===node.id);
      const result=JSON.parse(job?.result_json||'null');
      const delivery=view.work?.delivery;
      return <>
        {node.id==='signal'&&<p>{view.input.snapshot.text}</p>}
        {node.id==='work'&&<ul>{JSON.parse(view.work?.criteria_json||'[]').map((s:string,i:number)=><li key={i}>{s}</li>)}</ul>}
        {node.id==='review'&&delivery&&<>{JSON.parse(delivery.evidence_json).tasks.map((t:any)=><details key={t.id}><summary>{t.title}</summary><p>{t.result?.summary}</p><p>{t.result?.evidence?.join('\n')}</p><p>{t.result?.limitations?.join('\n')}</p></details>)}</>}
        {result&&<details><summary>查看节点记录</summary><pre>{JSON.stringify(result,null,2)}</pre></details>}
        <a target="_blank" rel="noreferrer" href={'/runs#/runs?input='+encodeURIComponent(id)}>打开完整执行记录 ↗</a>
      </>
    }}/>;
}
createRoot(document.getElementById('graph')!).render(<Graph/>);
