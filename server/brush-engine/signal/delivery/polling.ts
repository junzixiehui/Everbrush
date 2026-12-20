import { randomUUID } from 'node:crypto';
import type { SignalSource } from '../../../../shared/signal-configuration';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import type { SignalRegistry } from '../ingress/registry';
import type { SignalIngress } from '../ingress/ingress';
import { SignalError, assertSignal, checkedJson, digest, record, text, transaction } from '../ingress/validation';
import { readSource } from '../../../brush-infrastructure/outadaptor/repository/signal/repository';

export function pollSignals(storage: V2Storage, registry: SignalRegistry, ingress: SignalIngress) {
  const sources = storage.withDatabase(database => database.prepare(`SELECT r.snapshot_json FROM (SELECT json_extract(snapshot_json,'$.source_id') AS source_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json,json_extract(snapshot_json,'$.changed_at') AS changed_at,json_extract(snapshot_json,'$.actor_ref') AS actor_ref FROM sys_object_version WHERE object_type='signal_source' AND object_id<>'system:connected@1') r
    WHERE revision=(SELECT MAX(revision) FROM (SELECT json_extract(snapshot_json,'$.source_id') AS source_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json,json_extract(snapshot_json,'$.changed_at') AS changed_at,json_extract(snapshot_json,'$.actor_ref') AS actor_ref FROM sys_object_version WHERE object_type='signal_source' AND object_id<>'system:connected@1') h WHERE h.source_id=r.source_id)`).all());
  for (const row of sources) {
    let source: SignalSource | undefined;
    try {
      source = JSON.parse(row.snapshot_json as string);
      if (source?.status !== 'enabled' || source.receiveMode !== 'poll') continue;
      pollSource(storage, registry, ingress, source);
    } catch (error) {
      if (source?.id) ingress.diagnostic(source.id, null, error instanceof SignalError ? error.code : 'POLL_UNAVAILABLE', error instanceof SignalError ? error.message : '采集失败，游标未推进，请检查来源文件与组件。');
    }
  }
}
function pollSource(storage: V2Storage, registry: SignalRegistry, ingress: SignalIngress, source: SignalSource) {
  const connector = registry.integration(source).connector;
  const checkpoint = storage.withDatabase(database => database.prepare(`SELECT * FROM (SELECT consumer_id AS source_id,connector_ref,cursor_json,revision,updated_at FROM run_checkpoint WHERE consumer='connector') WHERE source_id=?`).get(source.id));
  if (checkpoint && checkpoint.connector_ref !== source.connectorRef) throw new SignalError(409, 'CONNECTOR_CURSOR_INCOMPATIBLE', '接入实现变化，不能自动续用原游标。');
  const page = connector.readPage!(source, checkpoint ? JSON.parse(checkpoint.cursor_json as string) : null);
  assertSignal(Array.isArray(page.items) && page.items.length <= 100, 'POLL_PAGE_TOO_LARGE', '轮询单页最多 100 项。');
  checkedJson(page.nextCursor);
  if (!page.items.length && checkpoint && digest(page.nextCursor) === digest(JSON.parse(checkpoint.cursor_json as string))) return;
  for (let index = 0; index < page.items.length; index++) {
    const item = page.items[index];
    const itemKey = `poll:${digest({ cursor: checkpoint?.cursor_json ?? null, index, item })}`;
    try {
      text(record(item).eventId, '轮询事件标识');
      ingress.receive(source.id, Buffer.from(JSON.stringify(item)), 'poll', undefined, itemKey);
    } catch (error) {
      if (!(error instanceof SignalError) || error.status === 409 || error.status === 503) throw error;
      storage.withDatabase(database => database.prepare(`WITH input_row(stage,id,source_id,source_revision,item_key,content_hash,code,message,occurred_at) AS (VALUES('poll',?,?,?,?,?,?,?,?))
INSERT OR IGNORE INTO log_timeline(stream,type,subject_id,correlation_id,issue_signal_id,payload_json,occurred_at)
 VALUES('signal.'||(SELECT stage FROM input_row),(SELECT code FROM input_row),(SELECT id FROM input_row),(SELECT source_id FROM input_row),NULL,
 json_object('revision',(SELECT source_revision FROM input_row),'item',(SELECT item_key FROM input_row),'hash',(SELECT content_hash FROM input_row),'message',(SELECT message FROM input_row)),(SELECT occurred_at FROM input_row))`)
        .run(randomUUID(), source.id, source.revision, itemKey, digest(item), error.code, error.message, Date.now()));
    }
  }
  storage.withDatabase(database => transaction(database, () => {
    const current = readSource(database, source.id);
    if (current.revision !== source.revision || current.status !== 'enabled') throw new SignalError(409, 'SOURCE_REVISION_CONFLICT', '采集期间来源发生变化，保留原游标。');
    const previous = database.prepare(`SELECT revision FROM (SELECT consumer_id AS source_id,connector_ref,cursor_json,revision,updated_at FROM run_checkpoint WHERE consumer='connector') WHERE source_id=?`).get(source.id);
    if (Number(previous?.revision ?? 0) !== Number(checkpoint?.revision ?? 0)) throw new SignalError(409, 'CURSOR_CONFLICT', '其他采集已更新游标，本轮不覆盖。');
    database.prepare(`INSERT OR REPLACE INTO run_checkpoint(consumer,consumer_id,connector_ref,cursor_json,revision,updated_at) VALUES('connector',?,?,?,coalesce(?,1),?)`)
      .run(source.id, source.connectorRef, JSON.stringify(page.nextCursor), Number(previous?.revision ?? 0)+1, Date.now());
  }));
}
