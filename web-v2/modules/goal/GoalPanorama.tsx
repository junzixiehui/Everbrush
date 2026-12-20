import { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Panorama, type PanoramaHandle, type PanoramaGraph, type PanoramaNode } from '../../components/data-display/panorama/Panorama';
import type { GoalNode, GoalPanorama } from '../../../shared/goal-configuration';
import { Icon } from '../../components/icons/Icon';
import { goalApi } from './api';
import { GoalAssessment } from './GoalAssessment';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { GoalAcceptance, GoalConditions } from './GoalPanels';
import { goalStatus, type GoalDetail, type RunCommand } from './types';
import './panorama.css';

type Props={id:string;detail?:GoalDetail;run?:RunCommand;busy:boolean;error?:string};
const kinds={goal:'目标',assessment:'研判与澄清',outline:'推进规划',stage:'阶段',work:'工作项',execution:'执行记录',review:'整体验收'};
const states:Record<string,string>={
  draft:'草稿',active:'推进中',not_started:'尚未开始',verify:'待核实',clarify:'待你回答',answered:'已回答',
  review:'待确认',confirmed:'已确认',awaiting_plan:'待规划',work_preview:'工作预览 · 未派工',outline_confirmed:'待拆解',
  outline_review:'待确认规划',preview:'预览',awaiting_start:'待你启动',ready:'待派工',queued:'排队中',pending:'待开始',
  executing:'执行中',running:'执行中',completed:'已完成',attention:'待你处理',awaiting_acceptance:'待验收',
  paused:'已暂停',waiting:'等待下一期',terminated:'已终止',cancelled:'已取消',unknown:'结果待核实',failed:'执行失败',
  blocked:'执行受阻',succeeded:'已执行',returned:'验收退回',replan:'需重新规划',policy_changed:'授权已变化',assignment_required:'需重新分派',
  intent_conflict:'工作内容有变化',verify_period:'履约待核实',due:'已到期',open:'核验中',met:'已达标',missed:'未达标',exempt:'已豁免'
};
const label=(state:string)=>states[state]??'待核对';
const when=(time:number)=>new Date(time).toLocaleString('zh-CN',{dateStyle:'short',timeStyle:'short'});
const goalModels = {
  goal: { name: '目标', code: 'Goal', description: '记录预期结果、负责人和判断目标达成的标准。' },
  assessment: { name: '目标研判', code: 'goal.assessment', description: '区分已知事实、待核实材料和需要你确认的问题。' },
  outline: { name: '推进规划', code: 'goal.outline', description: '安排阶段、依赖和完成标准。确认规划后仍需单独授权派工。' },
  stage: { name: '推进阶段', code: 'GoalPlan · Stage', description: '按阶段跟进工作，用完成标准判断能否进入下一阶段。' },
  work: { name: '工作项', code: 'WorkItem', description: '承接具体工作、依赖和交付要求。预览中的工作尚未派发。' },
  execution: { name: '执行记录', code: 'ExecutionRun', description: '保留本次运行的进展、结果和异常原因。' },
  review: { name: '目标验收', code: 'Acceptance', description: '逐项核对目标标准和证据，再判断整体目标是否达成。' },
};

