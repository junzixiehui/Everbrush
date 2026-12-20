import { useEffect, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { Link } from 'react-router';
import { api } from '../../infrastructure/http';
import { signalUrl } from '../work-item/parts';
import { LocalSkills } from '../skill';
import { StudioMenu, agentName, type Employee, type Studio } from '../capability';
import { workflowForCanvas } from '../workflow';
import { EmployeeFiles } from './EmployeeFiles';

type WorkflowEntry = { id: string; name: string };
type ScheduledTask = {
  id: string; title: string; projectId: string; projectName: string; workflowId: string;
  enabled: number; nextAt: number; timezone: string; lastSignalId: string | null; lastError: string | null;
};

const workLabels: Record<string, string> = {
  open: '待处理', pending: '待处理', active: '进行中', in_progress: '进行中', awaiting_acceptance: '待验收',
  blocked: '受阻', failed: '失败', discarded: '已废弃',
};
const runLabels: Record<string, string> = {
  queued: '待执行', running: '执行中', waiting_input: '等待补充', waiting_specialist: '等待介入',
  paused: '已暂停', cancel_requested: '取消处理中', unknown: '结果待核对', failed: '执行失败', cancelled: '已取消',
};

type WorkListProps = { items: (Studio['employeeWork'][number] & {count?:number})[]; caseId: string | null; onSelect: (id: string) => void };

function WorkRows({ items, caseId, onSelect }: WorkListProps) {
  return <ul className="studio-context-list">
    {items.map(item => {
      const currentCaseId = item.case_id;
      if (item.input_id) return <li key={item.work_id}>
        <Link className="studio-work-select" to={'/panorama?' + new URLSearchParams({input:item.input_id})}>{item.title}</Link>
        <small>接管全景</small>
      </li>;
      const status = item.work_status === 'awaiting_acceptance' ? workLabels[item.work_status]
        : runLabels[item.run_status ?? ''] ?? workLabels[item.work_status] ?? '待处理';
      return <li key={item.work_id}>
        {currentCaseId ? <button className="studio-work-select" type="button" aria-pressed={currentCaseId === caseId}
          onClick={() => onSelect(currentCaseId)}>{item.title}</button> : <span>{item.title}</span>}
        <small>{status}{item.count && item.count>1 ? ' · '+item.count+' 条' : ''}</small>
      </li>;
    })}
  </ul>;
}

function EmployeeWorkList({ items: records, caseId, onSelect }: WorkListProps) {
  const groups=new Map<string,WorkListProps['items'][number]>();
  for(const row of records){
    const key=row.case_id || row.input_id ? row.work_id : JSON.stringify([row.title,row.work_status,row.run_status]);
    const existing=groups.get(key);
    if(existing) existing.count=(existing.count ?? 1)+1;
    else groups.set(key,{...row});
  }
  const items=[...groups.values()];
  const previewSize = 4;
  if (!items.length) return null;
  return <><WorkRows items={items.slice(0, previewSize)} caseId={caseId} onSelect={onSelect} />
    {items.length > previewSize && <details className="studio-context-more">
      <summary>查看更多（{items.length - previewSize}）</summary>
      <WorkRows items={items.slice(previewSize)} caseId={caseId} onSelect={onSelect} />
    </details>}
  </>;
}

function EmployeeAutomation({ projectIds, workflows }: { projectIds: string[]; workflows: WorkflowEntry[] }) {
  const [tasks, setTasks] = useState<ScheduledTask[]>();
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<{ tasks: ScheduledTask[] }>('/api/scheduled-tasks', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setTasks(result.tasks); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [revision]);
  const linkedTasks = tasks?.filter(task => projectIds.includes(task.projectId) && workflows.some(flow => flow.id === task.workflowId));
  if (!error && !linkedTasks?.length && tasks) return null;
  return <section>
    <h3>自动化</h3>
    {error ? <p role="alert">未能读取定时任务。 <button type="button" className="quiet" onClick={() => {
      setError(false);
      setRevision(value => value + 1);
    }}>重试</button></p> : !linkedTasks ? <p role="status" className="copy muted">正在读取定时任务…</p>
      : linkedTasks.length ? <><p className="copy muted">按关联项目及工作流匹配的定时任务</p><ul className="studio-context-list">{linkedTasks.map(task => <li key={task.id}>
        <span>{task.title}</span>
        <small>{task.projectName} · {task.enabled
          ? '下次 ' + new Intl.DateTimeFormat('zh-CN', {
            timeZone: task.timezone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
          }).format(task.nextAt)
          : '已暂停'}</small>
        {task.lastError && <small>{task.lastError}</small>}
        {task.lastSignalId && <Link to={signalUrl(task.lastSignalId)}>最近触发</Link>}
      </li>)}</ul></> : null}
  </section>;
}

function WorkflowSkills({ data, workflows, onOpenDocument }: {
  data: Studio; workflows: WorkflowEntry[]; onOpenDocument: (path: string, name: string) => void;
}) {
  const visited = new Set<string>();
  const agentIds = new Set<string>();
  function visit(workflowId: string) {
    if (visited.has(workflowId)) return;
    visited.add(workflowId);
    for (const node of workflowForCanvas(data, workflowId)?.nodes ?? []) {
      if (node.agent_version_id) agentIds.add(node.agent_version_id);
      if (node.sub_workflow_id) visit(node.sub_workflow_id);
    }
  }
  workflows.forEach(flow => visit(flow.id));
  const agents = data.agents.filter(agent => agentIds.has(agent.id));
  const skills = agents.flatMap(agent => {
    const references: string[] = JSON.parse(agent.skills_json);
    return references.length ? [{ agent, references }] : [];
  });
  if (!skills.length) return null;
  return <section><h3>工作流步骤引用的技能</h3>
    {skills.length ? skills.map(({ agent, references }) => <details key={agent.id}>
      <summary>{agentName(agent)}</summary>
      <LocalSkills references={references} onOpenDocument={onOpenDocument} />
    </details>) : null}
  </section>;
}

export function EmployeeWorkspacePanel({ data, employee, workflows, projectId, workflowId, caseId, fileId, onOpenFile, open,
  onSelectWork, onSelectProject, onSelectWorkflow, onOpenSkill, onCreateWorkflow, onLinkWorkflow, onEditWorkflow, onUnlinkWorkflow }: {
  data: Studio; employee: Employee; workflows: WorkflowEntry[]; projectId: string | null; workflowId: string | null; caseId: string | null;
  fileId: string | null; onOpenFile: (id: string) => void;
  open: boolean; onSelectWork: (id: string) => void; onOpenSkill: (path: string, name: string) => void;
  onSelectProject: (id: string) => void; onSelectWorkflow: (id: string) => void; onCreateWorkflow: () => void; onLinkWorkflow: () => void;
  onEditWorkflow: (id: string) => void; onUnlinkWorkflow: (id: string) => void;
}) {
  const projects = data.employeeProjects.filter(project => project.employee_id === employee.id);
  const work = data.employeeWork.filter(item => item.employee_id === employee.id);
  const projectList=projects.length ? <section><h3>关联项目知识库</h3>
          <ul className="studio-context-list">{projects.map(project => <li key={project.id}>
            <button className="quiet studio-context-entry" type="button" aria-pressed={projectId === project.id}
              onClick={() => onSelectProject(project.id)}>{project.name}</button>
          </li>)}</ul>
        </section> : null;
  return <aside className="goal-journal studio-context" id="studio-employee-context" tabIndex={-1} aria-label="员工资料" hidden={!open}>
          <Tabs.List className="goal-tabs employee-tabs" aria-label="员工资料视图">
            <Tabs.Trigger value="home">主页</Tabs.Trigger>
            <Tabs.Trigger value="workflows">工作流</Tabs.Trigger>
            <Tabs.Trigger value="knowledge">知识库与记忆</Tabs.Trigger>
            <Tabs.Trigger value="skills">技能</Tabs.Trigger>
            <Tabs.Trigger value="chat">聊天</Tabs.Trigger>
          </Tabs.List>
      <Tabs.Content value="home" className="studio-context-content">
        {!!work.length && <section><h3>进行中的事项</h3><EmployeeWorkList items={work} caseId={caseId} onSelect={onSelectWork} /></section>}
        {projectList}
        <EmployeeAutomation projectIds={projects.map(project => project.id)} workflows={workflows} />
      </Tabs.Content>
      <Tabs.Content value="workflows" className="studio-context-content">
        <div className="studio-list-heading-actions"><h3>可承接的工作流</h3>
          <StudioMenu glyph="＋" label="工作流操作" items={[
            { label: '新增工作流', icon: 'document', action: onCreateWorkflow },
            { label: '关联已有工作流', icon: 'link', action: onLinkWorkflow },
          ]} />
        </div>
        {workflows.length ? <ul className="studio-context-list studio-workflow-directory">{workflows.map(flow => <li key={flow.id}>
          <button type="button" className="studio-context-entry studio-workflow-row" aria-pressed={workflowId === flow.id}
            onClick={() => onSelectWorkflow(flow.id)}>{flow.name}</button>
          <StudioMenu label={flow.name + '的操作'} items={[
            { label: '编辑工作流', icon: 'settings', action: () => onEditWorkflow(flow.id) },
            { label: '从员工移除', icon: 'trash', danger: true, action: () => onUnlinkWorkflow(flow.id) },
          ]} />
        </li>)}</ul> : null}
      </Tabs.Content>
      <Tabs.Content value="knowledge" className="studio-context-content">
        <EmployeeFiles employeeId={employee.id} selected={fileId} onOpen={onOpenFile} />
        {projectList}
      </Tabs.Content>
      <Tabs.Content value="skills" className="studio-context-content">
        <EmployeeFiles skills employeeId={employee.id} selected={fileId} onOpen={onOpenFile}/>

        <WorkflowSkills data={data} workflows={workflows} onOpenDocument={onOpenSkill} />
      </Tabs.Content>

  </aside>;
}
