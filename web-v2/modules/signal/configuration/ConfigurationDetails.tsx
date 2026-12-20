import { useEffect, useState } from 'react';
import type { ConfigurationKind, ConfigurationRecord, SignalConfiguration } from '../../../../shared/signal-configuration';
import { readRevisions } from './api';
import { isSource, localTime, receiveModeLabels, recordTitle, statusLabel } from './presentation';
import type { ConfigurationController } from './useConfiguration';

function History({ kind, record }: { kind: ConfigurationKind; record: ConfigurationRecord }) {
  const [opened, setOpened] = useState(false), [records, setRecords] = useState<ConfigurationRecord[]>(), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController(); setRecords(undefined); setError('');
    readRevisions(kind, record.id, controller.signal).then(value => { if (!controller.signal.aborted) setRecords(value.revisions); })
      .catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [opened, kind, record.id, record.revision, retry]);
  return <details className="ingestion-history" onToggle={event => setOpened(event.currentTarget.open)}><summary>修订记录 · {record.revision}</summary>
    {opened && (error ? <p role="alert">{error}<button className="quiet" onClick={() => setRetry(value => value + 1)}>重试</button></p> : !records ? <p role="status">正在读取修订…</p> : <ol>{records.map(snapshot => <li key={snapshot.revision}>
      <details><summary>修订 {snapshot.revision} · {statusLabel(snapshot)}<time>{localTime(snapshot.updatedAt)}</time></summary><pre>{JSON.stringify(snapshot, null, 2)}</pre></details>
    </li>)}</ol>)}
  </details>;
}
function SourceFacts({ record, configuration }: { record: ConfigurationRecord; configuration: SignalConfiguration }) {
  if (!isSource(record)) return <dl className="ingestion-facts"><dt>订阅主体</dt><dd>{record.subscriberRef.id}</dd><dt>处理入口</dt><dd>{record.targetRef}</dd><dt>授权</dt><dd>{record.authorityRef}</dd>
    <dt>信号源</dt><dd>{record.match.sourceIds.map(id => configuration.sources.find(source => source.id === id)?.name ?? id).join('、')}</dd><dt>生效时间</dt><dd>{localTime(record.effectiveFrom)}</dd>
    <dt>失效时间</dt><dd>{record.expiresAt ? localTime(record.expiresAt) : '长期有效'}</dd><dt>历史补查</dt><dd>{record.historyPolicy.mode === 'none' ? '不补查历史' : `从 ${localTime(record.historyPolicy.sinceReceivedAt!)} 补查`}</dd></dl>;
  return <dl className="ingestion-facts"><dt>接入类型</dt><dd>{configuration.catalog.integrations.find(entry => entry.connectorRef === record.connectorRef)?.label ?? record.sourceType}</dd><dt>接收方式</dt><dd>{receiveModeLabels[record.receiveMode]}</dd>
    <dt>接入模式</dt><dd>{record.ingestionMode === 'live' ? '正常接入' : '历史回放'}</dd><dt>资源范围</dt><dd>{record.listenScope.resourceIds.join('、')}</dd><dt>事件类型</dt><dd>{record.listenScope.eventTypes.join('、')}</dd>
    <dt>项目线索</dt><dd>{record.projectHints.length ? record.projectHints.join('、') : '未设置'}</dd><dt>凭据引用</dt><dd>{record.credentialRef ?? '无需凭据'}</dd><dt>维护责任人</dt><dd>{record.ownerRef.id}</dd></dl>;
}
export function ConfigurationDetails({ kind, record, configuration, controller, edit }: {
  kind: ConfigurationKind; record: ConfigurationRecord; configuration: SignalConfiguration; controller: ConfigurationController; edit: () => void;
}) {
  const source = isSource(record), terminal = ['archived', 'ended', 'expired'].includes(record.status);
  const active = ['enabled', 'active'].includes(record.status);
  const issue = source ? configuration.catalog.integrations.find(entry => entry.connectorRef === record.connectorRef)?.activationIssue
    : configuration.catalog.targets.some(target => target.ref === record.targetRef && target.ready) ? '研判入口已接通，可按当前范围启用订阅。' : '研判处理入口与订阅授权尚未接通。';
  const canEnable = source ? configuration.catalog.integrations.some(entry => entry.connectorRef === record.connectorRef && entry.ingestionReady)
    : configuration.catalog.targets.some(target => target.ref === record.targetRef && target.ready);
  const disabled = controller.busy || !!controller.uncertain;
  const command = (action: 'validate' | 'enable' | 'disable' | 'archive' | 'pause') => void controller.submit({ operationKey: crypto.randomUUID(), kind, action, id: record.id, expectedRevision: record.revision });
  return <><div className="ingestion-detail-heading"><div><span className="ingestion-eyebrow">{source ? '信号源' : '长期订阅'}</span><h2 tabIndex={-1}>{recordTitle(record)}</h2></div><span className="ingestion-status">{statusLabel(record)}</span></div>
    <p className="copy">修订 {record.revision} · 更新于 {localTime(record.updatedAt)}</p>
    {!terminal && <div className="ingestion-actions"><button className="button" disabled={disabled || active} onClick={edit}>编辑配置</button>
      <button className="quiet" disabled={disabled} onClick={() => command('validate')}>校验配置</button>
      {active ? <button className="quiet" disabled={disabled} onClick={() => command(source ? 'disable' : 'pause')}>{source ? '停用' : '暂停'}</button>
        : <button className="quiet" disabled={disabled || !canEnable} onClick={() => command('enable')} aria-describedby="activation-issue">启用</button>}
      {source && !active && <button className="quiet" disabled={disabled} onClick={() => command('archive')}>归档</button>}</div>}
    {!terminal && <p id="activation-issue" className="ingestion-note">{active ? '已启用。接收和投递结果以实际记录为准；接收成功不表示工作已受理或执行。'
      : `${issue || '组件已接通，可启用来源。'}启用前仍会核对当前配置与接收资格。`}</p>}
    {terminal && <p className="ingestion-note">此配置已结束，保留历史，不再启用。新的接入需求请新建配置。</p>}
    <SourceFacts record={record} configuration={configuration} />
    <details className="ingestion-technical"><summary>标识与完整配置</summary><pre>{JSON.stringify(record, null, 2)}</pre></details>
    <History kind={kind} record={record} />
  </>;
}
