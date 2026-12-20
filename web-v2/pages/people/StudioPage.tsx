import {OrcaRoom} from '../../modules/project/components/OrcaRoom';
import * as Tabs from '@radix-ui/react-tabs';
import { RefreshWorkspace } from '../../modules/work-item/Commands';
import { ObjectId } from '../../components/data-display/ObjectId';
import { Icon } from '../../components/icons/Icon';
import { lazy, Suspense, useMemo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { readStudio, RegisterEntry, type Studio, CapabilityIntro, EditConfiguredWorkflow, LinkWorkflow, StudioMenu, UnlinkWorkflow } from '../../modules/capability';
import { DeleteConfiguration } from '../../modules/settings/components/DeleteConfiguration';
import { KnowledgeLibrary } from '../../modules/knowledge/KnowledgeLibrary';
import { EmployeeWorkspacePanel, EmployeeFilePreview, EmployeeWorkDetail } from '../../modules/employee';
import { SkillDocument, RegisteredSkills } from '../../modules/skill';
import { RecentWorkflowRuns, workflowForCanvas, loadWorkflowCanvas } from '../../modules/workflow';
const WorkflowCanvas = lazy(loadWorkflowCanvas);

function employeeFlows(data: Studio, id: string) {
  return data.workflows.filter(flow => data.employeeWorkflows.some(binding => binding.employee_id === id && binding.workflow_version_id === flow.id));
}
function employeeWorkflowEntries(data: Studio, employeeId: string) {
  const configured = data.configuredWorkflows.filter(config => data.employeeWorkflowConfigs.some(binding =>
    binding.employee_id === employeeId && binding.workflow_id === config.workflow.id));
  return [
    ...configured.map(config => ({ id: config.workflow.id, name: config.workflow.name, revision: config.workflow.revision })),
    ...employeeFlows(data, employeeId).filter(flow => !configured.some(config => config.workflow.id === flow.workflow_key))
      .map(flow => ({ id: flow.id, name: flow.name, revision: flow.revision })),
  ].map(entry => ({ ...entry, status: data.workflowStatuses[entry.id] ?? 'new' as const }));
}
function StudioWorkflow({ data, id }: { data: Studio; id: string }) {
  const config = useMemo(()=>workflowForCanvas(data, id),[data,id]);
  return config && <Suspense fallback={<p role="status">正在打开工作流画布…</p>}>
    <WorkflowCanvas key={id} config={config} studio={data} />
  </Suspense>;
}
export function StudioPage() {
  const [params, setParams] = useSearchParams();
  const detail = useRef<HTMLElement>(null);
  const directory = useRef<HTMLElement>(null);
  const [query,setQuery]=useState('');
  const previousEmployee = useRef<string | null>(null);
  const [data, setData] = useState<Studio>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [operation, setOperation] = useState<{ kind: 'employee' | 'delete' | 'create' | 'link' | 'edit' | 'unlink'; employeeId: string; workflowId?: string }>();
  const [notice, setNotice] = useState('');
  const [rightOpen, setRightOpen] = useState(true);
  const [skill, setSkill] = useState<{ employeeId: string; path: string; name: string }>();
  useEffect(() => {
    const controller = new AbortController();
    readStudio(controller.signal).then(result => { setData(result); setError(''); }).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [revision]);
  const requestedEmployee = params.get('id');
  const explicitEmployee = data?.people.find(entry => entry.id === requestedEmployee);
  const missingEmployee = Boolean(data && requestedEmployee !== null && !explicitEmployee);
  const employee = requestedEmployee === null ? data?.people[0] : explicitEmployee;
  const workflows = employee && data ? employeeWorkflowEntries(data, employee.id) : [];
  const requestedWorkflow = params.get('workflow');
  const panel=params.get('panel');
  const selectedWorkflow = workflows.find(entry => entry.id === requestedWorkflow) ?? (panel==='workflows' && !requestedWorkflow ? workflows[0] : undefined);
  const requestedProject = params.get('knowledge');
  const fileId = params.get('employeeFile') ?? (params.get('document') === 'instructions' ? 'AGENT.md' : null);

  const knowledgeProject = data?.employeeProjects.find(project => project.employee_id === employee?.id && project.id === requestedProject);
  const requestedCase = params.get('work');
  const selectedWork = requestedCase && employee && !selectedWorkflow && !knowledgeProject && (data?.employeeWork.find(item => item.employee_id === employee.id && item.case_id === requestedCase)
    ?? data?.runs.find(run => run.employee_id === employee.id && run.case_id === requestedCase));
  const selectedSkill = panel==='skills' && !fileId && skill && skill.employeeId === employee?.id && !requestedWorkflow && !requestedProject && !requestedCase ? skill : undefined;
  const activeTab = fileId==='SKILL.md' || fileId?.startsWith('skills/') || panel==='skills' ? 'skills'
    : requestedProject || fileId || panel==='knowledge' ? 'knowledge' : requestedWorkflow || panel==='workflows' ? 'workflows'
    : panel==='chat' ? 'chat' : 'home';
  function changeTab(next:string){
    if (!employee) return;
    setSkill(undefined);
    setParams({id:employee.id,panel:next,...(next==='knowledge'?{employeeFile:'AGENT.md'}:{})});
  }
  useEffect(()=>{
    document.body.classList.toggle('mobile-goal',Boolean(requestedEmployee));
    return ()=>document.body.classList.remove('mobile-goal');
  },[requestedEmployee]);
  useEffect(()=>{
    if (!notice) return;
    const timer=setTimeout(()=>setNotice(''),3500);
    return ()=>clearTimeout(timer);
  },[notice]);
  const legacyWorkflow = selectedWorkflow && data?.workflows.find(entry => entry.id === selectedWorkflow.id);
  const detailEmployeeId = explicitEmployee?.id ?? (missingEmployee ? requestedEmployee : null);
  const detailWorkflowId = selectedWorkflow?.id;
  useLayoutEffect(() => {
    const previousId = previousEmployee.current;
    previousEmployee.current = detailEmployeeId;
    if (detailEmployeeId && previousId!==detailEmployeeId) {
      detail.current?.focus({ preventScroll: true });
      detail.current?.parentElement?.scrollTo({top:0});
    } else if (!detailEmployeeId && previousId) {
      const target = directory.current?.querySelector<HTMLAnchorElement>('a[data-employee-id="' + CSS.escape(previousId) + '"]')
        ?? directory.current?.querySelector('h2');
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'nearest' });
    }
  }, [detailEmployeeId, detailWorkflowId, knowledgeProject?.id, selectedWork ? selectedWork.case_id : null, selectedSkill?.path, fileId]);

  useLayoutEffect(()=>{
    if(detail.current) detail.current.scrollTop=0;
    detail.current?.parentElement?.scrollTo({top:0});
  },[params]);
  function selectWorkflow(employeeId: string, workflowId: string) {
    setSkill(undefined);
    setParams({ id: employeeId, workflow: workflowId });
  }
  const reload = () => setRevision(value => value + 1);
  const closeOperation = () => setOperation(undefined);
  const operationEmployee = operation && data?.people.find(person => person.id === operation.employeeId);
  const editConfig = operation?.kind === 'edit' ? data?.configuredWorkflows.find(config => config.workflow.id === operation.workflowId) : undefined;
  const editWorkflow = (employeeId: string, workflowId: string) => setOperation({ kind: 'edit', employeeId, workflowId });
  return <RefreshWorkspace.Provider value={reload}>
    {error && <p role="alert">{error} <button className="quiet" onClick={() => setRevision(value => value + 1)}>重试</button></p>}
    {notice && <p role="status" className="copy">{notice}</p>}
    {data ? <Tabs.Root className="goal-workspace people" value={activeTab} onValueChange={changeTab} data-wide={!rightOpen}>
      <aside className="goal-rail" ref={directory}>
      <header><h1>数字员工 <small>{data.people.length}</small></h1>
        <RegisterEntry tab="people" data={data} iconOnly onCreated={id => { setQuery(''); setData(undefined); setParams({ id }); reload(); }} /></header>
      <label data-goal-search><Icon name="search"/><input type="search" aria-label="搜索数字员工" placeholder="搜索数字员工" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      {data.people.filter(person=>person.name.toLowerCase().includes(query.trim().toLowerCase())).map(person => <div key={person.id} className={`studio-tree-person${employee?.id === person.id ? ' is-active' : ''}`}>
          <Link className="studio-tree-employee" data-employee-id={person.id} to={'/people?' + new URLSearchParams({ id: person.id })}
            aria-current={employee?.id === person.id ? 'true' : undefined} onClick={() => {setSkill(undefined);document.body.classList.add("mobile-goal")}}>
            <span className="studio-avatar studio-employee-avatar" data-employee={person.id} aria-hidden="true">{Array.from(person.name)[0]}</span>
            <span className="studio-tree-employee-info">
              <span className="studio-tree-employee-name">{person.name}</span>
              <small>{employeeWorkflowEntries(data, person.id).length} 个工作流 · {new Set<string>(JSON.parse(person.skill_ids)).size} 项技能</small>
            </span>
          </Link>
        </div>)}</aside>
      <section className="goal-center" ref={detail} tabIndex={-1} aria-label={employee?.name ?? '员工详情'}>
        {explicitEmployee && <Link className="people-back" to="/people" onClick={()=>setSkill(undefined)}>‹ 返回数字员工列表</Link>}
        {missingEmployee && <p role="alert">数字员工不存在，该链接可能已失效。<Link to="/people">返回列表</Link></p>}
        {employee && <>
          <header className="studio-detail-head">
            <div><h2>{employee.name}</h2><p className="copy muted">工作流执行 {data.employeeUsage[employee.id] ?? 0} 次
              {employee.id === 'followup' && <> · 需求会话 {data.chatCount} 轮</>}
              {employee.id === 'work-manager' && <> · 路由决定 {data.routeCount} 条</>}
            </p>
              <ObjectId label="数字员工 ID" value={employee.id} /></div>
            <StudioMenu label={employee.name + '的员工操作'} items={[
              { label: '编辑数字员工', icon: 'settings', action: () => setOperation({ kind: 'employee', employeeId: employee.id }) },
              { label: '删除数字员工', icon: 'trash', danger: true, action: () => setOperation({ kind: 'delete', employeeId: employee.id }) },
            ]} />
            <button className="ui-icon-action" type="button" aria-label={rightOpen?'收起右栏':'展开右栏'} title={rightOpen?'收起右栏':'展开右栏'} aria-expanded={rightOpen} aria-controls="studio-employee-context" onClick={()=>setRightOpen(!rightOpen)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M15 5v14" /></svg>
            </button>
          </header>

          {(selectedWork || (activeTab==='skills' && (fileId || selectedSkill))) && <button className="quiet" onClick={()=>changeTab(activeTab)}>‹ 返回{selectedWork?'职责与交付':'绑定技能'}</button>}
          {activeTab==='chat' && <Tabs.Content value="chat" className="orca-employee"><OrcaRoom key={employee.id} employee={employee.id} allowed={data.employeeProjects.filter(p=>p.employee_id===employee.id).map(p=>p.id)}/>{employee.id==='followup' && <a href="/requirements">前往需求会话</a>}</Tabs.Content>}
          {activeTab==='skills' && !fileId && !selectedSkill && <RegisteredSkills key={employee.id} employeeId={employee.id} onChange={reload}/>}
          {activeTab==='home' && !selectedWork && <CapabilityIntro profile={employee.profile} heading="职责与交付" showInput />}
          {requestedWorkflow !== null && !selectedWorkflow && <p role="status" className="copy muted">找不到此员工关联的工作流。</p>}
          {requestedProject !== null && !knowledgeProject && <p role="status" className="copy muted">找不到此员工关联的项目知识库。</p>}
          {requestedCase !== null && !selectedWork && <p role="status" className="copy muted">找不到此员工关联的事项。</p>}
          {fileId ? <EmployeeFilePreview key={employee.id + ':' + fileId} employeeId={employee.id} fileId={fileId} />
            : knowledgeProject ? <KnowledgeLibrary key={knowledgeProject.id} projectId={knowledgeProject.id} />
            : null}
        </>}
        {employee && selectedWork && selectedWork.case_id && <>
          <EmployeeWorkDetail key={selectedWork.case_id} caseId={selectedWork.case_id} title={selectedWork.title} />
        </>}
        {selectedSkill && <>
          <h2>{selectedSkill.name}</h2>
          <SkillDocument key={selectedSkill.path} path={selectedSkill.path} />
        </>}
        {employee && selectedWorkflow && <>
          <StudioWorkflow data={data} id={selectedWorkflow.id} />
          {legacyWorkflow && <RecentWorkflowRuns data={data} flow={legacyWorkflow} employeeId={employee.id} />}</>}
      </section>
      {employee && <EmployeeWorkspacePanel key={employee.id} data={data} employee={employee} workflows={workflows}
        open={rightOpen} workflowId={selectedWorkflow?.id ?? null} caseId={selectedWork ? selectedWork.case_id : null}
        fileId={fileId} onOpenFile={id => {
          setSkill(undefined);
          setParams({ id: employee.id, employeeFile: id, panel:activeTab });
        }}
        projectId={knowledgeProject?.id ?? null} onSelectProject={id => {
          setSkill(undefined);
          setParams({ id: employee.id, knowledge: id });
        }}
        onSelectWork={id => {
          setSkill(undefined);
          setParams({ id: employee.id, work: id });
        }}
        onOpenSkill={(path, name) => {
          setSkill({ employeeId: employee.id, path, name });
          setParams({ id: employee.id, panel:"skills" });
        }}
        onSelectWorkflow={id => selectWorkflow(employee.id, id)}
        onEditWorkflow={id => editWorkflow(employee.id, id)}
        onUnlinkWorkflow={id => setOperation({ kind: 'unlink', employeeId: employee.id, workflowId: id })}
        onCreateWorkflow={() => setOperation({ kind: 'create', employeeId: employee.id })}
        onLinkWorkflow={() => setOperation({ kind: 'link', employeeId: employee.id })} />}
      </Tabs.Root> : !error && <p role="status">正在读取能力目录…</p>}
    {data && operation && operationEmployee && <>
      {operation.kind === 'unlink' && operation.workflowId && <UnlinkWorkflow data={data} employeeId={operation.employeeId}
        workflowId={operation.workflowId} onClose={closeOperation} onSaved={() => {
          if (selectedWorkflow?.id === operation.workflowId) setParams({ id: operation.employeeId, panel: 'workflows' });
          setNotice('已移除员工的工作流关联。');
          reload();
        }} />}
      {operation.kind === 'employee' && <RegisterEntry tab="people" data={data} editId={operation.employeeId}
        onClosed={closeOperation} onCreated={id => { setParams({ id }); reload(); }} />}
      {operation.kind === 'delete' && <DeleteConfiguration kind="employee" id={operation.employeeId} name={operationEmployee.name}
        open onOpenChange={open => { if (!open) closeOperation(); }} onDeleted={() => { if (employee?.id === operation.employeeId) setParams({}); reload(); }} />}
      {operation.kind === 'link' && <LinkWorkflow data={data} employeeId={operation.employeeId}
        onClose={closeOperation} onSaved={id => { setNotice('已关联工作流。'); selectWorkflow(operation.employeeId, id); reload(); }} />}
      {operation.kind === 'edit' && editConfig ? <EditConfiguredWorkflow config={editConfig} data={data}
        onClose={closeOperation} onSaved={id => { setNotice('已保存工作流新修订。'); selectWorkflow(operation.employeeId, id); reload(); }} />
        : (operation.kind === 'edit' || operation.kind === 'create') && <RegisterEntry tab="flows" data={data} employeeId={operation.employeeId}
          editId={operation.workflowId} onClosed={closeOperation} onCreated={(id, adopted) => {
            if (operation.kind === 'create' || adopted) selectWorkflow(operation.employeeId, id);
            setNotice(operation.kind === 'edit' && !adopted ? '已保存新版。可通过「关联已有工作流」选择采用。' : '已保存并关联工作流。');
            reload();
          }} />}
    </>}
  </RefreshWorkspace.Provider>;
}
