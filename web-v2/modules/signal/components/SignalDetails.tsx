import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { SignalDetail } from '../../../../shared/signals';
import { readSignal } from '../api/api';
import * as Tabs from '@radix-ui/react-tabs';

const deliveryLabels = { pending: '等待投递', delivering: '投递中', accepted: '入口已受理', failed: '已确认未受理', unknown: '正在核对受理结果', cancelled: '投递已结束' };
const time = (value: number) => new Date(value).toLocaleString('zh-CN');
function acceptedInput(receipt: import('../../../../shared/signals').JsonValue) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return;
  const processing = receipt.processing;
  if (!processing || typeof processing !== 'object' || Array.isArray(processing)) return;
  return typeof processing.inputId === 'string' && /^[a-f0-9-]{36}$/.test(processing.inputId) ? processing.inputId : undefined;
}
export function ModuleSignalDetails({ id, displayedInputId,revision }: { revision:number;id: string; displayedInputId?: string }) {
  const [detail, setDetail] = useState<SignalDetail>(), [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController(); setError('');
    readSignal(id, controller.signal).then(value => { if (!controller.signal.aborted) setDetail(value); }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [id, revision]);
  const deliveries = detail?.deliveries ?? [];
  return <>
    {error ? <p role="alert">{error}</p> : !detail ? <p role="status">正在读取信号…</p> : <>
      <Tabs.Content value="original"><p className="v2-signal-original">{detail.signal.content.text ?? '此信号包含结构化内容。'}</p></Tabs.Content>
      <aside className="goal-journal"><h3>信号资料</h3><dl className="ingestion-facts"><dt>接收时间</dt><dd>{time(detail.signal.receivedAt)}</dd><dt>发生时间</dt><dd>{detail.signal.occurredAt ? time(detail.signal.occurredAt) : '来源未提供'}</dd>
        <dt>接入模式</dt><dd>{detail.signal.ingestionMode === 'live' ? '正常接入' : '历史回放'}</dd><dt>信号类型</dt><dd>{detail.signal.signalType}</dd></dl>
      <details><summary>结构化内容与追溯信息</summary><pre>{JSON.stringify(detail, null, 2)}</pre></details></aside>
      <Tabs.Content value="events"><ol className="signal-processing-events"><li>{time(detail.signal.receivedAt)} · 已接收</li></ol>
      {deliveries.length > 0 && <><h3>投递去向</h3><ul className="v2-signal-deliveries">{deliveries.map(delivery => <li key={delivery.id}>
        <strong>{deliveryLabels[delivery.status]}</strong><p>{delivery.targetRef === 'system:assessment@1' ? '工作研判' : delivery.targetRef}</p>{delivery.statusReason && <p>{delivery.statusReason}</p>}
        {acceptedInput(delivery.acceptanceReceipt) && acceptedInput(delivery.acceptanceReceipt) !== displayedInputId && <Link to={'/panorama?' + new URLSearchParams({ input: acceptedInput(delivery.acceptanceReceipt)! })}>查看实际研判与执行全景</Link>}</li>)}</ul></>}
      {detail.diagnostics.map((entry, index) => <p role="status" key={index}>{entry.message}</p>)}
      </Tabs.Content>
    </>}
  </>;
}
