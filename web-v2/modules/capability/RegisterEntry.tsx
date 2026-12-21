import { FieldSelect } from '../../components/ui/FieldSelect';
import { FieldMultiSelect } from '../../components/ui/FieldMultiSelect';
import { useRef, useState, type FormEvent } from 'react';
import { CreationChat } from '../../components/ui/CreationChat';
import { ApiError, postJson } from '../../infrastructure/http';
import * as Dialog from '@radix-ui/react-dialog';
import { api } from '../../infrastructure/http';
import { agentName, roles, tabLabels, workflowDefinition, type Studio, type StudioTab } from './types';
import { guideLabels } from '../../../shared/capability-guides';
import { LocalSkills } from '../skill';

function WorkflowFields({ data, count, setCount, definition }: { data: Studio; count: number; setCount: (value: number) => void; definition?: ReturnType<typeof workflowDefinition> }) {
  return <>
    {Array.from({ length: count }, (_, index) => <div key={index}>
      <label>步骤 {index + 1}<input name="step" required maxLength={120} defaultValue={definition?.steps[index]?.label} /></label>
      <FieldSelect label="执行者" name="executor" defaultValue={definition?.steps[index]?.workflowVersionId ? 'sub_workflow' :
        definition?.steps[index]?.executorKind === 'system' ? 'system' : definition?.steps[index]?.agentVersionId || ''}
        options={[{ value: '', label: '人工' }, { value: 'system', label: '系统' },
          ...(definition?.steps[index]?.workflowVersionId ? [{ value: 'sub_workflow', label: '专项工作流' }] : []),
          ...data.agents.map(agent => ({ value: agent.id, label: agentName(agent), detail: 'v' + agent.revision }))]} />
      <label>步骤提示词<textarea name="step-instructions" maxLength={4000} defaultValue={definition?.steps[index]?.instructions} /></label>
    </div>)}
    <button type="button" className="quiet" disabled={count >= 20} onClick={() => setCount(count + 1)}>＋ 添加步骤</button>
    {count > 1 && <button type="button" className="quiet" onClick={() => setCount(count - 1)}>移除末尾步骤</button>}</>;
}
export function RegisterEntry({ tab, data, editId, onCreated, employeeId, iconOnly, onClosed }: {
  tab: StudioTab; data: Studio; editId?: string; onCreated: (id: string, adopted: boolean) => void;
  employeeId?: string; iconOnly?: boolean; onClosed?: () => void;
}) {
  const employee = tab === 'people' ? data.people.find(entry => entry.id === editId) : undefined;
  const flow = tab === 'flows' ? data.workflows.find(entry => entry.id === editId) : undefined;
  const agent = tab === 'agents' ? data.agents.find(entry => entry.id === editId) : undefined;
  const definition = flow ? workflowDefinition(flow) : undefined;
  const initialSkills = agent ? JSON.parse(agent.skills_json) as string[] : [];
  const [open, setOpen] = useState(!!onClosed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [count, setCount] = useState(definition?.steps.length || 1);
  const [skills, setSkills] = useState<string[]>(initialSkills);
  const title = tab === 'people' && !editId ? '新增数字员工' : (editId ? '编辑' : '新增') + tabLabels[tab];
  const review = useRef<HTMLFormElement>(null);
  if (tab === 'people' && !editId) {
    const fields = [['name','姓名'], ...Object.entries(guideLabels)];
    return <>{!onClosed && <button className={iconOnly?'studio-action-icon':'button'} title={title} aria-label={title}
      onClick={()=>setOpen(true)}>{iconOnly?'＋':'＋ '+title}</button>}
      {open && <CreationChat<{question:string;options:string[];[key:string]:string|string[]}> title={title} prompt="希望这位数字员工帮你做什么？" capability="员工登记" confirmOnly
        close={()=>{setOpen(false);onClosed?.()}}
        reply={(messages,signal,model)=>postJson('/api/commands/v2/work-preview',{kind:'employee',messages,model},signal)}
        question={v=>v.question} options={v=>v.options}
        preview={values=><form className="chat-review" ref={review} onSubmit={e=>e.preventDefault()}>
          {fields.map(([key,label],i)=><div key={key}>{i?label:'姓名'}
            <textarea key={String(values[key])} aria-label={label} name={key} required maxLength={i?1000:80} defaultValue={values[key]}/></div>)}
          {([['projects','关联项目',data.projects],['workflows','负责的工作流',data.workflows]] as const).map(([key,label,items])=>
            <div key={key}>{label}（可多选）<select name={key} multiple aria-label={label}>
              {items.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></div>)}
        </form>}
        save={async()=>{
          const form=new FormData(review.current!);
          const profile=Object.fromEntries(Object.keys(guideLabels).map(k=>[k,String(form.get(k)).trim()]));
          if(!String(form.get('name')).trim()||Object.values(profile).some(v=>!v))throw new Error('请补全姓名和职责说明。');
          const result=await postJson<{id:string}>('/api/commands/register-studio',{kind:'employee',name:form.get('name'),
            profile,responsibility:profile.purpose,output:profile.output,projects:form.getAll('projects'),workflows:form.getAll('workflows'),skills:[],steps:[],adoptVersion:false})
            .catch(error=>{if(error instanceof ApiError&&error.status<500)throw new Error(error.message);throw error});
          setOpen(false);onCreated(result.id,false);onClosed?.();
        }}/>}</>;
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const kind = { people: 'employee', flows: 'workflow', agents: 'agent' }[tab];
    const input = {
      ...Object.fromEntries(form), kind, id: editId, employeeId, adoptVersion: form.has('adoptVersion'), skills: skills.filter(skill => skill.trim()),
      profile: Object.fromEntries(Object.keys(guideLabels).map(key => [key, form.get('profile-' + key)])),
      responsibility: form.get('profile-purpose'), output: form.get('profile-output'),
      steps: form.getAll('step').map((label, index) => {
        const executor = form.getAll('executor')[index];
        const instructions = form.getAll('step-instructions')[index];
        return executor === 'system' || executor === 'sub_workflow' ? { label, executorKind: executor, instructions }
          : { label, agentVersionId: executor || null, instructions };
      }),
      workflows: form.getAll('workflows'), projects: form.getAll('projects'),
    };
    setBusy(true); setError('');
    try {
      const result = await api<{ id: string }>('/api/commands/register-studio', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      });
      setOpen(false);
      onCreated(result.id, form.has('adoptVersion'));
      onClosed?.();
    } catch (error) {
      setError((error as Error).message);
    } finally { setBusy(false); }
  }
  return <Dialog.Root open={open} onOpenChange={next => {
    if (busy) return;
    setOpen(next); setCount(definition?.steps.length || 1); setSkills(initialSkills); setError('');
    if (!next) onClosed?.();
  }}>{!onClosed && <Dialog.Trigger className={iconOnly ? 'studio-action-icon' : editId ? 'quiet' : 'button'}
    aria-label={title} title={title}>{iconOnly ? '＋' : editId ? '编辑' : '＋ ' + title}</Dialog.Trigger>}
    <Dialog.Portal><Dialog.Overlay className="evidence-overlay" /><Dialog.Content className="command-dialog studio-register-dialog" aria-describedby={undefined}>
      <Dialog.Title>{title}</Dialog.Title>
      <form onSubmit={submit}><div className="studio-register-fields"><label>名称<input name="name" required maxLength={80} defaultValue={employee?.name || flow?.name || (agent && agentName(agent))} /></label>
        {tab === 'agents' && <>
          <FieldSelect label="角色" name="role" defaultValue={agent?.role} options={Object.entries(roles).map(([value, label]) => ({ value, label }))} />
          <label>职责与指令<textarea name="instructions" required maxLength={4000} defaultValue={agent?.instructions} /></label>
          <LocalSkills references={skills} onChange={setSkills} />
          {editId && <p className="copy muted">保存为新的 Agent 版本。工作流需选择新版本后才能用于新运行，历史运行保留原版本。</p>}
        </>}
        {tab === 'flows' && <><WorkflowFields data={data} count={count} setCount={setCount} definition={definition} />
          {editId && employeeId && <label className="studio-adopt-flow"><input type="checkbox" name="adoptVersion" />让此员工的新运行采用新版</label>}
        </>}
        {tab === 'people' && <>
          <FieldMultiSelect label="负责的工作流" name="workflows"
            defaultValue={data.employeeWorkflows.filter(binding => binding.employee_id === editId).map(binding => binding.workflow_version_id)}
            options={data.workflows.map(flow => ({ value: flow.id, label: flow.name, detail: 'v' + flow.revision }))} />
          <FieldMultiSelect label="关联项目" name="projects"
            defaultValue={data.employeeProjects.filter(binding => binding.employee_id === editId).map(binding => binding.id)}
            options={data.projects.map(project => ({ value: project.id, label: project.name }))} />
        </>}
        <details open={!editId}><summary>职责、方法与约束</summary>{Object.entries(guideLabels).map(([key, label]) => <label key={key}>{label}
          <textarea name={'profile-' + key} required maxLength={1000} defaultValue={(employee || flow || agent)?.profile[key as keyof typeof guideLabels]} />
        </label>)}</details>
        </div>{error && <p role="alert">{error}</p>}
        <div className="actions"><button className="button" disabled={busy}>{busy ? '正在保存…' : editId ? '保存修改' : '确认注册'}</button><Dialog.Close className="quiet" disabled={busy}>取消</Dialog.Close></div>
      </form>
    </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
