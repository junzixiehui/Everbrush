import type { ConfigurationCatalog, SourceInput, SourceIntegration, SubscriptionInput, SubjectReference } from '../../../../shared/signal-configuration';
import { webhookCredentialPattern } from '../../../brush-infrastructure/outadaptor/signal/builtin';

export class ConfigurationError extends Error {
  constructor(public status: 400 | 404 | 409, public code: string, message: string) { super(message); }
}
export function requireCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ConfigurationError(400, 'INVALID_CONFIGURATION', message);
}
export function object(value: unknown): Record<string, unknown> {
  requireCondition(value && typeof value === 'object' && !Array.isArray(value), '配置格式不正确。');
  return value as Record<string, unknown>;
}
function string(value: unknown, label: string) {
  requireCondition(typeof value === 'string' && value.trim().length > 0 && value.length <= 200, `${label}必填，最多 200 个字符。`);
  return value.trim();
}
function strings(value: unknown, label: string, required = false): string[] {
  requireCondition(Array.isArray(value) && value.length <= 100 && (!required || value.length), `请明确选择${label}，最多 100 项。`);
  const values = value.map(entry => string(entry, label));
  requireCondition(new Set(values).size === values.length, `${label}不能重复。`);
  return values.sort();
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  requireCondition(typeof value === 'string' && allowed.includes(value as T), `${label}不在已登记范围内。`);
  return value as T;
}
function emptyReference(value: unknown, label: string): null {
  requireCondition(value === null, `${label}目录尚未接通；此接入不使用该引用，请勿输入凭据正文。`);
  return null;
}
function credential(value: unknown, integration: SourceIntegration): string | null {
  if (integration.credentialMode !== 'environment') return emptyReference(value, '凭据');
  requireCondition(typeof value === 'string' && webhookCredentialPattern.test(value), '签名推送必须填写 env:AI_WORK_OS_SIGNAL_ 前缀的环境变量引用，不能填写密钥正文。');
  return value;
}
function timestamp(value: unknown, label: string): number | null {
  requireCondition(value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000), `${label}必须是有效的绝对时间。`);
  return value as number | null;
}
export function sourceConfiguration(value: unknown, catalog: ConfigurationCatalog): SourceInput {
  const input = object(value), scope = object(input.listenScope);
  const integration = catalog.integrations.find(entry => entry.connectorRef === input.connectorRef && entry.adapterRef === input.adapterRef && entry.sourceType === input.sourceType);
  requireCondition(integration, '接入组件与标准化组件必须引用已登记的兼容配置。');
  requireCondition(scope.systemKey === integration.systemKey && scope.namespaceKey === integration.namespaceKey && scope.resourceType === integration.resourceType, '来源系统、空间与资源类型必须符合接入契约。');
  const resourceIds = strings(scope.resourceIds, '资源', true), eventTypes = strings(scope.eventTypes, '事件类型', true);
  requireCondition(resourceIds.every(id => integration.resourceIds.includes(id)) && eventTypes.every(type => integration.eventTypes.includes(type)), '接收范围超出已登记接入契约。');
  const projectHints = strings(input.projectHints, '项目线索');
  requireCondition(projectHints.every(id => catalog.projects.some(project => project.id === id)), '项目线索必须引用新版已登记项目。');
  return { name: string(input.name, '来源名称'), sourceType: integration.sourceType, connectorRef: integration.connectorRef, adapterRef: integration.adapterRef,
    receiveMode: oneOf(input.receiveMode, integration.receiveModes, '接收方式'), ingestionMode: oneOf(input.ingestionMode, ['live', 'replay'], '接入模式'),
    listenScope: { systemKey: integration.systemKey, namespaceKey: integration.namespaceKey, resourceType: integration.resourceType, resourceIds, eventTypes },
    credentialRef: credential(input.credentialRef, integration), collectionSkillRef: emptyReference(input.collectionSkillRef, '采集技能'), projectHints };
}
function subscriber(value: unknown, catalog: ConfigurationCatalog): SubjectReference {
  const input = object(value);
  requireCondition(input.kind === 'system' && input.id === catalog.instanceId && input.version === undefined
    || input.kind === 'employee' && catalog.employees.some(employee => employee.id === input.id), '订阅主体必须是新版系统或已登记数字员工。');
  return { kind: input.kind as 'system' | 'employee', id: string(input.id, '主体标识') };
}
export function subscriptionConfiguration(value: unknown, catalog: ConfigurationCatalog, sourceIds: string[], createdAt: number): SubscriptionInput {
  const input = object(value), match = object(input.match), history = object(input.historyPolicy);
  requireCondition(input.kind === 'standing' && input.deliveryPurpose === 'assess' && input.waitConditionRef === null, '本页只管理用于工作研判的长期订阅。');
  const subscriberRef = subscriber(input.subscriberRef, catalog);
  const targetRef = string(input.targetRef, '处理入口'), authorityRef = string(input.authorityRef, '订阅授权');
  requireCondition(catalog.targets.some(target => target.ref === targetRef && target.subscribers.some(subject => JSON.stringify(subject) === JSON.stringify(subscriberRef))), '缺少该主体可用的新版研判处理入口，请先接通处理入口目录。');
  requireCondition(catalog.authorities.some(authority => authority.ref === authorityRef && JSON.stringify(authority.subscriberRef) === JSON.stringify(subscriberRef)), '缺少该主体有效的订阅授权，请先接通授权目录。');
  const selectedSources = strings(match.sourceIds, '来源范围', true);
  requireCondition(selectedSources.every(id => sourceIds.includes(id)), '来源范围包含未登记的新版来源。');
  requireCondition(strings(match.threadIds, '上下文').length === 0 && Array.isArray(match.subjectRefs) && match.subjectRefs.length === 0, '首期只支持显式来源范围，不能配置上下文或对象范围。');
  const signalTypes = strings(match.signalTypes, '信号类型', true);
  requireCondition(signalTypes.every(type => catalog.integrations.some(integration => integration.eventTypes.includes(type))), '信号类型未登记。');
  const ingestionModes = strings(match.ingestionModes, '接入模式', true).map(mode => oneOf(mode, ['live', 'replay'] as const, '接入模式'));
  const effectiveFrom = timestamp(input.effectiveFrom, '生效时间') ?? createdAt, expiresAt = timestamp(input.expiresAt, '失效时间');
  requireCondition(effectiveFrom >= createdAt && (expiresAt === null || expiresAt > effectiveFrom), '生效时间不能早于创建时间，失效时间必须晚于生效时间。');
  const mode = oneOf(history.mode, ['none', 'since'], '历史补查方式'), sinceReceivedAt = timestamp(history.sinceReceivedAt, '补查起点');
  requireCondition(mode === 'none' ? sinceReceivedAt === null : sinceReceivedAt !== null && sinceReceivedAt <= effectiveFrom, '补查起点必须填写且不晚于首次生效时间；不补查时起点应为空。');
  return { kind: 'standing', subscriberRef, targetRef, authorityRef, deliveryPurpose: 'assess', waitConditionRef: null,
    match: { sourceIds: selectedSources, threadIds: [], subjectRefs: [], signalTypes, ingestionModes }, effectiveFrom, expiresAt, historyPolicy: { mode, sinceReceivedAt } };
}
