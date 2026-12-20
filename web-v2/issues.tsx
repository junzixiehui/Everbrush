import '@xyflow/react/dist/style.css';
import './components/ui/field-select.css';
import './pages/goals/desktop.css';
import {createRoot} from 'react-dom/client';
import {HashRouter,useLocation} from 'react-router';
import {useEffect} from 'react';
import {IssuesPage} from './pages/issues/IssuesPage';
import './pages/issues/issues.css';

function Router(){
  const {pathname,search}=useLocation();
  const internal=['/','/issues','/panorama'].includes(pathname);
  useEffect(()=>{
    if(internal)return;
    if(pathname==='/now')location.replace('/');
    else if(pathname==='/goals')location.replace((new URLSearchParams(search).get('tab')==='requirements'?'/requirements':'/goals')+'#/'+search);
    else location.replace((['/runs','/signals'].includes(pathname)?pathname+'#':'/runs#')+pathname+search);
  },[pathname,search,internal]);
  return internal?<IssuesPage standalone={pathname==='/panorama'}/>:null;
}
document.querySelector('.date time')!.textContent=new Date().toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'short'});
createRoot(document.getElementById('goal-root')!).render(<HashRouter><Router/></HashRouter>);
