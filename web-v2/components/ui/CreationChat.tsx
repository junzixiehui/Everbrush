import {OrcaComposer} from './OrcaComposer';
import {ChatModel,useChatModel} from './ChatModel';
import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import './creation-chat.css';

type Props<T> = {
  title:string; prompt:string; capability:string;
  reply:(messages:string[],signal:AbortSignal,model?:string)=>Promise<T & {modelUsed?:string}>;
  question:(reply:T)=>string;
  options:(reply:T)=>string[];
  preview:(reply:T)=>ReactNode;
  save:(reply:T,messages:string[],confirm:boolean,key:string)=>Promise<void>;
  close:()=>void;
  confirmOnly?:boolean;
  confirmLabel?:string;
  intro?:ReactNode;
};

export function CreationChat<T>(props:Props<T>) {
  const modal=useRef<HTMLDialogElement>(null);
  const input=useRef<HTMLTextAreaElement>(null);
  const end=useRef<HTMLDivElement>(null);
  const request=useRef<AbortController|null>(null);
  const [lines,setLines]=useState<string[]>([]);
  const [replyModels,setReplyModels]=useState<(string|undefined)[]>([]);
  const chatModel=useChatModel();
  const [draft,setDraft]=useState('');
  const [answer,setAnswer]=useState<T>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [saving,setSaving]=useState<{confirm:boolean;key:string}>();
  useLayoutEffect(()=>{
    const dialog=modal.current!;
    dialog.showModal();
    input.current?.focus();
    return ()=>{request.current?.abort();dialog.close()};
  },[]);
  useEffect(()=>{
    end.current?.scrollIntoView({block:'nearest'});
    if(!busy) input.current?.focus();
  },[busy,answer,error]);
  async function send(value:string) {
    if(!value.trim()||busy||saving||chatModel.unavailable)return;
    const controller=new AbortController();
    request.current=controller;
    setBusy(true);setError('');setDraft(value);
    const messages=[...lines,value.trim()];
    try {
      const next=await props.reply(messages,controller.signal,chatModel.selected);
      setLines([...messages,JSON.stringify(next)]);
      setReplyModels(models=>[...models,next.modelUsed]);
      setAnswer(next);setDraft('');
    } catch(e){setError((e as Error).message)}
    finally{setBusy(false)}
  }
  async function save(confirm:boolean) {
    if(!answer||busy||draft.trim())return;
    const attempt=saving??{confirm,key:crypto.randomUUID()};
    setSaving(attempt);setBusy(true);setError('');
    try{await props.save(answer,lines.filter((_,i)=>i%2===0),attempt.confirm,attempt.key)}
    catch(e){
      if(e instanceof Error && e.constructor===Error)setSaving(undefined);
      setError((e as Error).message)
    }
    finally{setBusy(false)}
  }
  return createPortal(<dialog className="creation-chat" ref={modal} aria-label={props.title}
    onCancel={e=>{e.preventDefault();if(!saving||!busy)props.close()}}>
    <header><strong>{props.title}</strong><button aria-label="关闭" title="关闭" disabled={!!saving&&busy} onClick={props.close}>×</button></header>
    <section aria-live="polite">
      {!lines.length&&!busy&&<><h2>{props.prompt}</h2>{props.intro}</>}
      {(lines.length>0||busy)&&<small>小刷子 · {props.capability}</small>}
      {lines.map((line,i)=>i%2===0?<p className="mine" key={i}>{line}</p>:
        <div key={i}>{replyModels[(i-1)/2] && <small>{replyModels[(i-1)/2]}</small>}
          {props.question(JSON.parse(line))||(i<lines.length-1?'已整理预览':'')}</div>)}
      {busy&&!saving&&<><p className="mine">{draft}</p>正在理解你的描述…</>}
      {answer&&<div hidden={busy}>{props.question(answer)?props.options(answer).map(option=>
        <button key={option} onClick={()=>send(option)}>{option}</button>):props.preview(answer)}</div>}
      <div ref={end}/>
    </section>
    {error&&<div role="alert">{error}</div>}
    {answer&&!props.question(answer)&&!draft.trim()&&<footer>
      {saving?<button disabled={busy} onClick={()=>save(saving.confirm)}>{busy?'正在保存…':'核对并重试'}</button>:<>
        {!props.confirmOnly&&<button onClick={()=>save(false)}>保存草稿</button>}
        <button className="primary" disabled={busy} onClick={()=>save(true)}>{props.confirmLabel||'确认创建'}</button></>}
    </footer>}
    {!saving&&<OrcaComposer input={input} label={props.prompt} action="发送"
      blocked={chatModel.unavailable} context={<ChatModel model={chatModel} disabled={busy}/>}
      placeholder={answer?'继续补充或修改…':'输入你的想法，或粘贴相关资料…'} disabled={busy} value={draft} max={48000} change={setDraft} send={()=>void send(draft)}
      controls={<label title="附加文本资料">＋<input type="file" aria-label="附加文本资料" accept=".txt,.md,.csv" disabled={busy}
        onChange={async e=>{
          const file=e.target.files?.[0];e.target.value='';
          if(!file)return;
          if(file.size>24000||!/[.](md|txt|csv)$/i.test(file.name))return setError('请选用 24 KB 以内的文本、Markdown 或 CSV 文件。');
          try{const content=await file.text();setDraft(old=>old+'\n附件 '+file.name+'\n'+content);setError('')}
          catch{setError('资料读取失败，请重新选择。')}
        }}/></label>}/>} 
  </dialog>,document.body);
}
