import type { ConfigurationRecord, SignalSource, SourceInput } from '../../../../shared/signal-configuration';

export const sourceStatusLabels: Record<string, string> = { draft: '草稿', enabled: '已启用', disabled: '已停用', archived: '已归档' };
export const subscriptionStatusLabels: Record<string, string> = { draft: '草稿', active: '已启用', paused: '已暂停', ended: '已终止', expired: '已到期' };
export const receiveModeLabels = { push: '推送', poll: '轮询', manual: '人工输入', import: '导入' };
export const isSource = (record: ConfigurationRecord): record is SignalSource => 'sourceType' in record;
export const recordTitle = (record: ConfigurationRecord) => isSource(record) ? record.name : `${record.subscriberRef.id} · 工作研判 → ${record.targetRef}`;
export const statusLabel = (record: ConfigurationRecord) => (isSource(record) ? sourceStatusLabels : subscriptionStatusLabels)[record.status];
export const localTime = (timestamp: number) => new Date(timestamp).toLocaleString('zh-CN', { hour12: false });
export const readString = (form: FormData, name: string) => String(form.get(name) ?? '').trim();
export const readStrings = (form: FormData, name: string) => form.getAll(name).map(String);
export function sourceInput(source: SignalSource): SourceInput {
  const { name, sourceType, connectorRef, adapterRef, receiveMode, ingestionMode, listenScope, credentialRef, collectionSkillRef, projectHints } = source;
  return { name, sourceType, connectorRef, adapterRef, receiveMode, ingestionMode, listenScope, credentialRef, collectionSkillRef, projectHints };
}
