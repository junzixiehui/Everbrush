import { createHmac, timingSafeEqual } from 'node:crypto';
import type { SignalIntegration, SignalDraft } from '../../../brush-engine/signal/ingress/contracts';
import { SignalError, checkedJson, optionalText, record, text, timestamp } from '../../../brush-engine/signal/ingress/validation';

const manualConnector = 'builtin:manual-entry@1';
const manualAdapter = 'builtin:user-request@1';
export const webhookCredentialPattern = /^env:AI_WORK_OS_SIGNAL_[A-Z][A-Z0-9_]{0,80}$/;
function manifest(id: string) { return { id, implementationVersion: '1.0.0', hostContractVersion: 1 as const }; }
function content(value: Record<string, unknown>, manual: boolean): SignalDraft['content'] {
  if (manual) {
    const body=text(value.text,'原文',32000);
    const evidenceUrl=optionalText(value.evidenceUrl,'取证链接',2048);
    if (evidenceUrl && (value.autoAssess!==true || !body.includes(evidenceUrl)))
      throw new SignalError(422,'INVALID_EVIDENCE','取证需明确指定本次委托原文中的链接。');
    return {text:body,data:value.autoAssess===true ? {autoAssess:true,...(evidenceUrl?{evidenceUrl}:{})} : null,attachments:[]};
  }
  const event = text(value.event, '外部事件名称');
  const payload = value.payload === undefined ? null : checkedJson(value.payload);
  return { text: optionalText(value.text, '原文', 32000), data: { event, payload }, attachments: [] };
}
export function builtinIntegrations(): SignalIntegration[] {
  const manual: SignalIntegration = {
    descriptor: instanceId => ({ id: 'local-manual-v1', label: '本机人工输入', sourceType: 'manual_input', connectorRef: manualConnector,
      adapterRef: manualAdapter, receiveModes: ['manual'], systemKey: 'ai-work-os', namespaceKey: instanceId,
      resourceType: 'entry', resourceIds: ['manual-entry'], eventTypes: ['user_request'], ingestionReady: true, activationIssue: '' }),
    connector: { manifest: manifest(manualConnector), mode: 'manual', ready: () => true, authenticate: (_raw, _source, context) => {
      if (!context.actor) throw new SignalError(401, 'AUTHENTICATION_REQUIRED', '人工输入必须有已认证的本机身份。');
    } },
    adapter: { manifest: manifest(manualAdapter), signalTypes: ['user_request'], normalize: (input, source, context) => {
      const value = record(input);
      return { externalEventId: text(value.submissionKey, '提交标识'), externalRevision: null, signalType: 'user_request', schemaVersion: 1,
        resourceId: 'manual-entry', occurredAt: null, actorRef: { systemKey: 'ai-work-os', namespaceKey: source.listenScope.namespaceKey, kind: 'user', key: context.actor },
        conversationRef: null, subjectRefs: [], content: content(value, true) };
    } },
  };
  const webhook: SignalIntegration = {
    descriptor: instanceId => ({ id: 'signed-json-v1', label: '签名 JSON 推送', sourceType: 'signed_json', connectorRef: 'builtin:signed-json@1',
      adapterRef: 'builtin:webhook-event@1', receiveModes: ['push'], systemKey: 'external-webhook', namespaceKey: instanceId,
      resourceType: 'entry', resourceIds: ['webhook-entry'], eventTypes: ['webhook.event'], credentialMode: 'environment', ingestionReady: true, activationIssue: '' }),
    connector: { manifest: manifest('builtin:signed-json@1'), mode: 'push', ready: (source, context) => {
      const secret = source.credentialRef && webhookCredentialPattern.test(source.credentialRef) ? context.secret(source.credentialRef) : undefined;
      return typeof secret === 'string' && Buffer.byteLength(secret) >= 32;
    }, authenticate: (raw, source, context) => {
      const secret = source.credentialRef && webhookCredentialPattern.test(source.credentialRef) ? context.secret(source.credentialRef) : undefined;
      if (!secret || Buffer.byteLength(secret) < 32) throw new SignalError(503, 'CREDENTIAL_UNAVAILABLE', '签名密钥未配置或少于 32 字节。');
      const signature = context.signature ?? '';
      const expected = createHmac('sha256', secret).update(raw).digest();
      if (!/^sha256=[a-f0-9]{64}$/.test(signature) || !timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))) {
        throw new SignalError(401, 'INVALID_SIGNATURE', '推送签名校验失败。');
      }
    } },
    adapter: { manifest: manifest('builtin:webhook-event@1'), signalTypes: ['webhook.event'], normalize: input => {
      const value = record(input);
      return { externalEventId: optionalText(value.eventId, '事件标识'), externalRevision: optionalText(value.eventRevision, '事件版本'),
        signalType: 'webhook.event', schemaVersion: 1, resourceId: 'webhook-entry', occurredAt: timestamp(value.occurredAt),
        actorRef: null, conversationRef: null, subjectRefs: [], content: content(value, false) };
    } },
  };
  return [manual, webhook];
}
