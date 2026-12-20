import type { ConfigurationCatalog, SignalSource, SourceInput } from '../../../../shared/signal-configuration';
import { useState } from 'react';
import { FieldSelect } from '../../../components/ui/FieldSelect';
import { FieldMultiSelect } from '../../../components/ui/FieldMultiSelect';
import { readString, readStrings, receiveModeLabels } from './presentation';

export function readSourceForm(form: HTMLFormElement, catalog: ConfigurationCatalog, source?: SignalSource): SourceInput {
  const fields = new FormData(form), integration = source ? catalog.integrations.find(entry => entry.connectorRef === source.connectorRef)
    : catalog.integrations.find(entry => entry.id === readString(fields, 'integration'));
  if (!integration) throw new Error('来源所需组件不可用，请保留当前配置并先恢复组件。');
  return { name: readString(fields, 'name'), sourceType: integration.sourceType, connectorRef: integration.connectorRef, adapterRef: integration.adapterRef,
    receiveMode: readString(fields, 'receiveMode') as SourceInput['receiveMode'], ingestionMode: source?.ingestionMode ?? readString(fields, 'ingestionMode') as SourceInput['ingestionMode'],
    listenScope: { systemKey: integration.systemKey, namespaceKey: integration.namespaceKey, resourceType: integration.resourceType,
      resourceIds: readStrings(fields, 'resourceIds'), eventTypes: readStrings(fields, 'eventTypes') },
    credentialRef: integration.credentialMode === 'environment' ? readString(fields, 'credentialRef') : null, collectionSkillRef: null, projectHints: readStrings(fields, 'projectHints') };
}
export function SourceForm({ catalog, source }: { catalog: ConfigurationCatalog; source?: SignalSource }) {
  const [integrationId, setIntegrationId] = useState(() => (catalog.integrations.find(entry => entry.connectorRef === source?.connectorRef) ?? catalog.integrations[0]).id);
  const integration = catalog.integrations.find(entry => entry.id === integrationId)!;
  const originalIntegration = source?.connectorRef === integration.connectorRef;
  return <>
    <label>来源名称<input name="name" required maxLength={200} defaultValue={source?.name} placeholder="例如：我的人工交办入口" autoFocus /></label>
    <div className="ingestion-form-grid">
      <FieldSelect label="接入类型" name="integration" value={integration.id} onChange={setIntegrationId} disabled={!!source} options={catalog.integrations.map(entry => ({ value: entry.id, label: entry.label }))} />
      <FieldSelect key={integration.id} label="接收方式" name="receiveMode" defaultValue={originalIntegration ? source!.receiveMode : integration.receiveModes[0]} options={integration.receiveModes.map(mode => ({ value: mode, label: receiveModeLabels[mode] }))} />
      <FieldSelect label="接入模式" name="ingestionMode" disabled={!!source} defaultValue={source?.ingestionMode ?? 'live'} options={[{ value: 'live', label: '正常接入' }, { value: 'replay', label: '历史回放' }]} />
      <label>维护责任人<input value={catalog.currentActor.id} readOnly /></label>
    </div>
    <fieldset><legend>接收范围</legend><p className="copy">只接收明确选中的资源与事件；空选不会表示接收全部。</p>
      <div className="ingestion-form-grid"><FieldMultiSelect key={'resources:' + integration.id} label="资源" name="resourceIds" options={integration.resourceIds.map(id => ({ value: id, label: id === 'manual-entry' ? '人工交办入口' : id }))} defaultValue={originalIntegration ? source!.listenScope.resourceIds : integration.resourceIds} />
        <FieldMultiSelect key={'events:' + integration.id} label="事件类型" name="eventTypes" options={integration.eventTypes.map(type => ({ value: type, label: type === 'user_request' ? '用户请求' : type }))} defaultValue={originalIntegration ? source!.listenScope.eventTypes : integration.eventTypes} /></div>
      <details><summary>系统与组件</summary><dl className="ingestion-facts"><dt>来源系统</dt><dd>{integration.systemKey}</dd><dt>来源空间</dt><dd>{integration.namespaceKey}</dd>
        <dt>接入组件</dt><dd>{integration.connectorRef}</dd><dt>标准化组件</dt><dd>{integration.adapterRef}</dd></dl></details>
    </fieldset>
    <FieldMultiSelect label="项目线索（可不选）" name="projectHints" options={catalog.projects.map(project => ({ value: project.id, label: project.label }))} defaultValue={source?.projectHints ?? []} />
    {integration.credentialMode === 'environment' ? <label>签名密钥引用<input name="credentialRef" required maxLength={110} defaultValue={originalIntegration ? source!.credentialRef ?? '' : ''}
      placeholder="env:AI_WORK_OS_SIGNAL_WEBHOOK_SECRET" autoComplete="off" pattern="env:AI_WORK_OS_SIGNAL_[A-Z][A-Z0-9_]{0,80}" />
      <small>只填写环境变量引用，密钥在本机服务进程中配置，不要把密钥正文粘贴到表单。</small></label> : <p className="copy">此接入不需要凭据。项目线索可不设置。</p>}
    <p className="ingestion-note">{integration.activationIssue}保存草稿不会开始接收信号。</p>
  </>;
}
