import { useState } from 'react';
import type { SignalConfiguration, StandingSubscription, SubscriptionInput } from '../../../../shared/signal-configuration';
import { FieldSelect } from '../../../components/ui/FieldSelect';
import { FieldMultiSelect } from '../../../components/ui/FieldMultiSelect';
import { readString, readStrings } from './presentation';

const formTime = (timestamp: number | null | undefined) => timestamp ? new Date(timestamp - new Date(timestamp).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
const timestamp = (fields: FormData, name: string) => readString(fields, name) ? new Date(readString(fields, name)).getTime() : null;
export function readSubscriptionForm(form: HTMLFormElement): SubscriptionInput {
  const fields = new FormData(form), subject = readString(fields, 'subscriber');
  const split = subject.indexOf(':');
  const mode = readString(fields, 'historyMode') as 'none' | 'since';
  return { kind: 'standing', subscriberRef: { kind: subject.slice(0, split) as 'system' | 'employee', id: subject.slice(split + 1) },
    targetRef: readString(fields, 'targetRef'), authorityRef: readString(fields, 'authorityRef'), deliveryPurpose: 'assess', waitConditionRef: null,
    match: { sourceIds: readStrings(fields, 'sourceIds'), threadIds: [], subjectRefs: [], signalTypes: readStrings(fields, 'signalTypes'), ingestionModes: readStrings(fields, 'ingestionModes') as ('live' | 'replay')[] },
    effectiveFrom: timestamp(fields, 'effectiveFrom'), expiresAt: timestamp(fields, 'expiresAt'), historyPolicy: { mode, sinceReceivedAt: mode === 'since' ? timestamp(fields, 'sinceReceivedAt') : null } };
}
export function SubscriptionForm({ configuration, subscription }: { configuration: SignalConfiguration; subscription?: StandingSubscription }) {
  const { catalog, sources } = configuration;
  const [historyMode, setHistoryMode] = useState(subscription?.historyPolicy.mode ?? 'none');
  return <>
    <div className="ingestion-form-grid"><FieldSelect label="订阅主体" name="subscriber" disabled={!!subscription} defaultValue={subscription ? `${subscription.subscriberRef.kind}:${subscription.subscriberRef.id}` : `system:${catalog.instanceId}`}
      options={[{ value: `system:${catalog.instanceId}`, label: '当前系统' }]} />
      <label>用途<input value="工作研判" readOnly /></label>
      <FieldSelect label="处理入口" name="targetRef" placeholder="尚无可用研判入口" disabled={!catalog.targets.length || !!subscription} options={catalog.targets.map(target => ({ value: target.ref, label: target.label }))} />
      <FieldSelect label="订阅授权" name="authorityRef" placeholder="尚无可用授权" disabled={!catalog.authorities.length} options={catalog.authorities.map(authority => ({ value: authority.ref, label: authority.label }))} />
    </div>
    <p className="ingestion-note">{catalog.targets.length && catalog.authorities.length ? '工作研判入口已接通；订阅仅授予接收和分析资格，不授予业务写入权限。' : '缺少研判处理入口与订阅授权，当前不能保存或启用订阅。配置来源不代表已获得订阅或执行授权。'}</p>
    <fieldset><legend>关注范围</legend><p className="copy">来源之间为“或”；来源、信号类型、接入模式之间为“且”。</p>
      <FieldMultiSelect label="信号源" name="sourceIds" options={sources.filter(source => source.status !== 'archived').map(source => ({ value: source.id, label: source.name }))} defaultValue={subscription?.match.sourceIds ?? []} />
      <div className="ingestion-form-grid"><FieldMultiSelect label="信号类型" name="signalTypes" options={[...new Set(catalog.integrations.flatMap(integration => integration.eventTypes))].map(type => ({ value: type, label: type === 'user_request' ? '用户请求' : type === 'webhook.event' ? '外部事件' : type }))} defaultValue={subscription?.match.signalTypes ?? ['user_request']} />
        <FieldMultiSelect label="接入模式" name="ingestionModes" options={[{ value: 'live', label: '正常接入' }, { value: 'replay', label: '历史回放（显式选择）' }]} defaultValue={subscription?.match.ingestionModes ?? ['live']} /></div>
    </fieldset>
    <div className="ingestion-form-grid"><label>生效时间（留空为创建时）<input name="effectiveFrom" type="datetime-local" defaultValue={formTime(subscription?.effectiveFrom)} /></label>
      <label>失效时间（可不填）<input name="expiresAt" type="datetime-local" defaultValue={formTime(subscription?.expiresAt)} /></label>
      <FieldSelect label="历史补查" name="historyMode" value={historyMode} onChange={setHistoryMode} options={[{ value: 'none', label: '不补查历史' }, { value: 'since', label: '从指定时间补查' }]} />
      {historyMode === 'since' && <label>补查起点<input name="sinceReceivedAt" required type="datetime-local" defaultValue={formTime(subscription?.historyPolicy.sinceReceivedAt)} /></label>}
    </div>
    <p className="copy">系统按订阅将信号交给已接通且获授权的处理入口。</p>
  </>;
}
