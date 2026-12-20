import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { PanoramaCanvas } from '../../components/data-display/panorama/PanoramaCanvas';
import '../../components/data-display/panorama/panorama.css';
import { workflowLayout } from './workflow-layout';
import { AgentDrawer } from './WorkflowSteps';
import { agentName, type ConfiguredNode, type ConfiguredWorkflow, type Studio, ValidationBadge } from '../capability';
import { workflowForCanvas } from './workflow-presentation';

const gateLabels = { review: '人工审核', acceptance: '人工验收' };
const triggerLabels = { manual: '手动', event: '事件', schedule: '定时' };

function contractText(value?: string) {
  if (!value) return '';
  const entry: unknown = JSON.parse(value);
  if (typeof entry === 'string') return entry === '尚未填写交付要求，接入前须补齐' ? '交付要求待补充' : entry;
  if (Array.isArray(entry) && entry.every(item => typeof item === 'string')) return entry.join('、');
  if (entry && typeof entry === 'object' && !Object.keys(entry).length) return '';
  return JSON.stringify(entry);
}

function Fact({ label, value }: { label: string; value?: string }) {
  return value ? <div className="workflow-fact"><strong>{label}</strong><p>{value}</p></div> : null;
}

function StageDetails({ stage, studio, onOpenSpecialty }: {
  stage: ConfiguredNode; studio: Studio; onOpenSpecialty: (id: string) => void;
}) {
  const task = studio.businessTasks.find(entry => entry.id === stage.business_task_id);
  const agent = studio.agents.find(entry => entry.id === stage.agent_version_id);
  const policy = JSON.parse(stage.config_json) as { blockedPolicy?: string; instructions?: string };
  const specialty = stage.sub_workflow_id ? workflowForCanvas(studio, stage.sub_workflow_id) : undefined;
  return <div className="panorama-drawer-body workflow-stage-details">
    <Fact label="执行方式" value={stage.executor_kind === 'agent' ? 'Agent' : stage.executor_kind === 'human' || stage.human_gate_kind ? '人工处理'
      : stage.sub_workflow_id ? '专项工作流' : stage.executor_kind === 'system' ? '系统执行' : stage.node_type === 'wait' ? '等待条件' : stage.executor_kind ?? undefined} />
    <Fact label="阶段作用" value={task?.purpose} /><Fact label="业务目标" value={task?.objective} />
    <Fact label="输入" value={contractText(task?.input_schema_json) || stage.legacyInput} /><Fact label="输入来源" value={contractText(stage.input_mapping_json)} />
    <Fact label="输出" value={contractText(task?.output_schema_json) || stage.legacyOutput} /><Fact label="验收" value={contractText(task?.acceptance_rules_json)} />
    <Fact label="业务约束" value={contractText(task?.constraints_json)} />
    {stage.node_type === 'legacy' && !task && <p className="copy muted">此阶段尚未登记独立的业务任务契约。</p>}
    {stage.legacyAvailability === 'pending' && <p className="copy muted">待接入</p>}
    {!agent && stage.agent_version_id && <Fact label="Agent" value="未找到关联的 Agent" />}
    {specialty && <button type="button" className="quiet" onClick={() => onOpenSpecialty(specialty.workflow.id)}>打开专项 · {specialty.workflow.name}</button>}
    {!specialty && stage.sub_workflow_id && <Fact label="专项工作流" value={`未找到登记配置 ${stage.sub_workflow_id}`} />}
    {agent && <div className="workflow-fact"><strong>阶段执行 Agent</strong><AgentDrawer agent={agent} modal textLink />
      <ValidationBadge status={agent.validation.status} scene={agent.validation.scenes.length === 1 ? agent.validation.scenes[0] : undefined} />
      {stage.agent_capability && <p>{stage.agent_capability}</p>}
      <Fact label="关联技能" value={contractText(agent.skills_json) || '未绑定技能'} />
    </div>}
    {stage.human_gate_kind && <div className="workflow-gate-panel"><span className="workflow-human-gate">{gateLabels[stage.human_gate_kind]}</span>
      <p>{stage.human_gate_instruction}</p></div>}
    <Fact label="步骤提示词" value={policy.instructions} />
    <Fact label="卡点处理" value={policy.blockedPolicy} />
  </div>;
}


function stageLabel(stage: ConfiguredNode) {
  if (stage.human_gate_kind) return gateLabels[stage.human_gate_kind];
  if (stage.sub_workflow_id) return '专项工作流';
  if (stage.agent_version_id || stage.executor_kind === 'agent') return 'Agent';
  if (stage.executor_kind === 'human') return '人工处理';
  if (stage.node_type === 'wait') return '等待条件';
  return stage.executor_kind === 'system' ? '系统执行' : '流程步骤';
}

type BoardProps = {config: ConfiguredWorkflow; studio: Studio; onOpenSpecialty: (id:string)=>void};

