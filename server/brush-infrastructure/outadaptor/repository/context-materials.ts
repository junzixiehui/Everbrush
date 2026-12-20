import type { DatabaseSync } from 'node:sqlite';

export function projectHistory(db:DatabaseSync,refs:Set<string>,owner:string) {
  const projects=db.prepare(`SELECT id,name,purpose FROM biz_project WHERE archived_at IS NULL AND owner=?
    AND id IN (SELECT value FROM json_each(?)) ORDER BY id`).all(owner,JSON.stringify([...refs]));
  const ids=JSON.stringify(projects.map(p=>p.id));
  const pastWork=db.prepare(`SELECT id,project_id,title,substr(purpose,1,500) AS purpose,accepted_at FROM biz_work_item
    WHERE project_id IN (SELECT value FROM json_each(?)) AND owner=? AND status='completed'
    ORDER BY accepted_at DESC,id LIMIT 20`).all(ids,owner);
  const deliveries=db.prepare(`SELECT w.id AS workId,a.id AS artifactId,a.file_sha256 AS hash,
      substr(a.file_content,1,2400) AS excerpt,v.decided_at AS acceptedAt
    FROM biz_work_item w JOIN biz_acceptance v ON v.work_item_id=w.id AND v.subject_version=w.version
    JOIN biz_submission s ON s.id=v.delivery_snapshot_id AND s.work_item_id=w.id AND s.channel='snapshot'
    JOIN json_each(s.manifest_json,'$.evidence') e JOIN biz_artifact a ON a.id=json_extract(e.value,'$.artifactId')
    JOIN run_agent_invocation i ON i.id=a.invocation_id JOIN run_session ses ON ses.id=i.session_id AND ses.channel='agent'
      AND ses.work_item_id=w.id
    WHERE w.id IN (SELECT value FROM json_each(?)) AND v.verdict='accepted' AND a.file_content IS NOT NULL
      AND a.file_sha256 IS NOT NULL ORDER BY v.decided_at DESC,a.id LIMIT 6`).all(JSON.stringify(pastWork.map(w=>w.id)));
  return {projects,pastWork,deliveries};
}
