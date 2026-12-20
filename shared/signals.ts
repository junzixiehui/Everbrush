export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export interface SignalResource { systemKey: string; namespaceKey: string; kind: string; key: string; version?: string }
export interface SignalFact {
  id: string;
  sequence: number;
  sourceId: string;
  sourceRevision: number;
  ingressRef: { kind: 'manual' | 'push' | 'poll' | 'import'; principal: string; receiptId: string };
  ingestionMode: 'live' | 'replay';
  externalEventId: string | null;
  externalRevision: string | null;
  signalType: string;
  actorRef: SignalResource | null;
  occurredAt: number | null;
  receivedAt: number;
  conversationRef: SignalResource | null;
  subjectRefs: SignalResource[];
  content: { text: string | null; data: JsonValue; attachments: [] };
  rawPayloadRef: null;
  contentHash: string;
  schemaVersion: number;
  adapterRef: string;
  dedupKey: string | null;
  supersedesSignalId: string | null;
}
export interface SignalReceipt { receiptId: string; signalId: string; duplicate: boolean; receivedAt: number }
export type SignalDeliveryStatus = 'pending' | 'delivering' | 'accepted' | 'failed' | 'unknown' | 'cancelled';
export interface SignalDelivery {
  id: string; deliveryKey: string; signalId: string; subscriptionId: string; subscriptionRevision: number;
  targetRef: string; purpose: 'assess'; status: SignalDeliveryStatus; revision: number;
  statusReason: string | null; acceptanceReceipt: JsonValue; createdAt: number; acceptedAt: number | null;
}
export interface SignalDetail { signal: SignalFact; deliveries: SignalDelivery[]; diagnostics: { code: string; message: string }[] }
