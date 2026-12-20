import type { DatabaseSync } from 'node:sqlite';
import type { SignalSource, SourceIntegration, SubjectReference } from '../../../../shared/signal-configuration';
import type { JsonValue, SignalFact } from '../../../../shared/signals';

export interface PluginManifest { id: string; implementationVersion: string; hostContractVersion: 1 }
export interface IngressContext { actor: string; signature?: string; secret: (reference: string) => string | undefined }
export interface SignalDraft {
  externalEventId: string | null; externalRevision: string | null; signalType: string; schemaVersion: number;
  resourceId: string; occurredAt: number | null; actorRef: SignalFact['actorRef'];
  conversationRef: SignalFact['conversationRef']; subjectRefs: SignalFact['subjectRefs']; content: SignalFact['content'];
}
export interface SignalConnector {
  manifest: PluginManifest;
  mode: SignalSource['receiveMode'];
  authenticate(raw: Buffer, source: SignalSource, context: IngressContext): void;
  ready(source: SignalSource, context: Pick<IngressContext, 'secret'>): boolean;
  readPage?(source: SignalSource, cursor: JsonValue): { items: unknown[]; nextCursor: JsonValue; exhausted: boolean };
}
export interface SignalAdapter {
  manifest: PluginManifest;
  signalTypes: readonly string[];
  normalize(value: unknown, source: SignalSource, context: Pick<IngressContext, 'actor'>): SignalDraft;
}
export interface SignalIntegration {
  descriptor(instanceId: string): SourceIntegration;
  connector: SignalConnector;
  adapter: SignalAdapter;
}
export interface SignalInput {
  deliveryKey: string; deliveryId: string; signal: SignalFact; subscriptionId: string;
  subscriptionRevision: number; targetRef: string; purpose: 'assess'; authorityRef: string;
}
export type ConsumerInspection = { outcome: 'accepted'; receipt: JsonValue } | { outcome: 'absent'; safeToRetry: boolean } | { outcome: 'unknown'; reason: string };
export interface SignalConsumer {
  manifest: PluginManifest;
  targetRef: string;
  label: string;
  authorityRefs: readonly string[];
  /** Registration is allowed only for a real processing module with durable acceptance. */
  ready(): boolean;
  authorized(authorityRef: string, subscriber: SubjectReference): boolean;
  accept(input: SignalInput): Promise<ConsumerInspection>;
  inspect(deliveryKey: string): Promise<ConsumerInspection>;
}
export interface SignalInboxHandler {
  /** Must persist the module's processing intent inside this same synchronous transaction. */
  enqueue(database: DatabaseSync, input: SignalInput): JsonValue;
}
