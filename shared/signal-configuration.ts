export type ConfigurationKind = 'sources' | 'subscriptions';
export interface SubjectReference { kind: 'user' | 'system' | 'employee'; id: string; version?: string }
export interface SourceInput {
  name: string;
  sourceType: string;
  connectorRef: string;
  adapterRef: string;
  receiveMode: 'push' | 'poll' | 'manual' | 'import';
  ingestionMode: 'live' | 'replay';
  listenScope: { systemKey: string; namespaceKey: string; resourceType: string; resourceIds: string[]; eventTypes: string[] };
  credentialRef: string | null;
  collectionSkillRef: string | null;
  projectHints: string[];
}
export interface SignalSource extends SourceInput {
  id: string;
  revision: number;
  status: 'draft' | 'enabled' | 'disabled' | 'archived';
  ownerRef: SubjectReference;
  createdAt: number;
  updatedAt: number;
}
export interface SubscriptionInput {
  kind: 'standing';
  subscriberRef: SubjectReference;
  targetRef: string;
  deliveryPurpose: 'assess';
  match: { sourceIds: string[]; threadIds: string[]; subjectRefs: never[]; signalTypes: string[]; ingestionModes: ('live' | 'replay')[] };
  waitConditionRef: null;
  authorityRef: string;
  effectiveFrom: number | null;
  expiresAt: number | null;
  historyPolicy: { mode: 'none' | 'since'; sinceReceivedAt: number | null };
}
export interface StandingSubscription extends SubscriptionInput {
  id: string;
  revision: number;
  status: 'draft' | 'active' | 'paused' | 'ended' | 'expired';
  effectiveFrom: number;
  ownerRef: SubjectReference;
  terminationReason: string | null;
  createdAt: number;
  updatedAt: number;
}
export interface SourceIntegration {
  credentialMode?: 'none' | 'environment';
  id: string;
  label: string;
  sourceType: string;
  connectorRef: string;
  adapterRef: string;
  receiveModes: SourceInput['receiveMode'][];
  systemKey: string;
  namespaceKey: string;
  resourceType: string;
  resourceIds: string[];
  eventTypes: string[];
  ingestionReady: boolean;
  activationIssue: string;
}
export interface ProcessingTarget { ref: string; label: string; subscribers: SubjectReference[]; ready: boolean; activationIssue: string }
export interface ConfigurationCatalog {
  currentActor: SubjectReference;
  instanceId: string;
  integrations: SourceIntegration[];
  projects: { id: string; label: string }[];
  employees: { id: string; label: string }[];
  targets: ProcessingTarget[];
  authorities: { ref: string; label: string; subscriberRef: SubjectReference }[];
}
export interface SignalConfiguration {
  version: 'v2';
  sources: SignalSource[];
  subscriptions: StandingSubscription[];
  catalog: ConfigurationCatalog;
}
export type ConfigurationRecord = SignalSource | StandingSubscription;
export interface ConfigurationCommand {
  operationKey: string;
  kind: ConfigurationKind;
  action: 'create' | 'update' | 'validate' | 'enable' | 'disable' | 'archive' | 'pause' | 'end';
  id?: string;
  expectedRevision?: number;
  input?: SourceInput | SubscriptionInput;
  reason?: string;
}
export interface ConfigurationResult {
  operationKey: string;
  record?: ConfigurationRecord;
  validation?: { valid: boolean; issues: string[]; activationIssues: string[] };
}
