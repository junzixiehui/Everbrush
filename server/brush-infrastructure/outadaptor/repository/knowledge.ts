import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import type { DatabaseSync } from 'node:sqlite';

export const knowledgeVersion = (content: string) => createHash('sha256').update(content).digest('hex');

export function personalKnowledgeSettings(database: DatabaseSync) {
  return database.prepare(`SELECT provider,location FROM (SELECT id,knowledge_provider AS provider,knowledge_location AS location FROM sys_setting WHERE knowledge_provider IS NOT NULL) WHERE id=1`).get() as { provider: 'local'; location: string };
}

export function localDirectory(path:string) {
  let location=path;
  if (!isAbsolute(location)) throw new Error('请输入已存在的本地目录绝对路径。');
  location = realpathSync(location);
  if (!statSync(location).isDirectory()) throw new Error('请选择本地目录。');
  return location;
}

export function updateLocation(database:DatabaseSync,provider:'local',location:string) {
  database.prepare(`UPDATE sys_setting SET knowledge_provider=?,knowledge_location=? WHERE knowledge_provider IS NOT NULL AND  id=1`).run(provider, location);
  return personalKnowledgeSettings(database);
}

export function readKnowledgeLibrary(database: DatabaseSync, scope: 'project' | 'personal', projectId?: string) {
  return database.prepare(`SELECT p.id,p.title,coalesce(d.artifact_text,p.content) AS content,k.content_hash AS version,
    k.location AS storage_ref,k.approved_at AS published_at,p.source_id AS source
    FROM (SELECT json_extract(snapshot_json,'$.candidate_id') AS candidate_id,json_extract(snapshot_json,'$.approved_by') AS approved_by,json_extract(snapshot_json,'$.approved_at') AS approved_at,json_extract(snapshot_json,'$.nature') AS nature,json_extract(snapshot_json,'$.scope_kind') AS scope_kind,json_extract(snapshot_json,'$.scope_label') AS scope_label,json_extract(snapshot_json,'$.lifecycle') AS lifecycle,json_extract(snapshot_json,'$.owner') AS owner,json_extract(snapshot_json,'$.access_scope') AS access_scope,json_extract(snapshot_json,'$.library_id') AS library_id,json_extract(snapshot_json,'$.medium') AS medium,json_extract(snapshot_json,'$.location') AS location,json_extract(snapshot_json,'$.content_hash') AS content_hash,json_extract(snapshot_json,'$.version') AS version FROM sys_object_version WHERE object_type='knowledge') k JOIN biz_improvement_proposal p ON p.id=k.candidate_id
    JOIN (SELECT p.id AS candidate_id,p.decision_actor AS actor,p.decision_json, o.result_json AS receipt_json,json_extract(j.result_json,'$.body') AS artifact_text,j.status,j.reason,p.decision_at AS decided_at FROM biz_improvement_proposal p JOIN run_job j ON j.id='placement:'||p.id LEFT JOIN run_operation o ON o.domain='learning.save' AND o.operation_key=p.id) d ON d.candidate_id=p.id AND d.status='saved'
    WHERE p.status='approved' AND k.lifecycle<>'archived' AND k.access_scope=? AND (?='personal' OR k.library_id='project:'||?)
    ORDER BY k.approved_at DESC LIMIT 50`).all(scope,scope,projectId??'');
}

