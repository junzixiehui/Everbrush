import { createHash, randomUUID } from 'node:crypto';
import { operations } from '../../../brush-infrastructure/persistence/operation';
import type { DatabaseSync } from 'node:sqlite';
import type { ConfigurationCatalog, ConfigurationCommand, ConfigurationKind, ConfigurationRecord, ConfigurationResult, SignalConfiguration, SignalSource, StandingSubscription } from '../../../../shared/signal-configuration';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import { configurationCatalog } from './catalog';
import { appendRevision, currentRecords, operationResult, revisions } from '../../../brush-infrastructure/outadaptor/repository/signal/configuration';
import { ConfigurationError, object, requireCondition, sourceConfiguration, subscriptionConfiguration } from '../../../brush-engine/signal/ingress/configuration-validation';
import { SignalRegistry } from '../../../brush-engine/signal/ingress/registry';
import { environmentSecret } from '../../../brush-engine/signal/processing/service';
import { synchronizeSubscription } from '../../../brush-engine/triage/routing/matching';

function canonical(value: unknown): string {
  // All collections in this command are explicit sets, never ordered execution steps.
  if (Array.isArray(value)) return '[' + value.map(canonical).sort().join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => JSON.stringify(key) + ':' + canonical(entry)).join(',') + '}';
  return JSON.stringify(typeof value === 'string' ? value.trim() : value);
}
export function configurationKind(value: unknown): ConfigurationKind {
  requireCondition(value === 'sources' || value === 'subscriptions', '配置类型不正确。');
  return value;
}
function readCommand(value: unknown): ConfigurationCommand {
  const input = object(value);
  requireCondition(typeof input.operationKey === 'string' && /^[a-f0-9-]{36}$/.test(input.operationKey), '操作标识必须是 UUID。');
  configurationKind(input.kind);
  requireCondition(['create', 'update', 'validate', 'enable', 'disable', 'archive', 'pause', 'end'].includes(input.action as string), '不支持该配置操作。');
  if (input.action !== 'create') requireCondition(typeof input.id === 'string' && input.id.length <= 100 && typeof input.expectedRevision === 'number' && Number.isSafeInteger(input.expectedRevision) && input.expectedRevision > 0, '请携带配置标识和当前修订号。');
  return input as unknown as ConfigurationCommand;
}
function activationIssues(record: ConfigurationRecord, catalog: ConfigurationCatalog, registry: SignalRegistry): string[] {
  if ('sourceType' in record) {
    const integration = catalog.integrations.find(entry => entry.connectorRef === record.connectorRef);
    if (!integration?.ingestionReady) return [integration?.activationIssue ?? '接入组件不可用。'];
    return registry.integration(record).connector.ready(record, { secret: environmentSecret }) ? [] : [integration.activationIssue || '来源需要的签名密钥尚未配置，或少于 32 字节。'];
  }
  const target = catalog.targets.find(entry => entry.ref === record.targetRef);
  return target?.ready ? [] : [target?.activationIssue ?? '新版研判处理入口尚未接通。'];
}
function assertEditable(record: ConfigurationRecord) {
  if (['archived', 'ended', 'expired'].includes(record.status)) throw new ConfigurationError(409, 'TERMINAL_CONFIGURATION', '这份配置已结束，不能修改或重新启用，请新建配置。');
  if (record.status === 'enabled' || record.status === 'active') throw new ConfigurationError(409, 'CONFIGURATION_IN_USE', '请先停用来源或暂停订阅，再修改配置。');
}
function configuredInput(database: DatabaseSync, kind: ConfigurationKind, input: unknown, catalog: ConfigurationCatalog, createdAt: number) {
  return kind === 'sources' ? sourceConfiguration(input, catalog)
    : subscriptionConfiguration(input, catalog, currentRecords(database, 'sources').map(record => record.id), createdAt);
}
function updateConfiguration(database: DatabaseSync, command: ConfigurationCommand, previous: ConfigurationRecord, catalog: ConfigurationCatalog): ConfigurationRecord {
  assertEditable(previous);
  const input = configuredInput(database, command.kind, command.input, catalog, previous.createdAt);
  if ('sourceType' in previous && 'sourceType' in input) {
    requireCondition(previous.listenScope.systemKey === input.listenScope.systemKey && previous.listenScope.namespaceKey === input.listenScope.namespaceKey && previous.ingestionMode === input.ingestionMode, '来源系统、空间或接入模式变化时，请新建信号源。');
  } else if ('subscriberRef' in previous && 'subscriberRef' in input) {
    requireCondition(canonical(previous.subscriberRef) === canonical(input.subscriberRef) && previous.targetRef === input.targetRef, '订阅主体或业务目标变化时，请新建订阅。');
  }
  return { ...previous, ...input } as ConfigurationRecord;
}
function changedStatus(command: ConfigurationCommand, record: ConfigurationRecord, catalog: ConfigurationCatalog, registry: SignalRegistry): ConfigurationRecord {
  const transition = `${record.status}:${command.action}`;
  const sourceTransitions: Record<string, SignalSource['status']> = { 'draft:enable': 'enabled', 'disabled:enable': 'enabled', 'enabled:disable': 'disabled', 'draft:archive': 'archived', 'disabled:archive': 'archived' };
  const subscriptionTransitions: Record<string, StandingSubscription['status']> = { 'draft:enable': 'active', 'paused:enable': 'active', 'active:pause': 'paused', 'draft:end': 'ended', 'active:end': 'ended', 'paused:end': 'ended' };
  const status = 'sourceType' in record ? sourceTransitions[transition] : subscriptionTransitions[transition];
  if (!status) throw new ConfigurationError(409, 'INVALID_TRANSITION', '当前状态不允许该操作，请重新读取配置。');
  if (command.action === 'enable') {
    const issues = activationIssues(record, catalog, registry);
    if (issues.length) throw new ConfigurationError(409, 'DEPENDENCY_NOT_READY', issues.join('；'));
    if ('expiresAt' in record && record.expiresAt !== null && record.expiresAt <= Date.now()) throw new ConfigurationError(409, 'SUBSCRIPTION_EXPIRED', '订阅已超过有效期，请新建订阅。');
  }
  if (command.action === 'end') {
    requireCondition(typeof command.reason === 'string' && command.reason.trim().length > 0 && command.reason.length <= 500, '终止订阅必须填写原因，最多 500 个字符。');
    return { ...record, status, terminationReason: command.reason.trim() } as StandingSubscription;
  }
  return { ...record, status } as ConfigurationRecord;
}
function applyCommand(database: DatabaseSync, command: ConfigurationCommand, catalog: ConfigurationCatalog, registry: SignalRegistry): ConfigurationResult {
  const now = Date.now();
  if (command.action === 'create') {
    const input = configuredInput(database, command.kind, command.input, catalog, now);
    const record = { ...input, id: randomUUID(), revision: 1, status: 'draft', ownerRef: catalog.currentActor, createdAt: now, updatedAt: now,
      ...(command.kind === 'subscriptions' ? { terminationReason: null } : {}) } as ConfigurationRecord;
    appendRevision(database, command.kind, record, catalog.currentActor);
    return { operationKey: command.operationKey, record };
  }
  const previous = revisions(database, command.kind, command.id!)[0];
  if (!previous) throw new ConfigurationError(404, 'CONFIGURATION_NOT_FOUND', '配置不存在，请重新读取。');
  if (previous.revision !== command.expectedRevision) throw new ConfigurationError(409, 'REVISION_CONFLICT', '配置已被其他操作修改。请关闭编辑并重新读取后再修改；本次输入已保留。');
  if (command.action === 'validate') {
    configuredInput(database, command.kind, previous, catalog, previous.createdAt);
    return { operationKey: command.operationKey, validation: { valid: true, issues: [], activationIssues: activationIssues(previous, catalog, registry) } };
  }
  const changed = command.action === 'update' ? updateConfiguration(database, command, previous, catalog) : changedStatus(command, previous, catalog, registry);
  const record = canonical(changed) === canonical(previous) ? previous : { ...changed, revision: previous.revision + 1, updatedAt: now };
  if (record !== previous) appendRevision(database, command.kind, record, catalog.currentActor);
  if (record !== previous && 'subscriberRef' in record) synchronizeSubscription(database, record);
  return { operationKey: command.operationKey, record };
}
function transactionCommand(database: DatabaseSync, command: ConfigurationCommand, catalog: ConfigurationCatalog, registry: SignalRegistry): ConfigurationResult {
  const hash = createHash('sha256').update(canonical({ command, actor: catalog.currentActor })).digest('hex');
  database.exec('BEGIN IMMEDIATE');
  try {
    const receipt = operations(database,'signal_config').get(command.operationKey);
    if (receipt && receipt.request_hash !== hash) throw new ConfigurationError(409, 'OPERATION_KEY_CONFLICT', '该操作标识已经用于其他请求。请核对原操作回执。');
    const result = receipt ? JSON.parse(receipt.result_json as string) as ConfigurationResult : applyCommand(database, command, catalog, registry);
    if (!receipt) operations(database,'signal_config').save(command.operationKey,hash,result);
    database.exec('COMMIT');
    return result;
  } catch (error) { database.exec('ROLLBACK'); throw error; }
}
export function signalConfigurationService(storage: V2Storage, registry = new SignalRegistry()) {
  const catalog = () => configurationCatalog(storage.readBootstrap().instanceId, registry);
  return {
    read(): SignalConfiguration {
      const directory = catalog();
      return storage.withDatabase(database => ({ version: 'v2', sources: currentRecords(database, 'sources') as SignalSource[], subscriptions: currentRecords(database, 'subscriptions') as StandingSubscription[], catalog: directory }));
    },
    history(kind: ConfigurationKind, id: string) {
      return storage.withDatabase(database => {
        const records = revisions(database, kind, id);
        if (!records.length) throw new ConfigurationError(404, 'CONFIGURATION_NOT_FOUND', '配置不存在。');
        return { revisions: records };
      });
    },
    operation(key: string) { return storage.withDatabase(database => operationResult(database, key)); },
    command(value: unknown) {
      const command = readCommand(value), directory = catalog();
      return storage.withDatabase(database => transactionCommand(database, command, directory, registry));
    },
  };
}
