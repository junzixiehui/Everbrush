import type { ExecutionDelivery } from '../../../shared/execution';

export function deliveryEvidence(delivery: ExecutionDelivery) {
  return JSON.parse(delivery.evidence_json) as {
    checks: { criterion: string; verdict: 'passed' | 'human' }[];
    tasks: { id: string; title: string; effect?: string; verified: boolean; attemptId: string | null; result: { summary?: string; evidence?: string[]; limitations?: string[]; receipt?: unknown } | null }[];
  };
}

export function DeliveryHistory({ deliveries }: { deliveries: ExecutionDelivery[] }) {
  return <>{deliveries.map(delivery => {
    const { tasks, checks } = deliveryEvidence(delivery);
    const status = delivery.status === 'pending' ? '待确认' : delivery.status === 'returned' ? '已退回' : delivery.actor === 'system' ? '自动验收通过' : '人工验收通过';
    return <details className="panorama-criteria" key={delivery.version}>
      <summary>交付第 {delivery.version} 版 · {status}</summary>
      {delivery.reason && <p>{delivery.reason}</p>}
      <ul>{checks.map((check, index) => <li key={index}>{check.criterion} · {check.verdict === 'passed' ? '已核验' : '需人工判断'}</li>)}</ul>
      {tasks.map(task => <details key={task.id}>
        <summary>{task.title}</summary>
        {task.attemptId && <p>执行尝试 {task.attemptId}</p>}
        {task.result?.summary && <p>{task.result.summary}</p>}
        {task.result?.evidence?.map((item, index) => <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} key={index}>{item}</pre>)}
        {task.result?.limitations?.map((item, index) => <p key={index}>{item}</p>)}
      </details>)}
    </details>;
  })}</>;
}
