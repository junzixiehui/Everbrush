import '@xyflow/react/dist/style.css';
import './components/ui/field-select.css';
import './components/markdown/markdown-content.css';
import './pages/goals/goals.css';
import './pages/goals/goals-live.css';
import {createRoot} from 'react-dom/client';
import {HashRouter,useLocation} from 'react-router';
import {useEffect} from 'react';
import {GoalsPage} from './pages/goals/GoalsPage';
import './pages/goals/desktop.css';

function Router(){
  const {pathname,search}=useLocation();
  const internal=(pathname==='/'||pathname==='/goals')&&new URLSearchParams(search).get('tab')!=='requirements';
  useEffect(()=>{
    if(internal)return;
    if(pathname==='/goals'&&new URLSearchParams(search).get('tab')==='requirements')return location.replace('/requirements#/'+search);
    if(pathname==='/now')location.replace('/');
    else location.replace((['/runs','/signals'].includes(pathname)?pathname+'#':'/runs#')+pathname+search);
  },[pathname,search,internal]);
  return internal?<GoalsPage/>:null;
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
