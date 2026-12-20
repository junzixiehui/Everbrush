import {createHash} from 'node:crypto';
import {signalReceived} from '../events/record.js';

export const connectedSource='system:connected@1';
export function connectedFact(row, payload, historical=false) {
 const origin=payload.triggerType==='manual'||row.source_id==='manual-delegation'?'manual':'push';
 const identity=createHash('sha256').update(JSON.stringify([row.source_id,row.external_event_id])).digest('hex');
 return {
  id:row.id,sourceId:connectedSource,sourceRevision:1,
  ingressRef:{kind:historical?'import':origin,principal:row.source_id??'unassigned',receiptId:row.id},
  ingestionMode:historical?'replay':'live',externalEventId:row.external_event_id,externalRevision:null,
  signalType:'work.message',actorRef:null,occurredAt:null,receivedAt:row.received_at,
  conversationRef:null,subjectRefs:[],content:{text:payload.content??null,data:payload,attachments:[]},
  rawPayloadRef:null,contentHash:row.content_hash,schemaVersion:1,adapterRef:connectedSource,
  dedupKey:connectedSource+':'+identity+':'+row.content_hash,supersedesSignalId:null
 };
}

// Caller owns the transaction including deduplication, matching and the business receipt.
export function saveSignalFact(database,fact,identity,route) {
 const {sequence,...snapshot}=fact;
 const columns=route?',routed_source,external_event_id,payload_ref,status':'';
 const extra=route?[route.source_id,route.external_event_id,route.payload_ref,'received']:[];
 const result=database.prepare(`INSERT INTO run_signal(id,source_id,source_revision,dedup_key,event_identity,external_revision,content_hash,received_at,snapshot_json${columns})
  VALUES (?,?,?,?,?,?,?,?,?${route?',?,?,?,?':''})`).run(fact.id,fact.sourceId,fact.sourceRevision,fact.dedupKey,identity,
   fact.externalRevision,fact.contentHash,fact.receivedAt,JSON.stringify(snapshot),...extra);
 const position=Number(result.lastInsertRowid);
 signalReceived(database,fact);
 database.prepare(`WITH input_row(signal_id,sequence) AS (VALUES (?,?))
UPDATE run_signal SET match_sequence=(SELECT sequence FROM input_row) WHERE id=(SELECT signal_id FROM input_row) AND NOT (match_sequence IS NOT NULL)`).run(fact.id,position);
 return position;
}
