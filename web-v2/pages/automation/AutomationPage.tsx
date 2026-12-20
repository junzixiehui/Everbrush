import { useEffect, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import * as Menu from '@radix-ui/react-dropdown-menu';
import * as Dialog from '@radix-ui/react-dialog';
import type { WorkspaceOverview } from '../../../shared/overview';
import { scheduleDays, scheduleFrequencies, scheduleTimeLabels } from '../../../shared/schedule-times';
import { ScheduledTaskActions, deleteScheduledTask, formatSlot, pauseScheduledTask, readScheduledTasks, type Inventory, type Task } from '../../modules/automation';
import { AutomationRuns } from './AutomationRuns';
import './automation.css';

import {api} from '../../infrastructure/http';
import {Icon} from '../../components/icons/Icon';

function cadence(task:Task){
  const days=task.frequency==='weekly'&&task.weekday!==null?scheduleDays[task.weekday]:scheduleFrequencies[task.frequency];
  return days+' '+task.localTime;
}

export function AutomationPage(){
  const [inventory,setInventory]=useState<Inventory>();
  const [projects,setProjects]=useState<WorkspaceOverview['projects']>();
  const [selectedId,setSelectedId]=useState<string>();
  const [revision,setRevision]=useState(0);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState('全部');
  const [tab,setTab]=useState('detail');
  const [wide,setWide]=useState(false);
  const tasks=inventory?.tasks.filter(task=>
    (filter==='全部'||Boolean(task.enabled)===(filter==='已启用'))&&
    [task.title,task.projectName,task.workflowName].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  )??[];
  const selected=tasks.find(task=>task.id===selectedId)??tasks[0];
  const reload=()=>{setError('');setRevision(n=>n+1)};
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    readScheduledTasks(signal).then(data=>{if(!signal.aborted)setInventory(data)})
      .catch(()=>{if(!signal.aborted)setError('自动化任务读取失败。')});
    api<WorkspaceOverview>('/api/overview',{signal}).then(data=>{if(!signal.aborted)setProjects(data.projects)})
      .catch(()=>{if(!signal.aborted)setError('项目读取失败，暂时无法新建或编辑。')});
    return ()=>controller.abort();
  },[revision]);
  function choose(id?:string){
    setSelectedId(id);
    setTab('detail');
    setNotice('');
    if(id)document.body.classList.add('mobile-goal');
  }
  function saved(id:string,message:string){
    setQuery('');setFilter('全部');choose(id);setNotice(message);reload();
  }
  return <section className="goal-workspace automation-workspace" data-wide={wide} aria-label="自动化">
    <aside className="goal-rail" aria-label="自动化任务">
      <header><h1>自动化</h1>
        {inventory&&projects&&<ScheduledTaskActions projects={projects} workflows={inventory.workflows} onSaved={saved}/>}
      </header>
      <label data-goal-search><Icon name="search"/><input aria-label="搜索自动化" placeholder="搜索任务、项目或工作流" value={query}
        onChange={event=>{setQuery(event.target.value);choose()}}/></label>
      <div className="goal-filter">{['全部','已启用','已暂停'].map(label=>
        <button key={label} aria-pressed={filter===label} onClick={()=>{setFilter(label);choose()}}>{label}</button>)}</div>
      {error&&<p role="alert">{error}<button onClick={reload}>重新读取</button></p>}
      {!inventory&&!error&&<p role="status">正在读取任务…</p>}
      <nav aria-label="自动化任务列表">{tasks.map(task=>
        <button key={task.id} className="goal-list-item" aria-current={selected?.id===task.id} onClick={()=>choose(task.id)}>
          <strong>{task.title}</strong>
          <small><i data-enabled={!!task.enabled}/>{task.enabled?'已启用':'已暂停'} · {task.projectName}</small>
          <small>{cadence(task)}{task.timezone==='UTC'?' UTC':''}</small>
        </button>)}</nav>
    </aside>
    <article className="goal-center" key={selected?.id}>
      <button className="goal-mobile-back" onClick={()=>document.body.classList.remove('mobile-goal')}>‹ 自动化列表</button>
      {notice&&<p role="status">{notice}</p>}
      {selected&&inventory&&<>
        <header className="automation-heading">
          <h2>{selected.title}</h2>
          <TaskActions task={selected} projects={projects??[]} workflows={projects?inventory.workflows:[]} saved={saved}
            removed={()=>{
              setInventory({...inventory,tasks:inventory.tasks.filter(task=>task.id!==selected.id)});
              choose();setNotice('已删除自动化任务。');reload();
            }} reload={()=>{setNotice('已暂停自动化任务。');setFilter('全部');setSelectedId(selected.id);reload()}}/>
          <button className="goal-action automation-fold" title={wide?'展开计划详情':'收起计划详情'} aria-label={wide?'展开计划详情':'收起计划详情'} onClick={()=>setWide(!wide)}><Icon name="panel"/></button>
        </header>
        <Tabs.Root value={tab} onValueChange={setTab}>
          <Tabs.List className="goal-tabs" aria-label="任务内容">
            <Tabs.Trigger value="detail">详情</Tabs.Trigger>
            <Tabs.Trigger value="runs">运行记录</Tabs.Trigger>
          </Tabs.List>
          <Tabs.Content value="detail">
            <h3>执行说明</h3><p className="automation-description">{selected.description}</p>
            <AutomationRuns task={selected} openRuns={()=>setTab('runs')}/>
          </Tabs.Content>
          <Tabs.Content value="runs"><AutomationRuns task={selected}/></Tabs.Content>
        </Tabs.Root>
      </>}
    </article>
    <aside className="goal-journal" aria-label="计划详情">{selected&&<>
      <h3>计划详情</h3>
      <dl className="automation-properties">
        <div><dt>项目</dt><dd>{selected.projectName}</dd></div>
        <div><dt>工作流</dt><dd>{selected.workflowName}</dd></div>
        <div><dt>运行时间</dt><dd>{cadence(selected)} · {scheduleTimeLabels[selected.timezone]}</dd></div>
        <div><dt>下次触发</dt><dd>{selected.enabled?formatSlot(selected.nextAt,selected.timezone):'已暂停'}</dd></div>
      </dl>
    </>}</aside>
  </section>;
}

