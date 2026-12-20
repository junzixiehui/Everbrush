import {useEffect,useState} from 'react';
import {api} from '../../infrastructure/http';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import {Icon} from '../../components/icons/Icon';
import { FieldSelect } from '../../components/ui/FieldSelect';

type Skill={id:string;name:string;description:string;path:string;version:string;scope:string;enabled:number;status?:string};
type Catalog={skills:Skill[];bindings:{employee_id:string;skill_id:string}[];dependencies:{skill_id:string;dependency_id:string}[];employees?:{id:string;name:string}[];workflowSkills?:{workflow_id:string;workflow_name:string;skill_ref:string}[]};
function skillUsers(catalog:Catalog,id:string) {
  const references=new Set([id]);let changed=true;
  while(changed) {changed=false;for(const edge of catalog.dependencies) if(references.has(edge.dependency_id) && !references.has(edge.skill_id)) {references.add(edge.skill_id);changed=true;}}
  const employees=new Set(catalog.bindings.filter(row=>references.has(row.skill_id)).map(row=>catalog.employees?.find(employee=>employee.id===row.employee_id)?.name ?? row.employee_id));
  return [...employees].join('、');
}
export function RegisteredSkills({employeeId,skillId,onChange}:{employeeId?:string;skillId?:string;onChange?:()=>void}) {
  const [catalog,setCatalog]=useState<Catalog>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [selection,setSelection]=useState('');
  const [document,setDocument]=useState<{id:string;content:string}>();
  async function refresh() {try {setCatalog(await api<Catalog>('/api/v2/skills'));} catch(error) {setError((error as Error).message);}}
  useEffect(()=>{void refresh();},[employeeId]);
  async function command(path:string,body:object) {
    setBusy(true);setError('');setNotice('');
    try {await api(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});await refresh();setSelection('');onChange?.();}
    catch(error) {setError((error as Error).message);} finally {setBusy(false);}
  }
  const bound=new Set(catalog?.bindings.filter(item=>item.employee_id===employeeId).map(item=>item.skill_id));
  const effective=new Set(bound);
  let changed=true;
  while(changed) {changed=false;for(const dependency of catalog?.dependencies ?? []) if(effective.has(dependency.skill_id) && !effective.has(dependency.dependency_id)) {effective.add(dependency.dependency_id);changed=true;}}
  const skills=catalog?.skills.filter(skill=>employeeId ? effective.has(skill.id) : skill.id===skillId);
  async function refreshAll() {
    if (!skills?.length || busy) return;
    setBusy(true);
    setDocument(undefined);
    setError('');
    setNotice('正在刷新全部技能…');
    const failed:string[]=[];
    try {
      for (const {id,path,scope,name} of skills) {
        try {
          await api('/api/commands/v2/skills',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,path,scope})});
        } catch (error) { failed.push(name+'（'+(error as Error).message+'）'); }
      }
      if (failed.length) setError('刷新失败，请检查对应文件后重试。'+failed.join('、'));
      setNotice('已刷新 '+(skills.length-failed.length)+' / '+skills.length+' 项技能。');
      await refresh();
      onChange?.();
    } finally { setBusy(false); }
  }
  return <section className="registered-skills" aria-label="技能配置">
    {employeeId && <header><h3>绑定与依赖</h3>
      <button type="button" className="ui-icon-action" title="刷新全部技能" aria-label="刷新全部技能"
        disabled={busy || !skills?.length} onClick={()=>void refreshAll()}><Icon name="refresh" /></button></header>}
    {notice && <small role="status">{notice}</small>}
    {error && <p role="alert">{error}</p>}
    {!catalog && !error && <p role="status">正在读取技能配置…</p>}
    {skills?.map(skill=><details key={skill.id} className="registered-skill">
      <summary><strong>{skill.name}</strong><span>{skill.version} · {skill.scope==='global' ? '全局共享' : '项目'} · {skill.status ?? (skill.enabled ? '已启用' : '已禁用')}{employeeId ? bound.has(skill.id) ? ' · 直接绑定' : ' · 依赖引用' : ''}</span></summary>
      <p>{skill.description}</p><code>{skill.path}</code>
      <div className="actions">
        <button type="button" className="ui-icon-action" title="查看正文" aria-label={'查看正文 '+skill.name} disabled={busy}
          onClick={()=>void api<{content:string}>('/api/v2/skills/'+skill.id+'/document').then(result=>setDocument({id:skill.id,content:result.content})).catch(error=>setError(error.message))}><Icon name="eye" /></button>
        {employeeId && bound.has(skill.id) && <button type="button" className="ui-icon-action" title="解除直接绑定" aria-label={'解除直接绑定 '+skill.name}
          disabled={busy} onClick={()=>void command('/api/commands/v2/employee-skills',{employeeId,skillId:skill.id,bind:false})}><Icon name="unlink" /></button>}
      </div>
      {document?.id===skill.id && <div className="registered-skill-body"><button className="ui-icon-action" title="收起正文" aria-label="收起正文" onClick={()=>setDocument(undefined)}><Icon name="collapse" /></button><MarkdownContent>{document.content}</MarkdownContent></div>}
      {!employeeId && catalog && <p>引用员工：{skillUsers(catalog,skill.id)}<br/>直接引用的工作流：{[...new Set(catalog.workflowSkills?.filter(row=>[skill.id,skill.name,skill.path].includes(row.skill_ref)).map(row=>row.workflow_name))].join('、') || '无，可由员工直接调用'}<br/>依赖于此技能：{catalog.dependencies.filter(item=>item.dependency_id===skill.id).map(item=>item.skill_id).join('、') || '无'}</p>}
      {!employeeId && <div className="actions"><button className="ui-icon-action" title="刷新登记" aria-label="刷新登记" disabled={busy} onClick={()=>void command('/api/commands/v2/skills',{id:skill.id,path:skill.path,scope:skill.scope})}><Icon name="refresh" /></button>
        {!employeeId && <button className="quiet" disabled={busy} onClick={()=>void command('/api/commands/v2/skills',{id:skill.id,path:skill.path,scope:skill.scope,enabled:!skill.enabled})}>{skill.enabled ? '禁用' : '启用'}</button>}
      </div>}
    </details>)}
    {employeeId && <div className="registered-skill-bind">
      <FieldSelect label="添加已收录技能" value={selection} onChange={setSelection} disabled={busy}
        options={[{ value: '', label: '选择技能' },
          ...(catalog?.skills ?? []).filter(skill => !bound.has(skill.id)).map(skill => ({ value: skill.id, label: skill.name }))]} />
      <button className="quiet" disabled={busy || !selection || bound.has(selection)}
        onClick={() => void command('/api/commands/v2/employee-skills', { employeeId, skillId: selection, bind: true })}>绑定技能</button>
    </div>}
  </section>;
}
