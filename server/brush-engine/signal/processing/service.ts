import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import type { SignalDetail } from '../../../../shared/signals';
import { localProfile } from '../../../../shared/navigation.js';
import type { IngressContext } from '../ingress/contracts';
import { SignalRegistry } from '../ingress/registry';
import { SignalIngress } from '../ingress/ingress';
import { matchSignals } from '../../triage/routing/matching';
import { deliverNext } from '../delivery/delivery';
import { deliveryFromRow, readSignal, signalFromRow } from '../../../brush-infrastructure/outadaptor/repository/signal/repository';
import { SignalError } from '../ingress/validation';
import { pollSignals } from '../delivery/polling';

const TICK_MS = 1000;
export function environmentSecret(reference: string) {
  if (!/^env:AI_WORK_OS_SIGNAL_[A-Z][A-Z0-9_]{0,80}$/.test(reference)) return undefined;
  return process.env[reference.slice(4)];
}
export class SignalService {
  readonly ingress: SignalIngress;
  private timer?: ReturnType<typeof setInterval>;
  private ticking?: Promise<void>;
  private stopped = false;
  constructor(readonly storage: V2Storage, readonly registry = new SignalRegistry(), readonly secret: IngressContext['secret'] = environmentSecret) {
    this.ingress = new SignalIngress(storage, registry, { actor: localProfile.mis, secret });
  }
  list(after = 0, limit = 50, before?: number) {
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new SignalError(400, 'INVALID_PAGINATION', '分页游标无效，单页最多 100 条。');
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 0 || after !== 0)) throw new SignalError(400, 'INVALID_PAGINATION', '不能混用前后分页游标。');
    return this.storage.withDatabase(database => {
      const rows = before === undefined ? database.prepare(`SELECT sequence,snapshot_json FROM (SELECT sequence,id,source_id,source_revision,dedup_key,event_identity,external_revision,content_hash,received_at,snapshot_json FROM run_signal WHERE source_revision IS NOT NULL) WHERE sequence>? ORDER BY sequence LIMIT ?`).all(after, limit)
        : database.prepare(`SELECT sequence,snapshot_json FROM (SELECT sequence,id,source_id,source_revision,dedup_key,event_identity,external_revision,content_hash,received_at,snapshot_json FROM run_signal WHERE source_revision IS NOT NULL) WHERE sequence<? ORDER BY sequence DESC LIMIT ?`).all(before || Number.MAX_SAFE_INTEGER, limit);
      const signals = rows.map(signalFromRow);
      return { version: 'v2' as const, signals, nextCursor: signals.at(-1)?.sequence ?? after };
    });
  }
  detail(id: string): SignalDetail {
    return this.storage.withDatabase(database => ({ signal: readSignal(database, id),
      deliveries: database.prepare("SELECT * FROM run_signal_delivery WHERE signal_id=? ORDER BY created_at,id").all(id).map(deliveryFromRow),
      diagnostics: database.prepare(`SELECT code,message FROM (SELECT id,source_id,signal_id,code,message,occurred_at FROM (SELECT substr(stream,8) AS stage,subject_id AS id,correlation_id AS source_id, issue_signal_id AS signal_id,json_extract(payload_json,'$.revision') AS source_revision,json_extract(payload_json,'$.item') AS item_key, json_extract(payload_json,'$.hash') AS content_hash,type AS code,json_extract(payload_json,'$.message') AS message,occurred_at FROM log_timeline WHERE stream IN ('signal.ingress','signal.poll')) WHERE stage='ingress') WHERE signal_id=? ORDER BY occurred_at,id`).all(id) as SignalDetail['diagnostics'] }));
  }
  receipt(id: string) {
    return this.storage.withDatabase(database => {
      const row = database.prepare(`SELECT result_json FROM (SELECT receipt_id AS id,json_extract(operation_key,'$[0]') AS source_id, json_extract(operation_key,'$[1]') AS submission_key,request_hash,result_json,created_at FROM run_operation WHERE domain='signal_ingress') WHERE id=?`).get(id);
      if (!row) throw new SignalError(404, 'RECEIPT_NOT_FOUND', '接收回执不存在。');
      return JSON.parse(row.result_json as string);
    });
  }
  diagnostics(sourceId: string) {
    return this.storage.withDatabase(database => database.prepare(`SELECT id,source_id AS sourceId,signal_id AS signalId,code,message,occurred_at AS occurredAt FROM (SELECT id,source_id,signal_id,code,message,occurred_at FROM (SELECT substr(stream,8) AS stage,subject_id AS id,correlation_id AS source_id, issue_signal_id AS signal_id,json_extract(payload_json,'$.revision') AS source_revision,json_extract(payload_json,'$.item') AS item_key, json_extract(payload_json,'$.hash') AS content_hash,type AS code,json_extract(payload_json,'$.message') AS message,occurred_at FROM log_timeline WHERE stream IN ('signal.ingress','signal.poll')) WHERE stage='ingress') WHERE source_id=? ORDER BY occurred_at DESC LIMIT 100`).all(sourceId));
  }
  quarantine(sourceId: string) {
    return this.storage.withDatabase(database => database.prepare(`SELECT id,source_id AS sourceId,item_key AS itemKey,code,reason,created_at AS createdAt FROM (SELECT id,source_id,source_revision,item_key,content_hash,code,message AS reason,occurred_at AS created_at FROM (SELECT substr(stream,8) AS stage,subject_id AS id,correlation_id AS source_id, issue_signal_id AS signal_id,json_extract(payload_json,'$.revision') AS source_revision,json_extract(payload_json,'$.item') AS item_key, json_extract(payload_json,'$.hash') AS content_hash,type AS code,json_extract(payload_json,'$.message') AS message,occurred_at FROM log_timeline WHERE stream IN ('signal.ingress','signal.poll')) WHERE stage='poll') WHERE source_id=? ORDER BY created_at DESC LIMIT 100`).all(sourceId));
  }
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.ticking) return this.ticking;
    this.ticking = this.runTick().finally(() => { this.ticking = undefined; });
    return this.ticking;
  }
  private async runTick() {
    pollSignals(this.storage, this.registry, this.ingress);
    this.storage.withDatabase(matchSignals);
    for (let processed = 0; processed < 10 && !this.stopped; processed++) {
      if (!await deliverNext(this.storage, this.registry, () => this.stopped)) break;
    }
  }
  start() {
    this.stopped = false;
    this.timer ??= setInterval(() => { void this.tick().catch(error => {
      process.stderr.write(JSON.stringify({ event: 'v2.signals.tick.failed', errorType: error instanceof Error ? error.name : 'UnknownError' }) + '\n');
    }); }, TICK_MS);
    this.timer.unref();
  }
  stop() { this.stopped = true; if (this.timer) clearInterval(this.timer); this.timer = undefined; }
}