function nextStep(graph: GoalPanorama, node: GoalNode) {
  const actions = node.actions ?? [];
  if (graph.status === 'draft') return '回到目标页确认目标版本，再开始研判。';
  if (graph.status === 'paused') return '目标已暂停，可在目标节点恢复推进。';
  if (graph.status === 'terminated' || graph.status === 'cancelled') return '目标已停止，可查看历史记录。';
  if (graph.status === 'completed') return '目标已达成，可查看验收结果。';
  if (actions.includes('answer-assessment')) return node.status === 'review' ? '核对并确认研判报告。' : '回答下方问题，补齐推进条件。';
  if (actions.includes('assess')) return node.status === 'verify' ? '补充缺少的材料，再继续研判。' : '核对目标背景和关联材料，找出待确认的问题。';
  if (actions.includes('plan-outline')) return '根据已确认的研判结果生成推进规划。';
  if (actions.includes('confirm-outline')) return '核对各阶段和完成标准，确认规划后再拆解工作。';
  if (actions.includes('start-plan')) return '核对工作和授权范围，确认启动后才会派工。';
  if (actions.includes('plan-stage')) return graph.preview ? '先回到目标研判，补齐待确认的信息。' : '核对并拆解第一阶段的工作。';
  if (actions.includes('retry-execution')) return '核对失败原因，处理后重试本次执行。';
  if (actions.includes('accept') && node.decision==='choose') return '请选定一项并确认，或说明原因让员工重新准备。';
  if (actions.includes('accept')) return '核对本项交付，选择通过或退回重做。';
  if (actions.includes('return-delivery')) return '复核未通过，请查看复核意见并退回修改。';
  if (node.status === 'unknown') return '先核实中断前的实际结果，系统不会自动重跑。';
  if (node.kind === 'review') return '对照目标完成标准核验各项交付证据。';
  if (node.status === 'preview') return '当前仅供预览，正式启动前不会派工。';
  if (graph.status==='replan') return '当前计划无法继续。先核对已完成工作的报告与阶段验收条件，再调整计划。';
  if (['returned','assignment_required','policy_changed','intent_conflict'].includes(graph.status)) return '请在目标页核对并调整推进计划。';
  if (node.kind === 'goal' && graph.nextCheck) return '下次跟进 · ' + when(graph.nextCheck);
  const current = graph.nodes.find(item => graph.currentNodeIds.includes(item.id));
  if (current && current.id !== node.id) return '查看当前步骤「' + current.title + '」的进展。';
  if (node.status === 'running' || node.status === 'executing') return '等待执行结果，再核对交付内容。';
  return '核对当前进展和完成标准。';
}

// Show the end of a prerequisite's work before the next stage starts.
// Keep the API's containment map intact for the stage output panel.
function routeEdges(graph: GoalPanorama) {
  const children = (id: string) => graph.edges.filter(e=>e.kind==='contains' && e.from===id).map(e=>e.to);
  const byId = new Map(graph.nodes.map(n=>[n.id,n]));
  // A stage dependency already connects its predecessor's exit to this stage.
  const parents = new Map(graph.edges.filter(e=>e.kind==='contains').map(e=>[e.to,e.from]));
  const visible = graph.edges.filter(edge=>{
    if (edge.kind==='contains' || byId.get(edge.to)?.kind!=='work') return true;
    const from=parents.get(edge.from),to=parents.get(edge.to);
    return !from || !to || !graph.edges.some(e=>e.kind==='depends' && e.from===from && e.to===to);
  });
  const dependencies = visible.filter(e=>e.kind!=='contains');
  const targets = new Set(dependencies.map(e=>e.to));
  function exits(id:string): string[] {
    const nested=children(id);
    if (byId.get(id)?.kind==='work') {
      const latest=nested.find(key=>byId.get(key)?.caseId && byId.get(key)?.workId===byId.get(id)?.workId);
      return [latest ?? id];
    }
    if(byId.get(id)?.kind!=='stage' || !nested.length) return [id];
    return nested.filter(n=>!dependencies.some(d=>d.from===n && nested.includes(d.to))).flatMap(exits);
  }
  const edges=visible.filter(e=>e.kind!=='contains' || (!targets.has(e.to) && byId.get(e.to)?.kind!=='review'))
    .flatMap(e=>e.kind==='contains' ? [e] : exits(e.from).map(from=>({...e,from})));
  if(byId.has('review')) {
    const roots=children('goal').filter(n=>n!=='review' && !dependencies.some(e=>e.from===n));
    for(const from of roots.length ? roots.flatMap(exits) : ['goal']) edges.push({from,to:'review',kind:'depends'});
  }
  return edges;
}

