import type { DatabaseSync } from 'node:sqlite';
import { operations } from '../../../persistence/operation';
import type { ConfigurationKind, ConfigurationRecord, ConfigurationResult, SubjectReference } from '../../../../../shared/signal-configuration';
import { ConfigurationError } from '../../../../brush-engine/signal/ingress/configuration-validation';

const types={sources:'signal_source',subscriptions:'subscription'} as const;
export function revisions(database: DatabaseSync, kind: ConfigurationKind, id: string): ConfigurationRecord[] {
  return database.prepare(`SELECT json_extract(snapshot_json,'$.snapshot_json') AS body FROM sys_object_version
    WHERE object_type=? AND object_id=? AND object_id<>'system:connected@1' ORDER BY version DESC`)
    .all(types[kind],id).map(row=>JSON.parse(String(row.body)));
}
export function currentRecords(database: DatabaseSync, kind: ConfigurationKind): ConfigurationRecord[] {
  return database.prepare(`SELECT json_extract(r.snapshot_json,'$.snapshot_json') AS body FROM sys_object_version r
    WHERE object_type=? AND object_id<>'system:connected@1' AND version=(SELECT max(version) FROM sys_object_version h
    WHERE h.object_type=r.object_type AND h.object_id=r.object_id) ORDER BY created_at DESC,object_id`)
    .all(types[kind]).map(row=>JSON.parse(String(row.body)));
}
export function appendRevision(database: DatabaseSync, kind: ConfigurationKind, record: ConfigurationRecord, actor: SubjectReference) {
  const key=kind==='sources'?'source_id':'subscription_id';
  const snapshot=JSON.stringify({[key]:record.id,revision:record.revision,snapshot_json:JSON.stringify(record),
    changed_at:record.updatedAt,actor_ref:JSON.stringify(actor)});
  database.prepare(`INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,content_hash)
    VALUES(?,?,?,?,?,?,everbrush_hash(?))`).run(types[kind],record.id,record.revision,snapshot,record.updatedAt,JSON.stringify(actor),snapshot);
}
export function operationResult(database: DatabaseSync, key: string): ConfigurationResult {
  const receipt = operations(database,'signal_config').get(key);
  if (!receipt) throw new ConfigurationError(404, 'OPERATION_NOT_FOUND', '暂未查到该操作回执。可用同一操作标识重试，系统会去重。');
  return JSON.parse(receipt.result_json as string);
}
