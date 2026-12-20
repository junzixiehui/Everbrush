import type { DatabaseSync } from 'node:sqlite';
import type { V2Storage } from '../persistence/sqlite/storage';
import { transaction } from '../persistence/sqlite/transaction';

export interface DomainEvent {
  sequence: number;
  type: string;
  version: number;
  subject_id: string;
  correlation_id: string;
  payload_json: string;
  occurred_at: number;
}

export interface EventSubscriber {
  id: string;
  types: readonly string[];
  consume(database: DatabaseSync, event: DomainEvent): void;
}

export function drainEvents(storage: V2Storage, subscriber: EventSubscriber) {
  if (!subscriber.types.length) return 0;
  return storage.withDatabase(database => transaction(database, () => {
    const cursor = database.prepare("SELECT position FROM run_checkpoint WHERE consumer='event' AND consumer_id=?").get(subscriber.id)?.position ?? 0;
    // 取处理前的上界，避免跳过本轮订阅者自己产生的后续事件。
    const through=Number(database.prepare("SELECT coalesce(max(sequence),0) AS n FROM log_timeline WHERE stream='domain'").get()?.n);
    if (through<=Number(cursor)) return 0;
    const types = subscriber.types.map(() => '?').join(',');
    const events = database.prepare(`SELECT sequence,type,version,subject_id,correlation_id,payload_json,occurred_at
      FROM log_timeline WHERE stream='domain' AND sequence>? AND type IN (${types}) ORDER BY sequence LIMIT 100`)
      .all(cursor, ...subscriber.types) as unknown as DomainEvent[];
    for (const event of events) {
      const result:unknown=subscriber.consume(database,event);
      if (result instanceof Promise) {
        result.catch(()=>{});
        throw Error('订阅者必须在事务内同步处理，耗时任务请入队。');
      }
    }
    const position=events.length===100 ? events[99].sequence : through;
    database.prepare(`INSERT INTO run_checkpoint(consumer,consumer_id,position) VALUES ('event',?,?)
      ON CONFLICT(consumer,consumer_id) DO UPDATE SET position=excluded.position`).run(subscriber.id, position);
    return events.length;
  }));
}

export function startEventListener(storage: V2Storage, subscribers: readonly EventSubscriber[]) {
  const tick = () => {
    for (const subscriber of subscribers) {
      try { drainEvents(storage, subscriber); }
      catch { process.stderr.write(JSON.stringify({ event: 'v2.event_subscriber.failed', subscriber: subscriber.id }) + '\n'); }
    }
  };
  tick();
  const timer = setInterval(tick, 500);
  timer.unref();
  return () => clearInterval(timer);
}
