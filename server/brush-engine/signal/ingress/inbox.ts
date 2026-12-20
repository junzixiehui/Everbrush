import type { JsonValue } from '../../../../shared/signals';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import type { ConsumerInspection, SignalConsumer, SignalInboxHandler, SignalInput } from './contracts';
import { SignalError, checkedJson, digest, transaction } from './validation';

/** Infrastructure for a real downstream module. No default/no-op handler or built-in assessment target is registered. */
export class DurableSignalInbox {
  constructor(private storage: V2Storage, readonly targetRef: string, private handler: SignalInboxHandler) {}
  accept(input: SignalInput): ConsumerInspection {
    if (input.targetRef !== this.targetRef) throw new SignalError(409, 'TARGET_MISMATCH', '输入与持久接收入口不匹配。');
    return this.storage.withDatabase(database => transaction(database, () => {
      const previous = database.prepare(`SELECT request_hash,receipt_json FROM (SELECT target_ref,delivery_key,inbox_hash AS request_hash,inbox_input AS input_json, inbox_receipt AS receipt_json,inbox_at AS accepted_at FROM run_signal_delivery WHERE inbox_hash IS NOT NULL) WHERE target_ref=? AND delivery_key=?`).get(this.targetRef, input.deliveryKey);
      const hash = digest(input);
      if (previous) {
        if (previous.request_hash !== hash) throw new SignalError(409, 'DELIVERY_KEY_CONFLICT', '同一投递标识携带不同输入。');
        return { outcome: 'accepted', receipt: JSON.parse(previous.receipt_json as string) };
      }
      const processing = checkedJson(this.handler.enqueue(database, input));
      if (processing === null) throw new SignalError(409, 'PROCESSING_INTENT_REQUIRED', '接收方必须登记可追踪的真实处理意图。');
      const receipt: JsonValue = { targetRef: this.targetRef, deliveryKey: input.deliveryKey, acceptedAt: Date.now(), processing };
      database.prepare(`WITH input_row(target_ref,delivery_key,request_hash,input_json,receipt_json,accepted_at) AS (VALUES (?,?,?,?,?,?))
UPDATE run_signal_delivery SET inbox_hash=(SELECT request_hash FROM input_row),inbox_input=(SELECT input_json FROM input_row),inbox_receipt=(SELECT receipt_json FROM input_row),inbox_at=(SELECT accepted_at FROM input_row)
 WHERE delivery_key=(SELECT delivery_key FROM input_row) AND target_ref=(SELECT target_ref FROM input_row) AND inbox_hash IS NULL
 AND (SELECT request_hash FROM input_row) IS NOT NULL AND (SELECT input_json FROM input_row) IS NOT NULL AND (SELECT receipt_json FROM input_row) IS NOT NULL AND (SELECT accepted_at FROM input_row) IS NOT NULL`).run(this.targetRef, input.deliveryKey, hash, JSON.stringify(input), JSON.stringify(receipt), Date.now());
      return { outcome: 'accepted', receipt };
    }));
  }
  inspect(deliveryKey: string): ConsumerInspection {
    return this.storage.withDatabase(database => {
      const row = database.prepare(`SELECT receipt_json FROM (SELECT target_ref,delivery_key,inbox_hash AS request_hash,inbox_input AS input_json, inbox_receipt AS receipt_json,inbox_at AS accepted_at FROM run_signal_delivery WHERE inbox_hash IS NOT NULL) WHERE target_ref=? AND delivery_key=?`).get(this.targetRef, deliveryKey);
      return row ? { outcome: 'accepted', receipt: JSON.parse(row.receipt_json as string) } : { outcome: 'absent', safeToRetry: true };
    });
  }
  consumer(options: Pick<SignalConsumer, 'label' | 'authorityRefs' | 'authorized' | 'ready'>): SignalConsumer {
    return { ...options, manifest: { id: this.targetRef, implementationVersion: '1.0.0', hostContractVersion: 1 }, targetRef: this.targetRef,
      accept: async input => this.accept(input), inspect: async key => this.inspect(key) };
  }
}
