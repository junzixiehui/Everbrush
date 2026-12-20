import type { ExecutionView } from '../../../../shared/execution';
import { Link } from 'react-router';
import { nodeFacts } from './panorama-presentation';

export function PanoramaNodeDetails({ view, selected }: { view: ExecutionView; selected: string }) {
  const facts = nodeFacts(view, selected);
  const step = view.handover?.steps.find(item => item.key === selected);
  if (step && view.handover) return <div className="panorama-drawer-body">
    <section><h3>接管时的事实与边界</h3><p>{step.summary}</p><h3>下一步 · {facts.owner}</h3><p>{step.next}</p></section>
    <section><h3>核对依据</h3>{step.sources.map(source => <p key={source}>{source}</p>)}
      <span>需求管理平台 · {view.handover.issueId}</span></section>
    {step.messages?.map(message => <section key={message.thread + message.line}>
      <h3>Codex 历史摘录 · {new Date(message.date).toLocaleString('zh-CN')}</h3>
      <p className="live-node-text">{message.text.replace(/\\([ .])/g, '$1')}</p>
      <a href={'codex://threads/' + message.thread}>原会话 {message.thread} · 第 {message.line} 行</a>
    </section>)}
    <Link to={'/goals?tab=requirements&id=' + view.handover.requirementId}>返回需求工作台</Link>
  </div>;
  const job = view.jobs.find(job => job.id === selected);
  const request = job ? JSON.parse(job.request_json) : undefined, result = job?.result_json ? JSON.parse(job.result_json) : undefined;
  return <div className="panorama-drawer-body">
    {selected === 'signal' && <section><h3>消息原文</h3><p className="live-node-text">{view.input.snapshot.text || JSON.stringify(view.input.snapshot.data, null, 2)}</p></section>}
    {selected === 'signal' && view.input.snapshot.previousWork && <section><h3>已有处理</h3><p>接入时已关联：{view.input.snapshot.previousWork.title}</p>{view.input.snapshot.previousWork.caseId && <Link to={'/runs?' + new URLSearchParams({ case: view.input.snapshot.previousWork.caseId })}>查看原任务记录</Link>}</section>}
    {request?.instruction && <section><h3>这一步要做什么</h3><p>{request.instruction}</p><h3>输出要求</h3><p>{request.outputRequirement}</p></section>}
    {!!(result?.evidence?.length || result?.limitations?.length) && <section>
      {!!result.evidence?.length && <><h3>依据</h3><ul>{result.evidence.map((item: string, index: number) => <li key={index}>{item}</li>)}</ul></>}
      {result.limitations?.length > 0 && <><h3>尚未核实</h3><ul>{result.limitations.map((item: string, index: number) => <li key={index}>{item}</li>)}</ul></>}</section>}
    {view.work && <section><h3>验收标准</h3><ul>{JSON.parse(view.work.criteria_json).map((item: string, index: number) => <li key={index}>{item}</li>)}</ul></section>}
  </div>;
}
