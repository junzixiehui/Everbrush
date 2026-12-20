import { GoalAction } from './GoalAction';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Icon } from '../../components/icons/Icon';
import { FieldSelect } from '../../components/ui/FieldSelect';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../../infrastructure/http';
import { goalContextKinds, type GoalContextKind, type GoalContextReference } from '../../../shared/goal-context';
import type { GoalIndex, RunCommand } from './types';

const referenceHints = {
  issueTracker: '空间编号/工作项编号', group: '群聊 ID', branch: '仓库#分支名', document: '文档 URL',
};

function Reference({ item }: { item: GoalContextReference }) {
  if (item.kind === 'project' && item.project_name) {
    return <Link to={'/spaces?' + new URLSearchParams({ project: item.reference })}>{item.project_name}</Link>;
  }
  if (item.kind === 'issueTracker') {
    return <span>{item.label ?? '需求管理平台'} · {item.reference}</span>;
  }
  if (item.kind === 'document') return <a target="_blank" rel="noreferrer" href={item.reference}>{item.label ?? '查看关联文档'}</a>;
  if (item.kind === 'group') return <span>{item.label ?? '群名待补充'} · {item.reference}</span>;
  return <span>{item.reference}</span>;
}

export function GoalContextPanel({ references, projects, run, busy, editable, goalId }: {
  references: GoalContextReference[]; projects: GoalIndex['projects']; run: RunCommand; busy: boolean; editable: boolean; goalId: string;
}) {
  const [editing, setEditing] = useState(false);
  const [managing, setManaging] = useState(false);
  const [removing,setRemoving]=useState<GoalContextReference>();
  const [kind, setKind] = useState<GoalContextKind>('group');
  const [archiving, setArchiving] = useState(false);
  const meetingProjects = projects.filter(project => references.some(item => item.kind === 'project' && item.reference === project.id));
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    if (await run('context-add', { kind, ...fields })) setEditing(false);
  }
  return <section className="goal-panel goal-related goal-context" aria-labelledby="goal-context-title">
    <div className="context-toolbar">
      <h3 id="goal-context-title">关联资源</h3>
      {editable && !editing && !archiving && (managing
        ? <button className="finish-managing" onClick={()=>{setManaging(false);setRemoving(undefined)}}>完成</button>
        : <>
          <GoalAction icon="plus" type="button" onClick={()=>setEditing(true)}>添加关联</GoalAction>
          {!!references.length&&<Menu.Root>
            <Menu.Trigger className="goal-action" title="更多关联操作" aria-label="更多关联操作">•••</Menu.Trigger>
            <Menu.Portal><Menu.Content className="goal-options" align="end" sideOffset={5}>
              <Menu.Item onSelect={()=>setManaging(true)}><Icon name="settings"/>管理关联</Menu.Item>
              {!!meetingProjects.length && <Menu.Item onSelect={()=>setArchiving(true)}><Icon name="meeting"/>归档会议纪要</Menu.Item>}
            </Menu.Content></Menu.Portal>
          </Menu.Root>}
        </>)}
    </div>
    {references.map(item=><div className="resource-entry" key={item.kind+':'+item.reference}>
      <div className="goal-context-row">
        <Icon name={item.kind==='project'?'folder':item.kind==='group'?'chat':'document'}/>
        <div><small>{goalContextKinds[item.kind]}</small><Reference item={item}/></div>
        {managing&&editable&&<GoalAction icon="unlink" type="button" disabled={busy}
          onClick={()=>setRemoving(item)}>{'移除'+(item.label??item.project_name??item.reference)}</GoalAction>}
      </div>
      {removing===item&&editable&&<div className="remove-reference">
        <p>仅解除与目标的关联，保留原资源。</p>
        <button disabled={busy} onClick={()=>setRemoving(undefined)}>取消</button>
        <button disabled={busy} onClick={async()=>{if(await run('context-remove',{kind:item.kind,reference:item.reference})){setRemoving(undefined);setManaging(false)}}}>确认移除</button>
      </div>}
    </div>)}
    {editable && archiving && <MeetingArchiveForm goalId={goalId} projects={meetingProjects} cancel={() => setArchiving(false)} />}
    {editable && editing &&
      <form className="goal-edit" onSubmit={save}>
        <FieldSelect label="来源类型" autoFocus value={kind} onChange={value => setKind(value as GoalContextKind)}
          options={Object.entries(goalContextKinds).map(([value, label]) => ({ value, label }))} />
        {kind === 'project' ? <FieldSelect label="项目" name="reference" required placeholder="选择项目"
          options={projects.map(project => ({ value: project.id, label: project.name }))} />
          : <label>{referenceHints[kind]}<input key={kind} name="reference" required maxLength={1000} /></label>}
        {(kind === 'group' || kind === 'document' || kind === 'issueTracker') &&
          <label>{kind === 'group' ? '群聊名称' : kind === 'document' ? '文档标题' : '需求标题'}
            <input key={`${kind}-label`} name="label" required maxLength={120} />
          </label>}
        <GoalAction icon="check" disabled={busy}>保存关联</GoalAction><GoalAction icon="close" type="button" disabled={busy} onClick={() => setEditing(false)}>取消</GoalAction>
      </form>}
  </section>;
}

function MeetingArchiveForm({ goalId, projects, cancel }: { goalId: string; projects: GoalIndex['projects']; cancel: () => void }) {
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError('');
    try {
      const fields = Object.fromEntries(new FormData(event.currentTarget));
      const receipt = await api<{ caseId: string }>('/api/commands/meeting-to-goal', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goalId, ...fields }) });
      navigate('/runs?' + new URLSearchParams({ case: receipt.caseId }));
    } catch (error) { setError((error as Error).message); }
    finally { setPending(false); }
  }
  return <form className="goal-edit" onSubmit={submit}>
    <FieldSelect label="归档项目" name="projectId" required options={projects.map(project => ({ value: project.id, label: project.name }))} />
    <label>纪要标题<input autoFocus name="title" required maxLength={120} /></label>
    <label>文档链接<input type="url" name="source" required maxLength={200} /></label>
    {error && <p role="alert">{error}</p>}
    <GoalAction icon="check" disabled={pending}>提交归档</GoalAction><GoalAction icon="close" type="button" disabled={pending} onClick={cancel}>取消</GoalAction>
  </form>;
}
