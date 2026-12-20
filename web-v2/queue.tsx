import '@xyflow/react/dist/style.css';
import './components/ui/field-select.css';
import './components/markdown/markdown-content.css';
import './pages/goals/desktop.css';
import './modules/execution/detail/execution-detail.css';
import './modules/signal/components/create-signal.css';
import './pages/execution/queue.css';
import {createRoot} from 'react-dom/client';
import {HashRouter,useLocation} from 'react-router';
import {useEffect,useState} from 'react';
import type {CaseSummary} from '../shared/contracts';
import type {WorkspaceOverview} from '../shared/overview';
import {RefreshWorkspace} from './modules/work-item/Commands';
import {SignalsPage} from './pages/signals/SignalsPage';
import {ExecutionCenter} from './pages/execution/ExecutionCenter';
import {useQueueRead} from './pages/execution/queue-read';

function Router(){
  const {pathname,search}=useLocation();
  const route=pathname==='/'?location.pathname:pathname;
  const [revision,bump]=useState(0);
  const refresh=()=>bump(n=>n+1);
  const cases=useQueueRead<CaseSummary[]>('/api/cases',revision);
  const overview=useQueueRead<WorkspaceOverview>('/api/overview',revision);
  useEffect(()=>{
    if(route===location.pathname)return;
    const target=route==='/now'?'/':route==='/panorama'?'/issues':route==='/goals'&&new URLSearchParams(search).get('tab')==='requirements'?'/requirements':route;
    const migrated=['/','/runs','/signals','/issues','/goals','/requirements','/spaces','/automation','/memory','/people','/skills','/knowledge'];
    if(route.startsWith('/settings/'))return location.replace(route+search);
    location.replace(migrated.includes(target)?target+'#'+route+search:'/runs#'+route+search);
  },[route,search]);
  if(route!==location.pathname)return null;
  const error=cases.error || overview.error;
  return <RefreshWorkspace.Provider value={refresh}>
    {error && <p className="queue-error" role="alert">部分数据读取失败，{error} <button onClick={refresh}>重试</button></p>}
    {route==='/signals'?<SignalsPage data={overview.value} cases={cases.value??[]} refresh={refresh} revision={revision}/>:
      <ExecutionCenter cases={cases.value??[]} signals={overview.value?.signals??[]} revision={revision} refresh={refresh} loading={!cases.value&&!cases.error}/>}
  </RefreshWorkspace.Provider>
}
document.querySelector('.date time')!.textContent=new Date().toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'short'});
function focusSearch(){
  document.body.classList.remove('mobile-goal');
  if(innerWidth<=800)document.body.classList.remove('fold');
  document.querySelector<HTMLInputElement>('[data-goal-search] input')?.focus();
}
document.querySelectorAll('#find,#search').forEach(button=>button.addEventListener('click',focusSearch));
document.addEventListener('keydown',e=>{
  if(document.querySelector('[role=dialog]'))return;
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();focusSearch()}
  if(e.key==='Escape'&&innerWidth<=800)document.body.classList.remove('fold');
});
createRoot(document.getElementById('goal-root')!).render(<HashRouter><Router/></HashRouter>);
