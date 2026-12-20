import {referenceSource} from '../../common/connector/index';
import {emit} from '../../../brush-infrastructure/events/record.js';
import {saveSignalFact} from '../../../brush-infrastructure/persistence/signal-fact.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { SignalSource } from '../../../../shared/signal-configuration';
import type { SignalFact, SignalReceipt } from '../../../../shared/signals';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import type { IngressContext, SignalDraft } from './contracts';
import type { SignalRegistry } from './registry';
import { readSource, signalFromRow, recordIngressDiagnostic } from '../../../brush-infrastructure/outadaptor/repository/signal/repository';
import { SignalError, assertSignal, checkedJson, digest, record, text, transaction } from './validation';

const MAX_SIGNAL_BYTES = 65536;
export class SignalIngress {
  constructor(private storage: V2Storage, private registry: SignalRegistry, private context: IngressContext) {}
  receive(sourceId: string, raw: Buffer, mode: SignalSource['receiveMode'], signature?: string, submissionKey?: string): SignalReceipt {
    if (raw.length > MAX_SIGNAL_BYTES) throw new SignalError(413, 'BODY_TOO_LARGE', '信号正文不能超过 64KiB。');
    try {
      const source = this.storage.withDatabase(database => readSource(database, sourceId));
      this.checkSource(source, mode);
      const integration = this.registry.integration(source);
      integration.connector.authenticate(raw, source, { ...this.context, signature });
      let value: unknown;
      try { value = JSON.parse(raw.toString('utf8')); }
      catch { throw new SignalError(400, 'INVALID_JSON', '信号不是有效 JSON。'); }
      checkedJson(value);
      const draft = integration.adapter.normalize(value, source, this.context);
      assertSignal(integration.adapter.signalTypes.includes(draft.signalType), 'UNREGISTERED_SCHEMA', '适配器产生未登记的信号类型。');
      this.checkScope(source, draft);
      const instruction=draft.content.data;
      if (mode==='manual' && instruction && typeof instruction==='object' && !Array.isArray(instruction) && instruction.autoAssess===true) {
        assertSignal(source.ingestionMode==='live','INVALID_MODE','回放信号不能直接委托。');
        if (typeof instruction.evidenceUrl==='string') {
          try {referenceSource(instruction.evidenceUrl);}
          catch {throw new SignalError(422,'INVALID_REFERENCE','暂不支持该取证链接或查询范围，请核对后再提交。');}
        }
      }
      const requestHash = digest({ value, principal: mode === 'manual' ? this.context.actor : 'signed-source' });
      const key = submissionKey ?? (mode === 'manual' ? text(record(value).submissionKey, '提交标识') : draft.externalEventId ? `event:${digest({ value })}` : randomUUID());
      text(key, '接收请求键');
      return this.storage.withDatabase(database => transaction(database, () => this.persist(database, source, draft, key, requestHash)));
    } catch (error) {
      if (error instanceof SignalError) this.diagnostic(sourceId, null, error.code, error.message);
      throw error;
    }
  }
  private checkSource(source: SignalSource, mode: SignalSource['receiveMode']) {
    if (source.status !== 'enabled') throw new SignalError(409, 'SOURCE_DISABLED', '该来源尚未启用或已停用。');
    if (source.receiveMode !== mode) throw new SignalError(409, 'INGRESS_MODE_MISMATCH', '请求入口与来源接收方式不匹配。');
  }
  private checkScope(source: SignalSource, draft: SignalDraft) {
    assertSignal(source.listenScope.resourceIds.includes(draft.resourceId) && source.listenScope.eventTypes.includes(draft.signalType), 'SOURCE_SCOPE_MISMATCH', '信号不在来源允许的资源或事件范围内。');
    assertSignal(draft.schemaVersion === 1, 'UNSUPPORTED_SCHEMA', '当前标准化结构版本不受支持。');
    checkedJson(draft.content);
  }
  private persist(database: DatabaseSync, source: SignalSource, draft: SignalDraft, key: string, requestHash: string): SignalReceipt {
    const current = readSource(database, source.id);
    this.checkSource(current, source.receiveMode);
    if (current.revision !== source.revision) throw new SignalError(409, 'SOURCE_REVISION_CONFLICT', '接收期间来源配置已变化，请按当前配置重新提交。');
    const previous = database.prepare(`SELECT request_hash,result_json FROM (SELECT receipt_id AS id,json_extract(operation_key,'$[0]') AS source_id, json_extract(operation_key,'$[1]') AS submission_key,request_hash,result_json,created_at FROM run_operation WHERE domain='signal_ingress') WHERE source_id=? AND submission_key=?`).get(source.id, key);
    if (previous) {
      if (previous.request_hash !== requestHash) throw new SignalError(409, 'SUBMISSION_CONFLICT', '该提交标识已用于不同内容，请先查询原回执。');
      return JSON.parse(previous.result_json as string);
    }
    const contentHash = `sha256:${digest({ signalType: draft.signalType, schemaVersion: draft.schemaVersion, actorRef: draft.actorRef,
      occurredAt: draft.occurredAt, conversationRef: draft.conversationRef, subjectRefs: draft.subjectRefs, content: draft.content })}`;
    const identity = draft.externalEventId === null ? null : digest({ sourceId: source.id, system: source.listenScope.systemKey, namespace: source.listenScope.namespaceKey,
      mode: source.ingestionMode, kind: draft.signalType, externalKind: draft.content.data && typeof draft.content.data === 'object' && !Array.isArray(draft.content.data) ? draft.content.data.event ?? draft.signalType : draft.signalType, id: draft.externalEventId });
    const dedupKey = identity === null ? null : digest({ identity, revision: draft.externalRevision, contentHash });
    const existing = dedupKey === null ? undefined : database.prepare(`SELECT sequence,snapshot_json FROM (SELECT sequence,id,source_id,source_revision,dedup_key,event_identity,external_revision,content_hash,received_at,snapshot_json FROM run_signal WHERE source_revision IS NOT NULL) WHERE dedup_key=?`).get(dedupKey);
    const receiptId = randomUUID();
    const signal = existing ? signalFromRow(existing) : this.insertSignal(database, source, draft, { contentHash, identity, dedupKey, receiptId });
    const receipt = { receiptId, signalId: signal.id, duplicate: !!existing, receivedAt: signal.receivedAt };
    database.prepare(`WITH input_row(id,source_id,submission_key,request_hash,result_json,created_at) AS (VALUES (?,?,?,?,?,?))
INSERT INTO run_operation(domain,operation_key,request_hash,result_json,created_at,receipt_id)
   VALUES('signal_ingress',json_array((SELECT source_id FROM input_row),(SELECT submission_key FROM input_row)),(SELECT request_hash FROM input_row),(SELECT result_json FROM input_row),(SELECT created_at FROM input_row),(SELECT id FROM input_row))`).run(receiptId, source.id, key, requestHash, JSON.stringify(receipt), Date.now());
    return receipt;
  }
  private insertSignal(database: DatabaseSync, source: SignalSource, draft: SignalDraft, keys: { contentHash: string; identity: string | null; dedupKey: string | null; receiptId: string }): SignalFact {
    const signal: SignalFact = { id: randomUUID(), sequence: 0, sourceId: source.id, sourceRevision: source.revision,
      ingressRef: { kind: source.receiveMode, principal: source.receiveMode === 'manual' ? this.context.actor : `source:${source.id}`, receiptId: keys.receiptId },
      ingestionMode: source.ingestionMode, externalEventId: draft.externalEventId, externalRevision: draft.externalRevision,
      signalType: draft.signalType, actorRef: draft.actorRef, occurredAt: draft.occurredAt, receivedAt: Date.now(),
      conversationRef: draft.conversationRef, subjectRefs: draft.subjectRefs, content: draft.content, rawPayloadRef: null,
      contentHash: keys.contentHash, schemaVersion: draft.schemaVersion, adapterRef: source.adapterRef, dedupKey: keys.dedupKey, supersedesSignalId: null };
    signal.sequence=saveSignalFact(database,signal,keys.identity,undefined);
    const routing=signal.content.data;
    if (signal.ingressRef.kind==='manual' && signal.ingestionMode==='live' &&
        routing && typeof routing==='object' && !Array.isArray(routing) && routing.autoAssess===true)
      emit(database,'signal.assessment_requested',signal.id,signal.id,{revision:signal.sourceRevision});
    if (keys.identity === null) this.insertDiagnostic(database, source.id, signal.id, 'EVENT_IDENTITY_UNKNOWN', '来源未提供可靠事件身份，本条独立保存，不能保证跨请求的事件去重。');
    if (keys.identity && draft.externalRevision !== null) {
      const conflicts = database.prepare(`SELECT id FROM (SELECT sequence,id,source_id,source_revision,dedup_key,event_identity,external_revision,content_hash,received_at,snapshot_json FROM run_signal WHERE source_revision IS NOT NULL) WHERE event_identity=? AND external_revision=? AND content_hash<>?`).all(keys.identity, draft.externalRevision, keys.contentHash);
      for (const conflict of conflicts) this.insertDiagnostic(database, source.id, conflict.id as string, 'EVENT_IDENTITY_CONFLICT', '同一事件版本出现不同内容，停止自动投递并保留核对依据。');
      if (conflicts.length) this.insertDiagnostic(database, source.id, signal.id, 'EVENT_IDENTITY_CONFLICT', '同一事件版本出现不同内容，停止自动投递并保留核对依据。');
    }

    return signal;
  }
  diagnostic(sourceId: string, signalId: string | null, code: string, message: string) {
    this.storage.withDatabase(database => this.insertDiagnostic(database, sourceId, signalId, code, message));
  }
  private insertDiagnostic(database: DatabaseSync, sourceId: string, signalId: string | null, code: string, message: string) {
    const id = digest({ sourceId, signalId, code, window: signalId ? 0 : Math.floor(Date.now() / 60000) });
    recordIngressDiagnostic(database,id,sourceId,signalId,code,message,Date.now());
  }
}
