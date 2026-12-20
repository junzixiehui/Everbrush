import { createHash } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

export const actionQuery = `SELECT correlation_id AS id,type AS kind,subject_id AS issue_id,
  payload_json AS input_json,work_item_id AS work_id,occurred_at AS created_at
  FROM log_timeline WHERE stream='evolution.action'`;

export function appendAction(db: DatabaseSync, id: string, kind: string, issue: string,
  input: string, work: SQLInputValue, at: number) {
  const inserted = db.prepare(`INSERT INTO log_timeline
    (stream,type,subject_id,correlation_id,payload_json,work_item_id,occurred_at)
    SELECT 'evolution.action',?,id,?,?,?,? FROM biz_evolution_issue WHERE id=?`)
    .run(kind,id,input,work,at,issue);
  if (!inserted.changes) throw Error('进化项不存在');
}

export function findPreview(db: DatabaseSync, id: string) {
  return db.prepare(`SELECT operation_key AS id,json_extract(result_json,'$.request') AS request,
    json_extract(result_json,'$.owner') AS owner,json_extract(result_json,'$.matches') AS matches_json,created_at
    FROM run_operation WHERE domain='evolution.preview' AND operation_key=?`).get(id);
}

export function savePreview(db: DatabaseSync, id: string, request: string, owner: string | null, matches: unknown) {
  db.prepare(`INSERT INTO run_operation(domain,operation_key,request_hash,result_json,created_at)
    VALUES('evolution.preview',?,?,?,?)`).run(id,createHash('sha256').update(request).digest('hex'),
      JSON.stringify({request,owner,matches:JSON.stringify(matches)}),Date.now());
}
