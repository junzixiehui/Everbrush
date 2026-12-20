import * as Dialog from '@radix-ui/react-dialog';
import { Link } from 'react-router';
import { runUrl } from '../work-item';
import { MarkdownDocument } from '../../components/markdown/MarkdownDocument';
import { CapabilityIntro, agentName, roles, workflowDefinition, type Agent, type Studio, type Workflow } from '../capability';
import { LocalSkills } from '../skill';

export function AgentDrawer({ agent, label = agentName(agent), modal = false, textLink = false }: {
  agent: Agent; label?: string; modal?: boolean; textLink?: boolean;
}) {
  return <Dialog.Root>
    <Dialog.Trigger className={textLink ? 'studio-agent-text-link' : 'quiet studio-agent-trigger'}>{label}</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="evidence-overlay" />
      <Dialog.Content className={`studio-agent-drawer${modal ? ' studio-agent-modal' : ''}`} aria-describedby={undefined}>
        <header className="studio-detail-head">
          <div><Dialog.Title>{agentName(agent)}</Dialog.Title><p>{roles[agent.role] ?? agent.role}</p></div>
          <Dialog.Close className="quiet" aria-label="关闭 Agent 详情">×</Dialog.Close>
        </header>
        <CapabilityIntro profile={agent.profile} showInput />
        <section className="studio-panel"><h3>技能</h3><LocalSkills references={JSON.parse(agent.skills_json)} /></section>
        <section className="studio-panel"><h3>知识库</h3>
          <p><Link to="/spaces">项目知识库</Link> · 按当前任务所属项目引用</p>
          <p><Link to="/personal">个人知识库</Link> · 按系统设置和当前任务引用</p>
        </section>
        <details className="studio-panel"><summary>执行提示词</summary>
          {['work-router', 'project-executor', 'self-evolution'].includes(agent.agent_key) ? <MarkdownDocument name={agentName(agent) + ' 职责.md'}>{agent.instructions}</MarkdownDocument>
            : <p className="copy live-copy">{agent.instructions}</p>}
        </details>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function WorkflowSteps({ data, flow, parents = [] }: { data: Studio; flow: Workflow; parents?: string[] }) {
  const { steps } = workflowDefinition(flow);
  const path = [...parents, flow.id];
  if (!steps.length) return null;
  return <ol className="studio-nodes studio-workflow-steps" aria-label="执行环节">
    {steps.map((step, index) => {
      const agent = data.agents.find(entry => entry.id === step.agentVersionId);
      const child = data.workflows.find(entry => entry.id === step.workflowVersionId);
      const executor = step.executorKind === 'system' ? '系统' : step.executorKind === 'human' ? '人工' : step.executorKind;
      return <li key={index}>
        <div className="studio-step-heading">
          <strong>{step.label}</strong>
          {step.availability === 'pending' && <small className="muted">待接入</small>}
          {agent ? <AgentDrawer agent={agent} /> : step.agentVersionId ? <small>Agent 版本 · {step.agentVersionId}</small>
            : executor && <small>{executor}</small>}
        </div>
        {step.input && <p className="copy">输入 · {step.input}</p>}
        {step.output && <p className="copy">产出 · {step.output}</p>}
        {child && !path.includes(child.id) ? <details className="studio-subflow">
          <summary>查看专项工作流 · {child.name}</summary>
          <p className="copy">{child.profile.purpose}</p>
          <WorkflowSteps data={data} flow={child} parents={path} />
        </details> : step.workflowVersionId && <p className="copy muted">
          {child ? '专项工作流存在循环引用' : '专项工作流版本未找到'} · {step.workflowVersionId}
        </p>}
      </li>;
    })}
  </ol>;
}

export function RecentWorkflowRuns({ data, flow, employeeId }: { data: Studio; flow: Workflow; employeeId?: string }) {
  const runs = [...new Map(data.runs.filter(run => run.workflow_version_id === flow.id && (!employeeId || run.employee_id === employeeId))
    .map(run => [run.case_id, run])).values()].slice(0, 5);
  if (!runs.length) return null;
  return <details className="studio-recent-runs"><summary>最近运行</summary>
    {runs.length ? <ul>{runs.map(run => <li key={run.case_id}><Link to={runUrl(run.case_id)}>{run.title} ›</Link></li>)}</ul>
      : null}
  </details>;
}
