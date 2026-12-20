import type { DatabaseSync } from 'node:sqlite';
import type { SignalSource, StandingSubscription } from '../../../../../shared/signal-configuration';
import type { SignalDelivery, SignalFact } from '../../../../../shared/signals';
import { SignalError } from '../../../../brush-engine/signal/ingress/validation';

export function recordIngressDiagnostic(db:DatabaseSync,id:string,sourceId:string,signalId:string|null,code:string,message:string,now:number) {
  db.prepare(`INSERT INTO log_timeline(stream,type,subject_id,correlation_id,issue_signal_id,payload_json,occurred_at)
    VALUES('signal.ingress',?,?,?,?,json_object('revision',NULL,'item',NULL,'hash',NULL,'message',?),?)
    ON CONFLICT(stream,subject_id) WHERE stream IN ('signal.ingress','signal.poll') DO NOTHING`)
    .run(code,id,sourceId,signalId,message,now);
}

export function readSource(database: DatabaseSync, id: string): SignalSource {
  const row = database.prepare(`SELECT snapshot_json FROM (SELECT json_extract(snapshot_json,'$.source_id') AS source_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json,json_extract(snapshot_json,'$.changed_at') AS changed_at,json_extract(snapshot_json,'$.actor_ref') AS actor_ref FROM sys_object_version WHERE object_type='signal_source' AND object_id<>'system:connected@1') WHERE source_id=? ORDER BY revision DESC LIMIT 1`).get(id);
  if (!row) throw new SignalError(404, 'SOURCE_NOT_FOUND', '新版信号源不存在。');
  return JSON.parse(row.snapshot_json as string);
}
export function readSubscriptions(database: DatabaseSync): StandingSubscription[] {
  const rows = database.prepare(`SELECT r.subscription_id,r.snapshot_json FROM (SELECT json_extract(snapshot_json,'$.subscription_id') AS subscription_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json,json_extract(snapshot_json,'$.changed_at') AS changed_at,json_extract(snapshot_json,'$.actor_ref') AS actor_ref FROM sys_object_version WHERE object_type='subscription') r WHERE revision=(
    SELECT MAX(revision) FROM (SELECT json_extract(snapshot_json,'$.subscription_id') AS subscription_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json,json_extract(snapshot_json,'$.changed_at') AS changed_at,json_extract(snapshot_json,'$.actor_ref') AS actor_ref FROM sys_object_version WHERE object_type='subscription') h WHERE h.subscription_id=r.subscription_id)`).all();
  return rows.flatMap(row => {
    try {
      const subscription = JSON.parse(row.snapshot_json as string);
      if (subscription.kind !== 'standing') return [];
      if (!subscription.match || !['sourceIds', 'threadIds', 'subjectRefs', 'signalTypes', 'ingestionModes'].every(key => Array.isArray(subscription.match[key]))) throw new Error('Invalid subscription shape');
      return [subscription];
    } catch {
      database.prepare(`WITH input_row(stage,id,source_id,signal_id,code,message,occurred_at) AS (VALUES('ingress',?,?,?,?,?,?))
INSERT INTO log_timeline(stream,type,subject_id,correlation_id,issue_signal_id,payload_json,occurred_at)
 VALUES('signal.'||(SELECT stage FROM input_row),(SELECT code FROM input_row),(SELECT id FROM input_row),(SELECT source_id FROM input_row),(SELECT signal_id FROM input_row),
 json_object('revision',NULL,'item',NULL,'hash',NULL,'message',(SELECT message FROM input_row)),(SELECT occurred_at FROM input_row))`).run(`invalid-subscription:${row.subscription_id}`, `subscription:${row.subscription_id}`, null,
        'SUBSCRIPTION_INVALID', '该订阅结构无效，已停止匹配；其他有效订阅继续处理。', Date.now());
      return [];
    }
  });
}
export function signalFromRow(row: Record<string, unknown>): SignalFact {
  return { ...JSON.parse(row.snapshot_json as string), sequence: Number(row.sequence) };
}
export function readSignal(database: DatabaseSync, id: string): SignalFact {
  const row = database.prepare(`SELECT sequence,snapshot_json FROM (SELECT sequence,id,source_id,source_revision,dedup_key,event_identity,external_revision,content_hash,received_at,snapshot_json FROM run_signal WHERE source_revision IS NOT NULL) WHERE id=?`).get(id);
  if (!row) throw new SignalError(404, 'SIGNAL_NOT_FOUND', '新版信号不存在。');
  return signalFromRow(row);
}
export function deliveryFromRow(row: Record<string, unknown>): SignalDelivery {
  return { id: row.id as string, deliveryKey: row.delivery_key as string, signalId: row.signal_id as string,
    subscriptionId: row.subscription_id as string, subscriptionRevision: Number(row.subscription_revision),
    targetRef: row.target_ref as string, purpose: 'assess', status: row.status as SignalDelivery['status'], revision: Number(row.revision),
    statusReason: row.status_reason as string | null, acceptanceReceipt: row.acceptance_json ? JSON.parse(row.acceptance_json as string) : null,
    createdAt: Number(row.created_at), acceptedAt: row.accepted_at === null ? null : Number(row.accepted_at) };
}
export function activeSubscription(subscription: StandingSubscription, now = Date.now()) {
  return subscription.status === 'active' && subscription.effectiveFrom <= now && (subscription.expiresAt === null || subscription.expiresAt > now);
}
export function processingEvent(database: DatabaseSync, deliveryId: string, requestKey: string, phase: string, detail: unknown = {}) {
  database.prepare(`INSERT INTO log_timeline(stream,legacy_sequence,delivery_id,request_key,type,payload_json,occurred_at) VALUES('delivery',NULL,?,?,?,?,?)`)
    .run(deliveryId, requestKey, phase, JSON.stringify(detail), Date.now());
}
