import { localProfile } from '../../../../shared/navigation.js';
import type { ConfigurationCatalog } from '../../../../shared/signal-configuration';
import { SignalRegistry } from '../../../brush-engine/signal/ingress/registry';

// This is a configuration contract, not a running receiver or a legacy connector alias.
export function configurationCatalog(instanceId: string, registry = new SignalRegistry()): ConfigurationCatalog {
  const subscriber = { kind: 'system' as const, id: instanceId };
  return {
    currentActor: { kind: 'user', id: localProfile.mis }, instanceId,
    integrations: registry.catalog(instanceId),
    projects: [], employees: [],
    targets: registry.targets().map(consumer => ({ ref: consumer.targetRef, label: consumer.label, subscribers: [subscriber], ready: consumer.ready(), activationIssue: '消费处理模块尚未就绪。' })),
    authorities: registry.targets().flatMap(consumer => consumer.authorityRefs.filter(ref => consumer.authorized(ref, subscriber))
      .map(ref => ({ ref, label: consumer.label + '接收资格', subscriberRef: subscriber }))),
  };
}
