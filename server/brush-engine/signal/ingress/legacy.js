import { createHash, randomUUID } from 'node:crypto';
import { inboxSource } from './todo-source.js';

import {connectedFact,saveSignalFact} from '../../../brush-infrastructure/persistence/signal-fact.js';

function boundedText(value, maximum) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maximum;
}

function safeLink(link) {
  if (!boundedText(link, 2048)) return false;
  try {
    const url = new URL(link);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function validateSignal(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const limits = { messageId: 256, sender: 256, content: 32000 };
  if (!Object.entries(limits).every(([key, limit]) => boundedText(payload[key], limit))) return false;
  if (payload.title !== undefined && (!boundedText(payload.title, 120) || /[\r\n]/.test(payload.title))) return false;
  if (payload.sourceId !== undefined && !boundedText(payload.sourceId, 256)) return false;
  if (payload.sourceId === inboxSource && (payload.schemaVersion !== 1 || payload.triggerType !== 'custom'
    || typeof payload.externalSourceId !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(payload.externalSourceId)
    || !payload.messageId.startsWith(payload.externalSourceId + ':')
    || !payload.messageId.slice(payload.externalSourceId.length + 1).trim())) return false;
  if (payload.schemaVersion === undefined) {
    return payload.sourceId !== undefined && !['triggerType', 'externalSourceId', 'taskId', 'links'].some(key => key in payload);
  }
  return payload.schemaVersion === 1 && ['subscription', 'custom', 'manual'].includes(payload.triggerType)
    && (payload.triggerType !== 'manual' || (payload.sourceId === undefined && payload.externalSourceId === undefined))
    && (payload.externalSourceId === undefined ? payload.sourceId === undefined : boundedText(payload.externalSourceId, 200))
    && boundedText(payload.taskId, 256)
    && Array.isArray(payload.links) && payload.links.length <= 12 && payload.links.every(safeLink);
}

export function writeSignal(database, payload, options = {}) {
  const message = { sourceId: payload.sourceId, messageId: payload.messageId,
    sender: payload.sender, content: payload.content, ...(payload.documentId ? { documentId: payload.documentId } : {}) };
  const sourceDetails = payload.schemaVersion === 1 ? { schemaVersion: 1, triggerType: payload.triggerType,
    externalSourceId: payload.externalSourceId, links: [...new Set(payload.links)].sort(),
    ...(payload.replyToMessageId ? { replyToMessageId: payload.replyToMessageId } : {}) } : {};
  const hash = createHash('sha256').update(JSON.stringify({ ...message, ...sourceDetails })).digest('hex');
  const content = JSON.stringify({ ...message, title: payload.title?.trim(),
    ...(payload.schemaVersion === 1 ? { ...sourceDetails, taskId: payload.taskId,
      reportedExternalSourceId: payload.reportedExternalSourceId } : {}) });
    const sourceId = payload.sourceId ?? null;
    if (sourceId !== null && !database.prepare("SELECT 1 FROM cfg_signal_source WHERE id=? AND enabled=1").get(sourceId)) {
      throw new Error('SOURCE_NOT_REGISTERED');
    }
    const existing = sourceId === inboxSource || options.deduplicateById
      ? database.prepare(`SELECT id FROM (SELECT sequence AS rowid,id,routed_source AS source_id,external_event_id,content_hash,payload_ref,received_at,status FROM run_signal WHERE external_event_id IS NOT NULL) WHERE source_id=? AND external_event_id=?`).get(sourceId, payload.messageId)
      : database.prepare(`SELECT id FROM (SELECT sequence AS rowid,id,routed_source AS source_id,external_event_id,content_hash,payload_ref,received_at,status FROM run_signal WHERE external_event_id IS NOT NULL) WHERE source_id IS ? AND external_event_id=? AND content_hash=?`).get(sourceId, payload.messageId, hash);
    if (existing) return { signalId: existing.id, duplicate: true };
    const id = randomUUID();
    const now = Date.now();
    {
      const row={id,source_id:sourceId,external_event_id:payload.messageId,content_hash:hash,received_at:now,payload_ref:'sqlite:signal_contents/'+id};
      const fact=connectedFact(row,JSON.parse(content));
      saveSignalFact(database,fact,fact.dedupKey,row);
      database.prepare(`WITH input_row(id,source_id,submission_key,request_hash,result_json,created_at) AS (VALUES (?,?,?,?,?,?))
INSERT INTO run_operation(domain,operation_key,request_hash,result_json,created_at,receipt_id)
   VALUES('signal_ingress',json_array((SELECT source_id FROM input_row),(SELECT submission_key FROM input_row)),(SELECT request_hash FROM input_row),(SELECT result_json FROM input_row),(SELECT created_at FROM input_row),(SELECT id FROM input_row))`).run(id,fact.sourceId,id,hash,
        JSON.stringify({receiptId:id,signalId:id,duplicate:false,receivedAt:now}),now);
    }
    database.prepare("INSERT INTO log_audit(actor,action,target_kind,target_id,detail_json,occurred_at) VALUES (?,?,?,?,?,?)")
      .run(payload.triggerType === 'manual' ? options.actor ?? 'local-user' : sourceId ?? options.actor ?? 'webhook', 'signal.receive', 'signal', id, '{}', now);
    return { signalId: id, duplicate: false };
}

export function receiveSignal(database, payload, onReceived, options = {}) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const receipt = writeSignal(database, payload, options);
    if (!receipt.duplicate) onReceived?.(receipt.signalId);
    database.exec('COMMIT');
    return receipt;
  } catch (error) { database.exec('ROLLBACK'); throw error; }
}
