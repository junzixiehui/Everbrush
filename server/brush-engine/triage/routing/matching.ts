import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {signalRouted} from '../../../brush-infrastructure/events/record.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { StandingSubscription } from '../../../../shared/signal-configuration';
import type { SignalFact } from '../../../../shared/signals';
import { activeSubscription, readSubscriptions, signalFromRow } from '../../../brush-infrastructure/outadaptor/repository/signal/repository';
import { digest, transaction } from '../../signal/ingress/validation';

const MATCH_BATCH_SIZE = 100;
export function synchronizeSubscription(database: DatabaseSync, subscription: StandingSubscription) {
  if (subscription.status !== 'active') return;
  const boundary = Number(database.prepare(`SELECT COALESCE(MAX(sequence),0) AS boundary FROM (SELECT sequence,id,source_id,source_revision,dedup_key,event_identity,external_revision,content_hash,received_at,snapshot_json FROM run_signal WHERE source_revision IS NOT NULL)`).get()!.boundary);
  const historyFrom = subscription.historyPolicy.mode === 'since' ? subscription.historyPolicy.sinceReceivedAt : null;
  database.prepare(`INSERT OR REPLACE INTO run_checkpoint(consumer,consumer_id,revision,position,history_from,boundary_sequence,updated_at) VALUES('subscriber',?,?,?,?,?,?)`)
    .run(subscription.id, subscription.revision, historyFrom === null ? boundary : 0, historyFrom, boundary, Date.now());
}
export function matchesSubscription(database: DatabaseSync, subscription: StandingSubscription, signal: SignalFact) {
  const match = subscription.match;
  if (!match.signalTypes.includes(signal.signalType) || !match.ingestionModes.includes(signal.ingestionMode)) return false;
  if (match.sourceIds.length && !match.sourceIds.includes(signal.sourceId)) return false;
  // This configuration slice currently exposes explicit source ranges only. Do not silently ignore future unsupported dimensions.
  if (match.threadIds.length || match.subjectRefs.length || !match.sourceIds.length) return false;
  return !database.prepare(`SELECT 1 FROM (SELECT id,source_id,signal_id,code,message,occurred_at FROM (SELECT substr(stream,8) AS stage,subject_id AS id,correlation_id AS source_id, issue_signal_id AS signal_id,json_extract(payload_json,'$.revision') AS source_revision,json_extract(payload_json,'$.item') AS item_key, json_extract(payload_json,'$.hash') AS content_hash,type AS code,json_extract(payload_json,'$.message') AS message,occurred_at FROM log_timeline WHERE stream IN ('signal.ingress','signal.poll')) WHERE stage='ingress') WHERE signal_id=? AND code='EVENT_IDENTITY_CONFLICT' LIMIT 1`).get(signal.id);
}
function registerDelivery(database: DatabaseSync, subscription: StandingSubscription, signal: SignalFact) {
  const key = digest({ subscriptionId: subscription.id, signalId: signal.id, target: subscription.targetRef, purpose: subscription.deliveryPurpose });
  writeRows(database, database.prepare(`INSERT OR IGNORE INTO run_signal_delivery(id,delivery_key,signal_id,subscription_id,subscription_revision,target_ref,purpose,authority_ref,status,due_at,created_at)
    VALUES (?,?,?,?,?,?,?,?,'pending',?,?) RETURNING *`), [randomUUID(), key, signal.id, subscription.id, subscription.revision, subscription.targetRef, subscription.deliveryPurpose, subscription.authorityRef, Date.now(), Date.now()], signalRouted);
}
export function matchSignals(database: DatabaseSync) {
  return transaction(database, () => {
    let processed = 0;
    for (const subscription of readSubscriptions(database)) {
      if (!activeSubscription(subscription)) continue;
      let checkpoint = database.prepare(`SELECT * FROM (SELECT consumer_id AS subscription_id,revision,position AS cursor_sequence,history_from,boundary_sequence,updated_at FROM run_checkpoint WHERE consumer='subscriber') WHERE subscription_id=?`).get(subscription.id);
      if (!checkpoint || checkpoint.revision !== subscription.revision) {
        synchronizeSubscription(database, subscription);
        checkpoint = database.prepare(`SELECT * FROM (SELECT consumer_id AS subscription_id,revision,position AS cursor_sequence,history_from,boundary_sequence,updated_at FROM run_checkpoint WHERE consumer='subscriber') WHERE subscription_id=?`).get(subscription.id)!;
      }
      const rows = database.prepare(`SELECT sequence,snapshot_json FROM (SELECT sequence,id,source_id,source_revision,dedup_key,event_identity,external_revision,content_hash,received_at,snapshot_json FROM run_signal WHERE source_revision IS NOT NULL) WHERE sequence>? ORDER BY sequence LIMIT ?`).all(checkpoint.cursor_sequence!, MATCH_BATCH_SIZE);
      for (const row of rows) {
        const signal = signalFromRow(row);
        if ((checkpoint.history_from === null || signal.receivedAt >= Number(checkpoint.history_from)) && matchesSubscription(database, subscription, signal)) registerDelivery(database, subscription, signal);
      }
      if (rows.length) database.prepare(`UPDATE run_checkpoint SET position=?,updated_at=? WHERE consumer='subscriber' AND  consumer_id=? AND revision=?`)
        .run(rows.at(-1)!.sequence!, Date.now(), subscription.id, subscription.revision);
      processed += rows.length;
    }
    database.prepare("UPDATE run_signal SET match_sequence=NULL WHERE match_sequence IS NOT NULL").run();
    return processed;
  });
}
