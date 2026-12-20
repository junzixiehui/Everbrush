import { useRef, useState } from 'react';
import { Link } from 'react-router';
import type { CaseDetail, JourneyEvent } from '../../../../shared/contracts';
import { displayTime } from '../../../shared/utils/displayTime';
import { ObjectId } from '../../../components/data-display/ObjectId';
import { signalUrl } from '../parts';
import { RetryExecutionButton } from '../Commands';

const relations = { route: '消息路由', transfer: '责任转派', delegate: '任务委托', call: '能力调用', human: '人工交互', return: '结果回传' };
const statuses: Record<string, string> = {
  Pending: '待处理', Resolved: '已处理', superseded: '已失效', accepted: '已验收', rejected: '已退回',
  completed: '已完成', succeeded: '已完成', failed: '失败', running: '执行中', waiting_approval: '等待审批',
  queued: '待发送', sending: '发送中', confirmed: '已发送并回读', unknown: '待回查', blocked: '已阻塞',
};

function elapsed(event: JourneyEvent) {
  if (event.endedAt == null || event.endedAt < event.at) return undefined;
  const seconds = Math.floor((event.endedAt - event.at) / 1000);
  return seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
}

export function WorkJourney({ detail }: { detail: CaseDetail }) {
  const [selectedId, setSelectedId] = useState<string>();
  const events = detail.journey ?? [];
  const graph = useRef<HTMLOListElement>(null);
  const selected = events.find(event => event.id === selectedId);
  const pending = events.findLast(event => event.status === 'Pending');
  const failed = detail.status === 'failed' || detail.status === 'unknown';
  const active = failed ? events.findLast(event => event.runId === detail.run_id && (event.status === 'failed' || event.status === 'unknown'))
    : detail.work_status === 'awaiting_acceptance' ? pending
      : detail.status === 'running' ? events.findLast(event => event.runId === detail.run_id && (event.status === 'running' || event.status === 'waiting_approval')) : undefined;
  const activeLabel = failed ? '执行异常' : detail.work_status === 'awaiting_acceptance' ? '等待验收' : '执行中';
  const actors = new Set(events.flatMap(event => [event.from, event.to, event.executor]
    .filter(actor => actor != null).map(actor => actor.type + ':' + actor.id)));
  return <section className="execution-progress-card work-journey" aria-label="流转图">
    <h3>流转图</h3>
    <p className="work-journey-meta">{events.length} 条记录 · {actors.size} 个参与主体
      {detail.employee_name && ` · 承接员工 ${detail.employee_name}`}</p>
    {(active || failed) && <div className="work-journey-current" data-failed={failed || undefined}>
      <div><strong>{activeLabel}</strong>{active && <span> · {active.title}</span>}
        {failed && (!active || active.id !== selectedId) && <p>{detail.error || '执行状态待核对。'}</p>}</div>
      {active && <button type="button" className="execution-detail-icon" aria-label="定位步骤" title="定位步骤" onClick={() => {
        setSelectedId(active.id);
        requestAnimationFrame(() => graph.current?.querySelector<HTMLButtonElement>('[data-current] > button')?.focus());
      }}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6" /><path d="M12 2v5m0 10v5M2 12h5m10 0h5" /></svg></button>}
      {failed && !active && <JourneyRecovery detail={detail} />}
    </div>}
    <ol ref={graph} className="work-journey-graph">
      {events.map(event => {
        const target = event.to ?? event.executor;
        const status = event.status && (statuses[event.status] ?? event.status);
        const recentHandoff = event.type === 'route' && event.from?.id === 'work-manager'
          && !!event.to && Date.now() - event.at < 15000;
        const expanded = event.id === selected?.id;
        return <li key={event.id} data-relation={event.type} data-status={event.status} data-current={event.id === active?.id || undefined}>
          <button type="button" className="work-journey-event" aria-expanded={expanded}
            onClick={() => setSelectedId(event.id === selected?.id ? undefined : event.id)}>
            <span className="work-journey-event-title"><strong>{event.title}</strong>{status && <small>{status}</small>}</span>
            <time>{displayTime(event.at, true)}</time>
            {(event.from || target) && <span className="work-journey-actors">
              {event.from && <span>{event.from.name}</span>}
              {event.from && target && <span className="work-journey-edge" data-handoff={recentHandoff || undefined} aria-label={relations[event.type]}>{relations[event.type]} →</span>}
              {target && <span>{target.name}</span>}
            </span>}
          </button>
          {expanded && <JourneyEventDetails event={event}
            recovery={failed && event.id === active?.id ? <>
              <p>{detail.error || '执行状态待核对。'}</p><JourneyRecovery detail={detail} />
            </> : undefined} />}
        </li>;
      })}
    </ol>
  </section>;
}

function JourneyRecovery({ detail }: { detail: CaseDetail }) {
  return detail.status === 'failed' ? <RetryExecutionButton key={detail.run_id} work={detail} /> : null;
}

function JourneyEventDetails({ event: selected, recovery }: { event: JourneyEvent; recovery?: React.ReactNode }) {
  return <section className="work-journey-selection" aria-label="环节详情">
      {selected.description && <p>{selected.description}</p>}
      {recovery}
      <dl>
        {selected.from && <div><dt>发起方</dt><dd>{selected.from.name}</dd></div>}
        {selected.to && <div><dt>接收方</dt><dd>{selected.to.name}</dd></div>}
        {selected.executor && <div><dt>执行者</dt><dd>{selected.executor.name}</dd></div>}
        {selected.workflow && <div><dt>工作流</dt><dd>{selected.workflow}</dd></div>}
        {selected.model && <div><dt>模型</dt><dd>{selected.model}</dd></div>}
        {elapsed(selected) && <div><dt>耗时</dt><dd>{elapsed(selected)}</dd></div>}
        {selected.sessionResumed != null && <div><dt>Codex 会话</dt><dd>{selected.sessionResumed ? '已续用' : '新建'}</dd></div>}
      </dl>
      {selected.signalId && <Link to={signalUrl(selected.signalId)}>查看原始信号</Link>}
      {selected.runId && <ObjectId label="运行 ID" value={selected.runId} />}
      {selected.threadId && <ObjectId label="Codex Thread" value={selected.threadId} />}
      {selected.turnId && <ObjectId label="Codex Turn" value={selected.turnId} />}
      {selected.reference && <ObjectId label="交付快照 ID" value={selected.reference} />}
    </section>;
}
