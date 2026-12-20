import {useEffect,useState} from 'react';
import {api} from '../../infrastructure/http';
export function useQueueRead<T>(url:string|undefined,revision:number){
  const [state,set]=useState<{url:string;value?:T;error?:string}>();
  useEffect(()=>{
    if(!url)return;
    const controller=new AbortController();
    const {signal}=controller;
    let timer:ReturnType<typeof setTimeout>;
    async function load(path:string){
      try{
        const value=await api<T>(path,{signal,cache:'no-store'});
        if(!signal.aborted)set({url:path,value});
      }catch(error){
        if(!signal.aborted)set(old=>({url:path,value:old?.url===path?old.value:undefined,error:(error as Error).message}));
      }finally{
        if(!signal.aborted)timer=setTimeout(()=>load(path),5000);
      }
    }
    void load(url);
    return ()=>{controller.abort();clearTimeout(timer)};
  },[url,revision]);
  return state && state.url===url?state:{value:undefined,error:undefined};
}
export function showDetail(open=true){
  document.body.classList.toggle('mobile-goal',open);
}