function StageMap({config,studio,onOpenSpecialty,full=false}:BoardProps & {full?:boolean}) {
  const viewport=useRef<HTMLDivElement>(null);
  const origin=useRef<HTMLElement|null>(null);
  const [width,setWidth]=useState(0);
  const [selected,setSelected]=useState('');
  const [open,setOpen]=useState(false);
  useLayoutEffect(()=>{
    const element=viewport.current!;
    const observer=new ResizeObserver(([entry])=>setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return ()=>observer.disconnect();
  },[]);
  const graph=useMemo(()=>({
    nodes:config.nodes.map(stage=>({id:stage.node_key,stage,title:stage.name,kind:'',status:'definition',statusLabel:stageLabel(stage)})),
    edges:config.edges.map(edge=>({from:edge.from_node_key,to:edge.to_node_key}))
  }),[config]);
  const layout=useMemo(()=>{
    const result=workflowLayout(graph,width);
    return {...result, positions:result.positions.map((item,i)=>({...item,node:{...item.node,kind:'步骤 '+(i+1)}}))};
  },[graph,width]);
  const index=layout.positions.findIndex(item=>item.node.id===selected);
  const current=layout.positions[index]?.node;
  const title=full?'退出全屏':'全屏查看工作流';
  const icon=<svg viewBox="0 0 24 24" aria-hidden="true"><path d={full?'M9 3v6H3m12-6v6h6M3 15h6v6m6 0v-6h6':'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6'}/></svg>;
  const tools=full ? <Dialog.Close className="ui-icon-action" aria-label={title} title={title}>{icon}</Dialog.Close>
    : <Dialog.Trigger className="ui-icon-action" aria-label={title} title={title}>{icon}</Dialog.Trigger>;
  return <div className="workflow-map" ref={viewport} style={{'--map-height':layout.height+'px'} as CSSProperties}>
    {layout.error && <p role="alert">{layout.error}</p>}
    {!!width && !!layout.positions.length && <PanoramaCanvas
      label="工作流画布" positions={layout.positions} edges={graph.edges} folded={layout.columns>1}
      definition={{columns:layout.columns,tools}} currentIds={[]} selected={current?.id ?? layout.positions[0].node.id}
      centerRequest={0} choose={(id,trigger)=>{origin.current=trigger;setSelected(id);setOpen(true)}} />}
    <Dialog.Root open={open} onOpenChange={setOpen}>
      {current && <Dialog.Portal>
        <Dialog.Overlay className="panorama-drawer-overlay"/>
        <Dialog.Content className="panorama-drawer workflow-drawer" aria-describedby={undefined}
          onCloseAutoFocus={event=>{if(origin.current?.isConnected){event.preventDefault();origin.current.focus({preventScroll:true})}}}>
          <header><div><span>阶段详情 · {index+1} / {layout.positions.length}</span><Dialog.Title>{current.title}</Dialog.Title></div>
            <Dialog.Close className="ui-icon-action" title="关闭节点详情" aria-label="关闭节点详情">×</Dialog.Close>
          </header>
          <StageDetails stage={current.stage} studio={studio} onOpenSpecialty={onOpenSpecialty}/>
        </Dialog.Content>
      </Dialog.Portal>}
    </Dialog.Root>
  </div>;
}

function WorkflowBoard({onBack,...props}:BoardProps & {onBack?:()=>void}) {
  const {config,studio}=props;
  const workflow=config.workflow;
  const agents=studio.agents.filter(agent=>config.nodes.some(node=>node.agent_version_id===agent.id));
  return <section className="workflow-board-main" aria-label="工作流详情">
    {onBack && <button className="quiet" onClick={onBack}>‹ 返回上一级工作流</button>}
    <h3>{workflow.name}</h3>
    <details className="workflow-info"><summary>流程说明与交付要求</summary>
      <p className="copy">{workflow.description}</p>
      {config.legacy ? <p className="workflow-preview-status">按已登记的步骤顺序展示</p>
        : !workflow.enabled && <p className="workflow-preview-status">配置预览 · 待启用</p>}
      <div className="workflow-summary">
        <Fact label="业务目标" value={workflow.objective} /><Fact label="触发方式" value={config.triggers.map(trigger => triggerLabels[trigger.trigger_type]).join('、')} />
        <Fact label="输入" value={contractText(workflow.input_schema_json)} /><Fact label="输出" value={contractText(workflow.output_schema_json)} />
        <Fact label="验收" value={contractText(workflow.acceptance_rules_json)} />
        {!!agents.length && <div className="workflow-fact"><strong>流程关联 Agent</strong>{agents.map(agent =>
          <AgentDrawer key={agent.id} agent={agent} label={agentName(agent)} modal textLink />)}</div>}
      </div>
    </details>
    <Dialog.Root>
      <StageMap {...props}/>
      <Dialog.Portal>
        <Dialog.Content className="workflow-full" aria-describedby={undefined}>
          <Dialog.Title>{workflow.name}</Dialog.Title>
          <StageMap {...props} full/>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </section>;
}

export function WorkflowCanvas({ config, studio }: { config: ConfiguredWorkflow; studio: Studio }) {
  const [path, setPath] = useState<string[]>([]);
  const current = path.length ? workflowForCanvas(studio, path[path.length - 1]) ?? config : config;
  return <WorkflowBoard key={current.workflow.id} config={current} studio={studio}
    onBack={path.length ? () => setPath(previous => previous.slice(0, -1)) : undefined}
    onOpenSpecialty={id => {
      if (id === config.workflow.id || path.includes(id)) return;
      setPath(previous => [...previous, id]);
    }} />;
}
