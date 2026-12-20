import { useEffect, useState } from 'react';
import { api, postJson } from '../../infrastructure/http';
import { MarkdownDocument } from '../../components/markdown/MarkdownDocument';
import { Icon } from '../../components/icons/Icon';

const endpoint = (id:string) => '/api/studio/employees/'+encodeURIComponent(id);
const command = (id:string) => '/api/commands/employees/'+encodeURIComponent(id)+'/documents';
type DocumentData = {content:string;version?:string};
const drafts = new Map<string,DocumentData>();
type Attachment = {id:string;name:string;kind:string};
const folders = {knowledge:'知识库',memory:'记忆',skills:'技能'};

export function EmployeeFiles({employeeId,selected,onOpen,skills=false}:{
  employeeId:string;selected:string|null;onOpen:(id:string)=>void;skills?:boolean;
}) {
  const [files,setFiles]=useState<string[]>([]);
  const [attachments,setAttachments]=useState<Attachment[]>([]);
  const [query,setQuery]=useState('');
  const [creating,setCreating]=useState('');
  const [name,setName]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [expanded,setExpanded]=useState<string[]>(selected?.includes('/')?[selected.split('/')[0]]:[]);
  useEffect(()=>{
    const controller=new AbortController();
    const options={signal:controller.signal};
    Promise.all([api<string[]>(endpoint(employeeId)+'/documents',options),api<Attachment[]>(endpoint(employeeId)+'/files',options)])
      .then(([entries,legacy])=>{if(!controller.signal.aborted){setFiles(entries);setAttachments(legacy);}})
      .catch(failure=>{if(!controller.signal.aborted)setError(failure.message);});
    return ()=>controller.abort();
  },[employeeId]);
  async function create() {
    const filename=name.trim();
    if (!filename || busy) return;
    const file=creating+'/'+filename+(/\.(md|markdown|txt)$/i.test(filename)?'':'.md');
    setBusy(true);
    setError('');
    try {
      await postJson(command(employeeId),{file,content:''});
      setFiles(current=>[...current,file]);
      setCreating('');
      setQuery('');
      onOpen(file);
    } catch(failure){setError((failure as Error).message);}
    finally {setBusy(false);}
  }
  const matches=(value:string)=>value.toLowerCase().includes(query.trim().toLowerCase());
  function entry(id:string,label:string) {
    return <button type="button" key={id} className="employee-leaf" aria-pressed={selected===id} onClick={()=>onOpen(id)}>
      <Icon name="document"/>{label}</button>;
  }
  return <section className="employee-tree" aria-label={skills?'员工技能文件':'员工知识库与记忆文件'}>
    <input type="search" placeholder="搜索文件" aria-label="搜索员工文件" value={query} onChange={e=>setQuery(e.target.value)}/>
    {error && <p role="alert">{error}</p>}
    {(skills?['skills']:['knowledge','memory']).map(folder=>{
      const children=files.filter(file=>file.startsWith(folder+'/') && matches(file));
      const legacy=attachments.filter(file=>file.kind===folder && matches(file.name));
      const label=folders[folder as keyof typeof folders];
      if (query && !matches(folder+label) && !children.length && !legacy.length && creating!==folder) return null;
      const open=expanded.includes(folder)||!!query;
      return <div key={folder}>
        <div className="employee-folder">
          <button type="button" aria-expanded={open} onClick={()=>setExpanded(open?expanded.filter(f=>f!==folder):[...expanded,folder])}>
            <Icon name="chevron"/><Icon name="folder"/>{folder}<small>{label}</small>
          </button>
          <button className="ui-icon-action" type="button" title={'新建'+label+'文件'} aria-label={'新建'+label+'文件'}
            disabled={busy} onClick={()=>{setExpanded([...new Set([...expanded,folder])]);setCreating(folder);setName('');setError('');}}>
            <Icon name="plus"/></button>
        </div>
        {open && <div className="employee-children">
          {creating===folder && <form onSubmit={e=>{e.preventDefault();void create();}}>
            <input autoFocus required aria-label="文件名" placeholder="文件名.md" value={name} onChange={e=>setName(e.target.value)}
              onKeyDown={e=>{if(e.key==='Escape')setCreating('');}}/>
            <button className="ui-icon-action" title="创建文件" aria-label="创建文件" disabled={busy || !name.trim()}><Icon name="plus"/></button>
            <button className="ui-icon-action" type="button" title="取消" aria-label="取消" onClick={()=>setCreating('')}><Icon name="close"/></button>
          </form>}
          {children.map(file=>entry(file,file.slice(folder.length+1)))}
          {legacy.map(file=>entry(file.id,file.name))}
        </div>}
      </div>;
    })}
    {files.filter(file=>!file.includes('/') && (file==='SKILL.md')===skills && matches(file)).map(file=>entry(file,file))}
  </section>;
}

export function EmployeeFilePreview({employeeId,fileId}:{employeeId:string;fileId:string}) {
  const draftKey=employeeId+'/'+fileId;
  const legacy=/^[a-f0-9]{64}$/.test(fileId);
  const [file,setFile]=useState<DocumentData & {name?:string}>();
  const [text,setText]=useState('');
  const [editing,setEditing]=useState(false);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    const path=legacy?'/files/'+fileId:'/documents?'+new URLSearchParams({file:fileId});
    api<DocumentData>(endpoint(employeeId)+path,{signal:controller.signal}).then(result=>{
      if(controller.signal.aborted)return;
      const draft=drafts.get(draftKey);
      setFile(result);setText(draft?.content ?? result.content);setEditing(!legacy && (!!draft || !result.content));
      if (draft && draft.version!==result.version) setError('文件已更新，请先复制草稿再重新加载。');
    }).catch(failure=>{if(!controller.signal.aborted)setError(failure.message);});
    return ()=>controller.abort();
  },[employeeId,fileId,legacy,draftKey]);
  useEffect(()=>{
    if (!file || text===file.content) return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true;};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[file,text]);
  async function save() {
    setBusy(true);setError('');
    try {
      const updated=await postJson<DocumentData>(command(employeeId),{file:fileId,version:drafts.get(draftKey)?.version ?? file?.version,content:text});
      drafts.delete(draftKey);
      setFile(updated);setEditing(!updated.content);
    } catch(failure){setError((failure as Error).message);}
    finally {setBusy(false);}
  }
  if (!file) return error?<p role="alert">{error}</p>:<p role="status">正在读取文件…</p>;
  const title=file.name || fileId;
  return <section className="employee-editor" aria-label="员工文件">
    <header><h2>{title}</h2>
      {!legacy && <div className="actions">
        {text!==file.content && <small>未保存</small>}
        <button className="ui-icon-action" title="保存文件" aria-label="保存文件" disabled={busy||text===file.content} onClick={()=>void save()}><Icon name="save"/></button>
        <button className="quiet" disabled={busy} onClick={()=>setEditing(!editing)}>{editing?'预览':'编辑'}</button>
      </div>}
    </header>
    {error && <p role="alert">{error}</p>}
    {editing?<textarea aria-label="文件正文" value={text} disabled={busy} onChange={e=>{
      const content=e.target.value;
      if (content===file.content) drafts.delete(draftKey);
      else drafts.set(draftKey,{content,version:drafts.get(draftKey)?.version ?? file.version});
      setText(content);
    }}
      onKeyDown={e=>{if((e.metaKey||e.ctrlKey)&&e.key==='s'){e.preventDefault();void save();}}}/>
      : text && (title.endsWith('.txt')?<pre>{text}</pre>:<MarkdownDocument name={title}>{text}</MarkdownDocument>)}
  </section>;
}
