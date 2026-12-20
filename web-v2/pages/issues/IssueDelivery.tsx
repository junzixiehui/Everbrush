import type { ExecutionView } from '../../../shared/execution';
import { deliveryEvidence } from '../../modules/artifact';

export function IssueDelivery({ view, children,heading }: { view: ExecutionView; heading?:string; children?: React.ReactNode }) {
  const work = view.work;
  const delivery = work?.delivery;
  if (!delivery || !work || !['completed','awaiting_acceptance'].includes(work.status)) return null;
  // Use the frozen delivery, never a later run's output. Dependencies only determine presentation.
  const { tasks, checks } = deliveryEvidence(delivery);
  const dependencies = new Set(view.jobs.filter(job => job.kind === 'task')
    .flatMap(job => JSON.parse(job.request_json).dependsOn ?? []));
  const intermediate = new Set(view.jobs.filter(job => dependencies.has(job.task_key)).map(job => job.id));
  const results = tasks.filter(task => !intermediate.has(task.id) && task.result);
  if (!results.length) return <p role="alert">本版交付内容不可用，请刷新后再验收。</p>;
  return <section className="review-report" aria-label="本次交付">
    {results.map(({ id, title, result }) => <article key={id}>
      {(results.length>1||title!==(heading??work.title))&&<h3>{title}</h3>}
      <p>{result?.summary}</p>
      {!!result?.limitations?.length && <><h4>仍需核实</h4>
        <ul>{result.limitations.map((line,index) => <li key={index}>{line}</li>)}</ul></>}
      {!!result?.evidence?.length && <details><summary>查看依据（{result.evidence.length}）</summary>
        <ul>{result.evidence.map((line,index) => <li key={index}>{line}</li>)}</ul></details>}
    </article>)}
    {!!checks.length && <details><summary>验收标准（{checks.length}）</summary>
      <ul>{checks.map((check,index) => <li key={index}>{check.criterion}</li>)}</ul></details>}
    {delivery.reason && <p>验收意见　{delivery.reason}</p>}
    {children}
  </section>;
}