function TaskActions({ task, projects, workflows, saved, reload, removed }: {
  task: Task; projects: WorkspaceOverview['projects']; workflows: Inventory['workflows'];
  saved: (id: string, message: string) => void; reload: () => void; removed: () => void;
}) {
  const [dialog, setDialog] = useState<'edit' | 'delete' | 'pause'>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canEdit = workflows.some(workflow => workflow.id === task.workflowId && (!workflow.projectId || workflow.projectId === task.projectId));
  async function mutate(action: 'pause' | 'delete') {
    setBusy(true);
    setError('');
    try {
      if (action === 'delete') {
        await deleteScheduledTask(task.id);
        removed();
      } else {
        await pauseScheduledTask(task.id);
        setDialog(undefined);
        reload();
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '操作失败，请重试。');
    } finally { setBusy(false); }
  }
  return <>
    <Menu.Root>
      <Menu.Trigger className="goal-action" title="更多操作" aria-label="更多操作" disabled={busy}>•••</Menu.Trigger>
      <Menu.Portal><Menu.Content className="goal-options" align="end" sideOffset={6}>
        {canEdit && <Menu.Item onSelect={() => setDialog('edit')}>编辑</Menu.Item>}
        {Boolean(task.enabled) && <Menu.Item onSelect={() => {setError('');setDialog('pause')}}>暂停</Menu.Item>}
        <Menu.Item onSelect={() => { setError(''); setDialog('delete'); }}>删除</Menu.Item>
      </Menu.Content></Menu.Portal>
    </Menu.Root>
    {canEdit && <ScheduledTaskActions task={task} projects={projects} workflows={workflows} onSaved={saved}
      editOpen={dialog === 'edit'} onEditOpenChange={open => setDialog(open ? 'edit' : undefined)} />}
    <Dialog.Root open={dialog === 'delete'||dialog==='pause'} onOpenChange={open => { if (!open && !busy) setDialog(undefined); }}>
      <Dialog.Portal><Dialog.Overlay className="evidence-overlay" />
        <Dialog.Content className="command-dialog">
          <Dialog.Title>{dialog==='pause'?'暂停':'删除'}自动化任务</Dialog.Title>
          <Dialog.Description>{dialog==='pause'?'暂停「'+task.title+'」后将停止后续触发。当前系统暂不支持恢复，保存修改也不会重新启用。':'删除「'+task.title+'」后会停止后续触发。已经开始的执行和已有记录会保留。'}</Dialog.Description>
          {error && <p role="alert">{error}</p>}
          <div className="actions"><Dialog.Close className="quiet" disabled={busy}>取消</Dialog.Close>
            <button className="button" disabled={busy} onClick={() => void mutate(dialog==='pause'?'pause':'delete')}>{busy ? '正在处理…' : dialog==='pause'?'确认暂停':'确认删除'}</button></div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}
