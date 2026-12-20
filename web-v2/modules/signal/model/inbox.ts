import type { CaseSummary } from '../../../../shared/contracts';
import type { WorkspaceOverview, WorkSignal } from '../../../../shared/overview';
import type { SignalFact } from '../../../../shared/signals';
import type { SignalSource } from '../../../../shared/signal-configuration';
import { signalRequest, signalTitle } from '../../work-item/parts';

export type InboxEntry = { key: string; id: string; title: string; body: string; source: string; receivedAt: number; status: string; search: string }
  & ({ kind: 'connected'; value: WorkSignal } | { kind: 'module'; value: SignalFact });
const labels: Record<string, string> = { received: '待识别', needs_input: '待处理', linked: '已转为工作', ignored: '已忽略', rejected: '已拒绝' };
export function inboxEntries(data: WorkspaceOverview | undefined, cases: CaseSummary[], signals: SignalFact[], sources: SignalSource[]): InboxEntry[] {
  const connected: InboxEntry[] = (data?.signals ?? []).map(signal => ({ kind: 'connected', value: signal, key: 'connected:' + signal.id,
    id: signal.id, title: signalTitle(signal, 30), body: signalRequest(signal), source: signal.payload.sender || signal.source_name || '系统通知',
    receivedAt: signal.received_at, status: labels[signal.status] || signal.status,
    search: [signal.title, signal.id, signal.external_event_id, signal.source_name, signal.payload.sender, signal.payload.content,
      cases.find(item => item.id === signal.case_id)?.title, data?.projects.find(item => item.id === signal.project_id)?.name].join(' ').toLowerCase() }));
  const received: InboxEntry[] = signals.map(signal => {
    const body = signal.content.text || signal.signalType, source = sources.find(source => source.id === signal.sourceId)?.name ?? '已登记来源';
    return { kind: 'module', value: signal, key: 'module:' + signal.id, id: signal.id,
      title: Array.from(body.split('\n')[0].trim() || signal.signalType).slice(0, 30).join(''), body, source, receivedAt: signal.receivedAt,
      status: signal.ingestionMode === 'live' ? '已接收' : '历史回放', search: [body, source, signal.id, signal.externalEventId, signal.signalType].join(' ').toLowerCase() };
  });
  // Routing details enrich the V2 fact without adding a second signal to the feed.
  const routes = new Map(connected.map(entry => [entry.id, entry]));
  return received.map(entry => routes.get(entry.id) ?? entry)
    .sort((left, right) => right.receivedAt - left.receivedAt || left.key.localeCompare(right.key));
}
