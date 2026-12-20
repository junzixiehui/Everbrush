import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { CaseDetail, CaseSummary } from '../../../../shared/contracts';
import type { WorkSignal } from '../../../../shared/overview';
import { api } from '../../../infrastructure/http';
import { ObjectId } from '../../../components/data-display/ObjectId';
import { RetryStatus } from './RetryStatus';
import { roleLabels, statusLabels } from '../../execution/detail/ExecutionDetail';
import {AcceptButton,DismissSignalButton} from '../../work-item/Commands';
import {runUrl} from '../../work-item';
import {receivedTime,signalRequest,signalTitle,summary,workLabel} from '../../work-item/parts';
import * as Tabs from '@radix-ui/react-tabs';

export const signalInboxTitleLimit = 30;

const unlinkedStatus: Record<string, string> = {
  received: '等待识别，尚未关联事项。', needs_input: '待处理，尚未关联事项。',
  ignored: '已忽略。', rejected: '已拒绝。',
};

function SignalSources({ signal, project, route }: { signal: WorkSignal; project?: string; route?: CaseDetail['route'] }) {
  const reason = route?.reason || signal.routing_reason;
  return <div className="signal-source-info">
    <section className="space-box"><h3>信号资料</h3><dl className="space-info">
      <div><dt>信号源</dt><dd>{signal.source_name}</dd></div>
      {signal.payload.sender && <div><dt>发送者</dt><dd>{signal.payload.sender}</dd></div>}
      <div><dt>接收时间</dt><dd>{receivedTime(signal)}</dd></div>
      {signal.project_id && <div><dt>项目</dt><dd><Link className="space-file-name" to={'/spaces?' + new URLSearchParams({ project: signal.project_id })}>{project || signal.project_id}</Link></dd></div>}
    </dl>{signal.payload.content && signal.payload.content.trim()!==signalRequest(signal)&&<details><summary>原始数据</summary><p className="live-copy">{signal.payload.content}</p></details>}</section>
    {(reason||route?.rule_id)&&<section className="space-box"><h3>处理依据</h3>
      {route?.rule_id && <ObjectId label="路由规则" value={route.rule_id} />}
      <p className="live-copy">{reason}</p></section>}
  </div>;
}

function SignalProcessing({ signal, detail, work, statusLabel, error, showsReceivedNode }: {
  signal: WorkSignal; detail?: CaseDetail; work?: CaseSummary; statusLabel: string; error: string; showsReceivedNode?: boolean;
}) {
  const caseId = work?.id || signal.case_id;
  const currentStep = detail?.steps.find(step => step.status === 'running') ?? detail?.steps.findLast(step => step.status === 'failed');
  const retry = signal.retry ?? (work?.retry_run && work.status === 'running' ? { state: 'recovered' as const } : undefined);
  const hasEvents = !showsReceivedNode || retry || caseId || signal.routed_work_id || signal.status !== 'received' || work;
  if (!hasEvents && !error) return null;
  return <section className="space-box"><h3>处理记录</h3>{hasEvents && <ol className="signal-processing-events">
    {!showsReceivedNode && <li>{receivedTime(signal)} · 已接收</li>}
    {retry && <li><RetryStatus retry={retry} /></li>}
    {(caseId || signal.routed_work_id) ? <li>已关联 · {work?.title || signal.routed_work_title || '执行记录'}</li>
      : signal.status !== 'received' && <li>{statusLabel}</li>}
    {work && <li>{work.status === 'completed' ? '本轮已完成' : statusLabels[work.status] || work.status}
      {currentStep && <> · {roleLabels[currentStep.step_key] || currentStep.step_key}</>}</li>}
  </ol>}
    {error && <p role="alert">{error}</p>}
    {caseId && <Link className="space-file-name" to={runUrl(caseId, 'logs')}>查看执行日志</Link>}
  </section>;
}

export function SignalDetails({ signal, work, project, statusLabel, showsReceivedNode,revision }: {
  revision:number; signal: WorkSignal; work?: CaseSummary; project?: string; statusLabel: string; showsReceivedNode?: boolean;
}) {
  const [detail, setDetail] = useState<CaseDetail>();
  const [error, setError] = useState('');
  const caseId = signal.case_id;
  useEffect(() => {
    if (!caseId) return;
    const controller = new AbortController();
    setError('');
    api<CaseDetail>('/api/cases/' + encodeURIComponent(caseId), { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setDetail(result); })
      .catch(() => { if (!controller.signal.aborted) setError('执行记录暂无法读取。'); });
    return () => controller.abort();
  }, [caseId, work?.status, work?.work_status,revision]);
  const execution = work ?? detail;
  const workId = execution?.work_item_id || signal.routed_work_id;
  const projectId = execution?.project_id || signal.project_id;
  const workUrl = workId && projectId ? '/spaces?' + new URLSearchParams({ project: projectId, work: workId }) : undefined;
  const workTitle = execution?.title || signal.routed_work_title || '关联事项';
  const needsAcceptance = execution?.work_status === 'awaiting_acceptance' && !!execution.attention_id;
  const request = <section className="space-box"><h3>原始诉求</h3><p className="live-copy">{signalRequest(signal)}</p></section>;
  return <>
    <Tabs.Content value="original">
      <section className="space-box signal-result" data-attention={needsAcceptance || !!execution?.error || undefined}><h3>处理结果</h3>
        {workUrl && <p><Link className="space-file-name" to={workUrl}>{workTitle}</Link></p>}
        {execution ? <><p className="copy muted">{workLabel(execution)}</p>
          {(execution.result_json || execution.error) && <p className="live-copy">{execution.error || summary(execution)}</p>}</>
          : <p className="copy muted">{workUrl ? '已关联事项。' : unlinkedStatus[signal.status] || '尚未关联工作事项。'}</p>}
        {needsAcceptance ? <div className="actions"><AcceptButton work={execution} /><Link className="quiet" to={runUrl(execution.id, 'evidence')}>查看交付物</Link></div>
          : caseId && <Link className="space-file-name" to={runUrl(caseId)}>查看执行详情</Link>}
        {signal.routing_outcome === 'human' && <div className="actions">
          <DismissSignalButton id={signal.id} title={signalTitle(signal)} />
        </div>}
      </section>
      {request}
    </Tabs.Content>
    <Tabs.Content value="events"><SignalProcessing signal={signal} detail={detail} work={execution} statusLabel={statusLabel} error={error} showsReceivedNode={showsReceivedNode} />
    </Tabs.Content>
    <aside className="goal-journal"><SignalSources signal={signal} project={project} route={detail?.route}/></aside>
  </>;
}