function goalGraph(graph: GoalPanorama): PanoramaGraph<PanoramaNode & { source: GoalNode }> {
  const stalled = graph.status==='replan';
  const advanced = new Set(graph.nodes.filter(node =>
    ['confirmed', 'completed', 'succeeded', 'answered'].includes(node.status) ||
    (node.kind === 'goal' && node.status === 'active')).map(node => node.id));
  return {
    nodes: graph.nodes.map(node => ({
      id: node.id, title: node.title, kind: kinds[node.kind], status: node.status, source: node,
      ...(stalled && node.kind==='stage' && node.status==='active' ? {status:'blocked'} : {}),
      cardTitle: node.kind === 'execution' ? '执行 · ' + node.title : node.title,
      statusLabel: node.decision==='choose' && node.status==='awaiting_acceptance' ? '待你选择' : stalled && node.status==='active' ? label(graph.status) : node.kind === 'review' && node.status === 'ready' ? '待送验' : label(node.status),
      summary: node.description?.split('\n')[0] || goalModels[node.kind].description,
      next: nextStep(graph, node),
      owner: node.employeeName ?? graph.nodes[0]?.employeeName ?? graph.owner,
      detailKey: JSON.stringify([node.id, node.status, graph.assessmentId, graph.outlineId, graph.draftId, node.runId]),
    })),
    edges: routeEdges(graph)
      .map(edge => ({ from: edge.from, to: edge.to, appearance: (advanced.has(edge.to) || graph.nodes.some(n=>n.id===edge.to && ['active','running','awaiting_acceptance'].includes(n.status))) ? 'complete' : 'pending' })),
  };
}

function Questions({items}:{items:NonNullable<GoalNode['questions']>}) {
  return <>{items.map((q,i)=><label key={i}>{i+1}. {q.question}<small>{q.reason}</small>
    <input required name="answer" maxLength={1000} placeholder="选择建议或填写回答" list={'gp-options-'+i} />
    <datalist id={'gp-options-'+i}>{q.options.map(option=><option key={option} value={option}/>)}</datalist>
  </label>)}</>;
}

type Controls={graph:GoalPanorama;node:GoalNode;run:RunCommand};
function Start({graph,node,run}:Controls) {
  const recurring=['周期履约型','持续维护型','持续优化型'].includes(graph.achievementMode??'');
  const items=graph.nodes.filter(n=>n.id.startsWith('draft:'));
  const lookup=items.some(item=>item.contextSource==='document');
  const research=items.some(item=>item.contextSource==='research');
  const [daily,setDaily]=useState(false);
  const [count,setCount]=useState(1);
  return <form onSubmit={event=>{
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    const windows=data.getAll('start').map((start,i)=>({key:'period'+(i+1),start:Date.parse(String(start)),end:Date.parse(String(data.getAll('end')[i]))}));
    void run('start-plan',{confirmed:true,expectedPlanVersion:0,assessmentId:graph.assessmentId,outlineId:graph.outlineId,
      draftId:graph.draftId,employeeId:node.employeeId,answers:data.getAll('answer'),windows,...(lookup?{contextSource:'document'}:{}),
      ...(daily?{dailyAt:data.get('dailyAt'),trial:data.has('trial')}:{}),...(research?{publicTopic:data.get('publicTopic')}:{})});
  }}>
    <h3>核对启动范围</h3>
    <p>{graph.achievementMode} · {node.employeeName} 将按依赖推进首阶段 {items.length} 项工作。缺少能力的工作及其后续依赖暂不派发。</p>
    {items.map(item=><details key={item.id}><summary>{item.title}</summary><p>{item.description}</p><p>验收依据 · {item.criteria?.join('、')}</p></details>)}
    <Questions items={items.flatMap(n=>n.questions??[])} />
    {graph.achievementMode==='周期履约型' && <label className="gp-check"><input type="checkbox" checked={daily} onChange={e=>setDaily(e.target.checked)}/>每天执行，直到暂停或终止</label>}
    {daily && <><label>每天开始时间（北京时间）<input name="dailyAt" type="time" required defaultValue="10:00"/></label>
      <label className="gp-check"><input type="checkbox" name="trial"/>今天立即试跑一次，明天起按时执行</label></>}
    {recurring && !daily && <><p>每个时段执行一轮，最后一期结束后核对整体结果。时间按本地时区填写。</p>
      {Array.from({length:count},(_,i)=><div key={i}><label>第 {i+1} 期开始<input type="datetime-local" required name="start"/></label>
        <label>结束<input type="datetime-local" required name="end"/></label></div>)}
      <button type="button" disabled={count>=366} onClick={()=>setCount(count+1)}>增加一期</button>
      {count>1 && <button type="button" onClick={()=>setCount(count-1)}>移除末期</button>}</>}
    {research && <label>每期公开检索主题<input required name="publicTopic" maxLength={96} placeholder="仅填写公开主题，不含私人或内部信息"/></label>}
    <label className="gp-check"><input required type="checkbox"/>允许在项目内只读核对并提交报告。{lookup && '允许资料员工只读检索今年本人创建或编辑的文档。'}{research && '允许按上述主题和日期查阅公开网页。'}不授权其他外部操作。</label>
    <button className="gp-primary">确认启动并派工</button>
  </form>;
}

