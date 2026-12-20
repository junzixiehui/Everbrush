import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {signalRouted} from '../../../brush-infrastructure/events/record.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import type { ConsumerInspection, SignalConsumer, SignalInput } from '../ingress/contracts';
import type { SignalRegistry } from '../ingress/registry';
import { activeSubscription, processingEvent, readSignal, readSubscriptions } from '../../../brush-infrastructure/outadaptor/repository/signal/repository';
import { checkedJson, transaction } from '../ingress/validation';
import { matchesSubscription } from '../../triage/routing/matching';

const DELIVERY_LEASE_MS = 30000;
const DELIVERY_RETRY_MS = 2000;
const CONSUMER_TIMEOUT_MS = 5000;
const MAX_DELIVERY_ATTEMPTS = 5;
type DeliveryRow = Record<string, import('node:sqlite').SQLOutputValue>;
const activeAccepts = new Set<string>();
async function callConsumer(row: DeliveryRow, consumer: SignalConsumer, input: SignalInput | undefined): Promise<ConsumerInspection> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const operation = input ? consumer.accept(input) : consumer.inspect(row.delivery_key as string);
  const activeKey = `${row.target_ref}:${row.delivery_key}`;
  if (input) {
    activeAccepts.add(activeKey);
    void operation.finally(() => activeAccepts.delete(activeKey)).catch(() => {});
  }
  try {
    const result = await Promise.race([operation, new Promise<ConsumerInspection>(resolve => {
      timer = setTimeout(() => resolve({ outcome: 'unknown', reason: '受理响应超时，需要核对原调用。' }), CONSUMER_TIMEOUT_MS);
      timer.unref();
    })]);
    if (result.outcome === 'absent' && activeAccepts.has(activeKey)) return { outcome: 'unknown', reason: '原接收调用尚未收束。' };
    if (result.outcome === 'accepted') {
      const receipt = result.receipt;
      if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || receipt.targetRef !== row.target_ref || receipt.deliveryKey !== row.delivery_key) {
        return { outcome: 'unknown', reason: '消费端回执未绑定原目标和投递键。' };
      }
    }
    return result;
  } finally { if (timer) clearTimeout(timer); }
}
function claim(database: DatabaseSync): DeliveryRow | undefined {
  return transaction(database, () => {
    const now = Date.now();
    const row = database.prepare(`SELECT * FROM run_signal_delivery WHERE status IN ('pending','failed','unknown','delivering')
      AND due_at<=? AND (lease_until IS NULL OR lease_until<=?) ORDER BY created_at,id LIMIT 1`).get(now, now);
    if (!row) return;
    const token = randomUUID();
    const changed = database.prepare(`UPDATE run_signal_delivery SET lease_token=?,lease_until=? WHERE id=? AND revision=? AND (lease_until IS NULL OR lease_until<=?)`)
      .run(token, now + DELIVERY_LEASE_MS, row.id!, row.revision!, now);
    return changed.changes ? { ...row, lease_token: token } : undefined;
  });
}
function hold(database: DatabaseSync, row: DeliveryRow, reason: string) {
  database.prepare(`UPDATE run_signal_delivery SET status_reason=?,due_at=?,lease_token=NULL,lease_until=NULL WHERE id=? AND lease_token=?`)
    .run(reason, Date.now() + DELIVERY_RETRY_MS, row.id!, row.lease_token!);
}
function inputFor(database: DatabaseSync, row: DeliveryRow): SignalInput {
  return { deliveryKey: row.delivery_key as string, deliveryId: row.id as string, signal: readSignal(database, row.signal_id as string),
    subscriptionId: row.subscription_id as string, subscriptionRevision: Number(row.subscription_revision), targetRef: row.target_ref as string,
    purpose: 'assess', authorityRef: row.authority_ref as string };
}
function canDispatch(database: DatabaseSync, row: DeliveryRow, consumer: SignalConsumer): boolean {
  const subscription = readSubscriptions(database).find(entry => entry.id === row.subscription_id);
  if (!subscription || !activeSubscription(subscription) || subscription.targetRef !== row.target_ref
    || subscription.authorityRef !== row.authority_ref || subscription.subscriberRef.kind !== 'system') return false;
  if (!consumer.authorized(subscription.authorityRef, subscription.subscriberRef)) return false;
  return matchesSubscription(database, subscription, readSignal(database, row.signal_id as string));
}
function beginDispatch(database: DatabaseSync, row: DeliveryRow) {
  return transaction(database, () => {
    const changed = writeRows(database, database.prepare(`UPDATE run_signal_delivery SET status='delivering',revision=revision+1,attempts=attempts+1,status_reason=NULL WHERE id=? AND lease_token=? RETURNING *`), [row.id!, row.lease_token!], signalRouted);
    if (changed.changes) processingEvent(database, row.id as string, row.lease_token as string, 'dispatch_started');
    return !!changed.changes;
  });
}
function settle(database: DatabaseSync, row: DeliveryRow, result: ConsumerInspection, inspected: boolean) {
  transaction(database, () => {
    const accepted = result.outcome === 'accepted';
    if (accepted && result.receipt === null) throw new Error('Consumer returned no durable acceptance receipt');
    if (accepted) checkedJson(result.receipt);
    const absent = result.outcome === 'absent' && result.safeToRetry;
    const status = accepted ? 'accepted' : absent ? (inspected ? 'pending' : 'failed') : 'unknown';
    const reason = accepted ? null : absent ? '接收端确认本次输入未受理，可在当前资格允许时重新交付。' : '受理情况尚未查清，系统将查询原投递标识。';
    const changed = writeRows(database, database.prepare(`UPDATE run_signal_delivery SET status=?,revision=revision+1,status_reason=?,acceptance_json=?,accepted_at=?,
      lease_token=NULL,lease_until=NULL,due_at=? WHERE id=? AND lease_token=? RETURNING *`), [status, reason, accepted ? JSON.stringify(result.receipt) : null, accepted ? Date.now() : null, Date.now() + DELIVERY_RETRY_MS, row.id!, row.lease_token!], signalRouted);
    if (changed.changes) processingEvent(database, row.id as string, row.lease_token as string, inspected ? 'inspect' : 'response', { outcome: result.outcome, status });
  });
}
export async function deliverNext(storage: V2Storage, registry: SignalRegistry, stopped: () => boolean) {
  const row = storage.withDatabase(claim);
  if (!row) return false;
  const consumer = registry.consumer(row.target_ref as string);
  if (!consumer || !consumer.ready()) {
    storage.withDatabase(database => hold(database, row, '消费入口未接通或所需版本不可用，输入保留。'));
    return false;
  }
  const inspected = row.status === 'unknown' || row.status === 'delivering';
  if (!inspected && !storage.withDatabase(database => canDispatch(database, row, consumer))) {
    storage.withDatabase(database => hold(database, row, '订阅已暂停、授权失效或事实存在冲突，当前不派发。'));
    return false;
  }
  if (!inspected && Number(row.attempts) >= MAX_DELIVERY_ATTEMPTS) {
    storage.withDatabase(database => hold(database, row, '投递达到自动重试上限，保留失败与原输入，等待有权处理。'));
    return false;
  }
  let result: ConsumerInspection;
  try {
    if (inspected) result = await callConsumer(row, consumer, undefined);
    else {
      if (!storage.withDatabase(database => beginDispatch(database, row))) return false;
      result = await callConsumer(row, consumer, storage.withDatabase(database => inputFor(database, row)));
    }
  } catch { result = { outcome: 'unknown', reason: '消费端调用失败，必须查询原受理结果。' }; }
  if (!stopped()) storage.withDatabase(database => settle(database, row, result, inspected));
  return true;
}
