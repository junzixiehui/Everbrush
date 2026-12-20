import { createHash, randomUUID } from 'node:crypto';


export const hashText = value => createHash('sha256').update(value).digest('hex');
const SECRET_KEY = /authorization|password|secret|api.?key|access.?token|refresh.?token|cookie/i;
const MAX_PAYLOAD_BYTES = 65536;
export function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) =>
    [key, SECRET_KEY.test(key) ? '[REDACTED]' : redact(child)]));
  if (typeof value !== 'string') return value;
  return value.replace(/Bearer\s+[A-Za-z0-9._~+/-]+/gi, 'Bearer [REDACTED]')
    .replace(/(--(?:client-secret|password|secret|api-key|access-token|refresh-token)(?:\s*=\s*|\s+)["']?)[^\s"';]+/gi, '$1[REDACTED]')
    .replace(/((?:password|secret|api[_-]?key|access[_-]?token)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]');
}
export function savePayload(database, value, maxBytes = MAX_PAYLOAD_BYTES) {
  const content = JSON.stringify(redact(value));
  if (Buffer.byteLength(content) > maxBytes) throw new Error('日志正文超过 64KiB，需缩小证据快照后重新诊断');
  const id = randomUUID();
  database.prepare("INSERT INTO log_payload VALUES (?,?,?,?,?,?)")
    .run(id, content, hashText(content), Buffer.byteLength(content), 1, Date.now());
  return id;
}
export function recordEvent(database, connectionId, invocationId, method, payload, channel = 'protocol') {
  // Failure transitions and their evidence may share an outer transaction.
  database.exec('SAVEPOINT record_event');
  try {
    const payloadId = savePayload(database, payload, Infinity);
    let itemId = null;
    if (invocationId && ['item/started', 'item/completed'].includes(method) && payload.item?.id) {
      itemId = `${invocationId}:${payload.item.id}`;
    }
    const receipt = database.prepare(`INSERT INTO log_execution(connection_id,invocation_id,item_id,channel,event_type,payload_id,received_at)
      VALUES (?,?,?,?,?,?,?)`).run(connectionId, invocationId, itemId, channel, method, payloadId, Date.now());
    if (itemId) {
      const now=Date.now(), done=method==='item/completed';
      database.prepare(`UPDATE log_execution SET codex_item_id=?,item_kind=?,item_status=?,
        item_started_at=coalesce((SELECT item_started_at FROM log_execution WHERE item_id=? AND sequence<? ORDER BY sequence DESC LIMIT 1),?),
        item_finished_at=? WHERE sequence=?`)
        .run(payload.item.id,payload.item.type,done?'completed':'started',itemId,receipt.lastInsertRowid,now,done?now:null,receipt.lastInsertRowid);
    }
    if (invocationId && method === 'thread/tokenUsage/updated') {
      const usage = payload.tokenUsage?.total;
      if (usage) database.prepare(`INSERT INTO log_model_usage VALUES (?,NULL,?,?,?,?,?,?) ON CONFLICT(invocation_id)
        DO UPDATE SET input_tokens=excluded.input_tokens,output_tokens=excluded.output_tokens,cached_input_tokens=excluded.cached_input_tokens,
        source_event_sequence=excluded.source_event_sequence,recorded_at=excluded.recorded_at`)
        .run(invocationId, usage.inputTokens ?? null, usage.outputTokens ?? null, usage.cachedInputTokens ?? null,
          'thread', Number(receipt.lastInsertRowid), Date.now());
    }
    database.exec('RELEASE record_event');
  } catch (error) { database.exec('ROLLBACK TO record_event; RELEASE record_event'); throw error; }
}