function Actions({graph,node,run}:Controls) {
  const actions=node.actions??[];
  const assessmentId=graph.assessmentId;
  const [key,changeKey]=useState(()=>crypto.randomUUID());
  const [saved,setSaved]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const work={caseId:node.caseId,runId:node.runId,attentionId:node.attentionIds?.[0]};
  return <>
    {actions.includes('acquire-context') && node.sources?.map(source=><form key={source.skill} onSubmit={event=>{
        event.preventDefault();
        const feedback=new FormData(event.currentTarget).get('request');
        void run('acquire-context',{previous:assessmentId,source:source.skill,feedback});
      }}>
      <label>让员工从{source.label}查找材料<small>{source.scope}</small><textarea required name="request" maxLength={2000}
        placeholder="说明要查什么"/></label>
      <button disabled={saving}>查找材料并继续研判</button>
    </form>)}
    {node.status==='verify' && actions.includes('assess') && <form onSubmit={async event=>{
      event.preventDefault();
      const form=event.currentTarget;
      const data=new FormData(form);
      setSaving(true);setError('');
      try {
        await goalApi.material(graph.id,{operationKey:key,kind:'document',version:graph.definitionVersion,
          source:data.get('source'),content:data.get('content')});
        form.reset();changeKey(crypto.randomUUID());setSaved(true);
      } catch (cause) {setError((cause as Error).message);}
      finally {setSaving(false);}
    }}>
      <label>材料来源<input required name="source" maxLength={2000}/></label>
      <label>补充事实<textarea name="content" required maxLength={2000} placeholder="粘贴相关原文，系统不会打开外部链接。"/></label>
      <button disabled={saving}>保存材料</button>
      {saved && <p role="status">材料已保存，可以继续研判。</p>}
      {error && <p role="alert">{error}</p>}
    </form>}
    {actions.includes('assess') && <button disabled={saving} className="gp-primary" onClick={()=>void run('assess',{previous:assessmentId})}>
      {assessmentId?'继续研判':'开始研判'}</button>}
    {actions.includes('answer-assessment') && <form className="gp-answer" onSubmit={event=>{
      event.preventDefault();
      const answers=new FormData(event.currentTarget).getAll('answer').map(text=>({choice:null,text}));
      void run('answer-assessment',{assessmentId,answers,confirm:node.status==='review'});
    }}><Questions items={node.questions??[]} /><button className="gp-primary">{node.status==='review'?'确认研判报告':'保存回答'}</button></form>}
    {actions.includes('plan-outline') && <button className="gp-primary" onClick={()=>void run('plan-outline',{assessmentId})}>生成规划</button>}
    {actions.includes('confirm-outline') && <button className="gp-primary" onClick={()=>void run('confirm-outline',{assessmentId,previous:graph.outlineId,preview:graph.preview})}>确认规划，不派工</button>}
    {actions.includes('start-plan') && <Start graph={graph} node={node} run={run}/>}
    {actions.includes('plan-stage') && <button onClick={()=>void run('plan-stage',{stage:1,assessmentId,outlineId:graph.outlineId,
      preview:graph.preview,replaceThreadId:graph.draftId})}>{graph.draftId?'重新拆解工作':'预览第一阶段工作'}</button>}
    {actions.includes('resume') && <button className="gp-primary" onClick={()=>void run('resume')}>恢复推进</button>}
    {actions.includes('retry-execution') && <button onClick={()=>void run('retry-execution',work)}>重试本次执行</button>}
    {actions.includes('accept') && node.decision==='choose' && <form onSubmit={event=>{
      event.preventDefault();
      void run('accept',{...work,scope:new FormData(event.currentTarget).get('choice')});
    }}>
      {node.choices?.map(choice=><label key={choice} style={{display:'flex',flexDirection:'row',alignItems:'baseline',gap:8}}>
        <input type="radio" name="choice" value={choice} required style={{width:'auto',flexShrink:0}}/>{choice}
      </label>)}
      <button className="gp-primary" disabled={!node.choices?.length}>确认选择</button>
    </form>}
    {actions.includes('return-delivery') && <form onSubmit={event=>{
      event.preventDefault();
      void run('return-delivery',{...work,reason:new FormData(event.currentTarget).get('reason')});
    }}>{actions.includes('accept') && node.decision!=='choose' && <button type="button" className="gp-primary" onClick={()=>void run('accept',work)}>通过本项验收</button>}
      <label>需要重做时，请说明原因<textarea name="reason" required maxLength={2000}/></label><button>退回重做</button></form>}
  </>;
}

