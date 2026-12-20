import type { SignalSource, SourceIntegration } from '../../../../shared/signal-configuration';
import type { SignalConsumer, SignalIntegration } from './contracts';
import { SignalError, assertSignal } from './validation';
import { builtinIntegrations } from '../../../brush-infrastructure/outadaptor/signal/builtin';
import { localJsonFeedIntegration } from '../../../brush-infrastructure/outadaptor/signal/local-json-feed';

export class SignalRegistry {
  private integrations = new Map<string, SignalIntegration>();
  private consumers = new Map<string, SignalConsumer>();
  constructor(options: { inputDirectory?: string } = {}) {
    for (const integration of builtinIntegrations()) this.registerIntegration(integration);
    if (options.inputDirectory) this.registerIntegration(localJsonFeedIntegration(options.inputDirectory));
  }
  registerIntegration(integration: SignalIntegration) {
    const { connector, adapter } = integration;
    if (connector.manifest.hostContractVersion !== 1 || adapter.manifest.hostContractVersion !== 1) throw new SignalError(409, 'PLUGIN_INCOMPATIBLE', '信号插件宿主契约不兼容。');
    if (this.integrations.has(connector.manifest.id)) throw new SignalError(409, 'PLUGIN_DUPLICATE', '接入插件标识已注册。');
    for (const manifest of [connector.manifest, adapter.manifest]) {
      assertSignal(/^[a-z][a-z0-9:./_-]*@\d+$/.test(manifest.id) && /^\d+\.\d+\.\d+$/.test(manifest.implementationVersion), 'INVALID_PLUGIN_MANIFEST', '插件必须提供稳定标识、实现版本和宿主契约版本。');
    }
    const descriptor = integration.descriptor('registration-check');
    assertSignal(descriptor.connectorRef === connector.manifest.id && descriptor.adapterRef === adapter.manifest.id
      && descriptor.receiveModes.includes(connector.mode) && descriptor.eventTypes.every(type => adapter.signalTypes.includes(type)), 'PLUGIN_DESCRIPTOR_MISMATCH', '插件目录与实际执行能力不一致。');
    assertSignal(connector.mode !== 'poll' || typeof connector.readPage === 'function', 'PLUGIN_CONTRACT_MISSING', '轮询插件必须实现分页面读取接口。');
    this.integrations.set(connector.manifest.id, Object.freeze({ ...integration,
      connector: Object.freeze({ ...connector, manifest: Object.freeze({ ...connector.manifest }) }),
      adapter: Object.freeze({ ...adapter, signalTypes: Object.freeze([...adapter.signalTypes]), manifest: Object.freeze({ ...adapter.manifest }) }) }));
  }
  integration(source: SignalSource): SignalIntegration {
    const integration = this.integrations.get(source.connectorRef);
    if (!integration || integration.adapter.manifest.id !== source.adapterRef || integration.connector.mode !== source.receiveMode) {
      throw new SignalError(409, 'PLUGIN_UNAVAILABLE', '来源需要的接入或标准化插件版本未安装。');
    }
    return integration;
  }
  catalog(instanceId: string): SourceIntegration[] {
    return [...this.integrations.values()].map(integration => integration.descriptor(instanceId));
  }
  registerConsumer(consumer: SignalConsumer) {
    if (consumer.manifest.hostContractVersion !== 1) throw new SignalError(409, 'PLUGIN_INCOMPATIBLE', '消费端宿主契约不兼容。');
    if (this.consumers.has(consumer.targetRef)) throw new SignalError(409, 'PLUGIN_DUPLICATE', '消费入口标识已注册。');
    this.consumers.set(consumer.targetRef, consumer);
  }
  consumer(reference: string) { return this.consumers.get(reference); }
  targets() { return [...this.consumers.values()]; }
  describe() {
    return { connectors: [...this.integrations.values()].map(({ connector, adapter }) => ({ connector: connector.manifest, adapter: adapter.manifest,
      mode: connector.mode, signalTypes: adapter.signalTypes })), consumers: this.targets().map(consumer => ({ manifest: consumer.manifest, targetRef: consumer.targetRef, available: consumer.ready() })) };
  }
}