function Overview({id,detail,run,busy,error}:Props) {
  const [graph,setGraph]=useState<GoalPanorama>();
  const [failure,setFailure]=useState('');
  const [revision,reload]=useState(0);
  const panorama = useRef<PanoramaHandle>(null);
  const display = useMemo(() => graph && goalGraph(graph), [graph]);
  const [attempted,setAttempted]=useState(false);
  const lock=useRef(false);
  useEffect(()=>{
    if (busy) return;
    const controller=new AbortController();
    let timer:number;
    async function refresh() {
      try {
        const next=await goalApi.panorama(id,controller.signal);
        if (!controller.signal.aborted) {
          setGraph(previous=>JSON.stringify(previous)===JSON.stringify(next)?previous:next);
          setFailure('');
        }
      } catch (cause) {
        if (!controller.signal.aborted) setFailure((cause as Error).message);
      } finally {
        if (!controller.signal.aborted) timer=window.setTimeout(refresh,5000);
      }
    }
    void refresh();
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[id,revision,busy]);
  const command:RunCommand=async(action,input)=>{
    if (!run || busy || lock.current) return false;
    lock.current=true;
    setAttempted(true);
    try {
      const result=await run(action,{version:graph?.version,...input});
      if (result) panorama.current?.locate();
      return result;
    } finally {lock.current=false;reload(value=>value+1);}
  };
  const acquisition=detail?.assessment?.assessmentId===graph?.assessmentId?detail?.assessment?.acquisition:undefined;
  const assessment=detail?.assessment?.assessmentId===graph?.assessmentId?detail?.assessment?.result:undefined;
  const stages=graph?.nodes.filter(n=>n.kind==='stage')??[];
  const stalled=graph?.status==='replan' && stages.find(n=>n.status==='active');
  const current=stalled || graph?.nodes.find(n=>n.id===graph.currentNodeIds[0]);
  const detailClose = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Close the innermost panel before the dialog handles Escape.
    function closePanel(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const drawer = event.target instanceof Element && event.target.closest('.panorama-drawer');
      const button = drawer ? drawer.querySelector<HTMLButtonElement>('header button') : detailClose.current;
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      button.click();
    }
    window.addEventListener('keydown', closePanel, true);
    return () => window.removeEventListener('keydown', closePanel, true);
  }, []);
  return <Dialog.Content className="gp-dialog" aria-describedby={undefined}>
    <header><div><Dialog.Title>推进全景</Dialog.Title><p>{graph?.nodes[0]?.title}</p></div>
      {graph && <span>{graph.status==='review' && graph.planId?'待整体验收':label(graph.status)}</span>}
      <Dialog.Close title="关闭推进全景" aria-label="关闭推进全景"><Icon name="close"/></Dialog.Close>
    </header>
    {failure && <div role="alert">{failure} <button onClick={()=>reload(value=>value+1)}>重新读取</button></div>}
    {graph && display ? <div className="gp-content" data-detail-scroll>
      <Panorama ref={panorama} graph={display} currentIds={stalled ? [stalled.id] : graph.currentNodeIds} canvasLabel="目标推进关系图"
        onRefresh={() => reload(value => value + 1)}
        renderDetails={({ source: node }) => <>
          {node.kind === 'goal' && current && current.id !== 'goal' &&
            <button className="quiet" onClick={() => panorama.current?.locate()}>查看当前步骤</button>}
          {node.kind === 'goal' && ['returned','replan','assignment_required','policy_changed','intent_conflict'].includes(graph.status) &&
            detail?.history[0]?.reason && <p>{detail.history[0].reason}</p>}
          {node.kind==='goal' && !!graph.periods?.length && <section><h3>跟进时段</h3>
            {graph.periods.map(p=><p key={p.key}>{when(p.start)} 至 {when(p.end)} · {label(p.status)}</p>)}
          </section>}
          {node.kind==='stage' && <section><h3>阶段工作</h3>
            {graph.edges.filter(e=>e.kind==='contains' && e.from===node.id).map(e=>{
              const child=graph.nodes.find(n=>n.id===e.to);
              return child && <button className="panorama-details-button" key={child.id} onClick={()=>panorama.current?.locate(child.id)}>{child.title} · {label(child.status)}</button>;
            })}
          </section>}
          {(node.kind==='execution' || node.kind==='work') && graph.nodes.filter(n=>n.kind==='execution' &&
            (n.id===node.id || (node.kind==='work' && !!node.workId && n.workId===node.workId)) &&
            !!n.description && ['completed','awaiting_acceptance','succeeded'].includes(n.status)).map(n=>
            <details className="gp-report" key={n.id} open={!!n.choices?.length || n.decision==='approve'}><summary>查看节点产出</summary>
              <MarkdownContent disallowedElements={['img']}>{n.description}</MarkdownContent>
            </details>)}
          {node.reviewHistory?.map((review,index)=><details key={index} className="gp-report">
            <summary>第 {index+1} 次复核 · {review.verdict==='pass'?'通过':review.verdict==='revise'?'需修改':'需本人决定'}</summary>
            <MarkdownContent disallowedElements={['img']}>{review.report}</MarkdownContent>
          </details>)}
          {node.skillId && <p>指定技能 · {node.skillId}</p>}
          {node.kind==='assessment' && acquisition && <details className="gp-report">
            <summary>{acquisition.employee.name} · 本轮已读取 {acquisition.read} 份资料</summary>
            <p>共找到 {acquisition.candidates} 份候选，选中 {acquisition.selected} 份。研判依据为正文摘录。D 为本轮资料，C 为已有材料。</p>
            {acquisition.warnings.map(message=><p key={message}>{message}</p>)}
            {acquisition.sources.map(item=><p key={item.ref}><a href={item.url} target="_blank" rel="noreferrer">
              [{item.ref}] {item.title}</a></p>)}
          </details>}
          <fieldset className={node.actions?.length ? 'gp-actions panorama-human-action' : 'gp-actions'} disabled={busy || !!failure}>
            {!!node.actions?.length && <h3>{node.actions.includes('answer-assessment') ? '需要你确认' : '当前可用操作'}</h3>}
            {node.factGaps?.map(gap => <p key={gap.fact}>{gap.fact} · {gap.reason}。建议查找{gap.source}。</p>)}
            {run && <Actions graph={graph} node={node} run={command}/>}
            {run && detail && assessment && !detail.progression && detail.goal.version===graph.version &&
              goalStatus(detail.goal)==='active' && graph.outlineId===detail.outline?.id &&
              (node.kind==='outline' || (node.kind==='assessment' && !detail.outline)) &&
              <GoalAssessment closeRef={detailClose} detail={detail} run={command} busy={busy} error={error ?? ''} />}
            {node.kind==='review' && detail && detail.goal.version===graph.version && <>
              {graph.status==='review' && <GoalConditions detail={detail} configured work={[]} run={command} busy={busy}/>}
              <GoalAcceptance detail={detail} run={command} busy={busy}/>
            </>}
          </fieldset>
          {busy && <p role="status">正在处理，请稍候…</p>}
          {attempted && error && <p role="alert">{/access token could not be refreshed/i.test(error)?'小刷子的 Codex 登录已失效。请重新登录后重试。':error}</p>}
        </>}
        drawer={{
          label: '查看步骤详情',
          render: ({ source: node, owner, next }) => <div className="panorama-drawer-body">
            <section><h3>当前进展 · {owner}</h3>
              {node.description && <p className="gp-copy">{node.description}</p>}
              <h3>下一步</h3><p>{next}</p>
              {node.kind === 'goal' && graph.nextCheck && <p>下次跟进 · {when(graph.nextCheck)}</p>}
              {graph.periods?.filter(period => node.kind === 'goal' || node.period === period.key).map(period =>
                <p key={period.key}>{when(period.start)} 至 {when(period.end)} · {label(period.status)}</p>)}
            </section>
            {node.kind === 'assessment' && assessment && <section><h3>研判依据</h3>
              <p>{assessment.objective}</p><p>{assessment.facts}</p><p>{assessment.gap}</p>
              <p>{assessment.constraints}</p><p>{assessment.acceptance}</p>
            </section>}
            {node.kind === 'outline' && stages.length > 0 && <section><h3>阶段安排</h3>
              {stages.map((stage,i) => <details key={stage.id}><summary>{i+1}. {stage.title}</summary>
                <p>{stage.description}</p><p>完成标准 · {stage.criteria?.join('、')}</p></details>)}
            </section>}
            {!!node.criteria?.length && <section><h3>完成标准</h3>{node.criteria.map(text => <p key={text}>{text}</p>)}</section>}
          </div>,
        }}
        detailFooter={<div className="panorama-owner-key"><h3>谁负责哪一段？</h3>
          <p><b>目标负责人</b>确认范围和达成标准，跟进整体结果。</p>
          <p><b>数字员工</b>按授权执行工作，提交结果和证据。</p>
          <p><b>你</b>补充信息、确认启动、核对交付。</p>
        </div>}
      />
    </div>:!failure && <p role="status">正在读取目标进展…</p>}
  </Dialog.Content>;
}

export function GoalPanoramaDialog(props:Props) {
  return <Dialog.Root><Dialog.Trigger className="gp-trigger">推进全景</Dialog.Trigger><Dialog.Portal><Dialog.Overlay className="goal-chat-shade"/>
      <Overview {...props}/>
    </Dialog.Portal></Dialog.Root>;
}
