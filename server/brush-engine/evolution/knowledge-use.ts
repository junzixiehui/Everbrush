import type { DatabaseSync } from 'node:sqlite';


// Only explicitly enabled, project-scoped knowledge may become automatic context.
export function evolutionInputs(db:DatabaseSync,runId:string,role:string){
 if(role==='controller')return [];
 return db.prepare(`SELECT p.id AS eventId,p.kind,d.artifact_text AS content,k.content_hash AS version
 FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=r.work_item_id
 JOIN (SELECT json_extract(snapshot_json,'$.candidate_id') AS candidate_id,json_extract(snapshot_json,'$.approved_by') AS approved_by,json_extract(snapshot_json,'$.approved_at') AS approved_at,json_extract(snapshot_json,'$.nature') AS nature,json_extract(snapshot_json,'$.scope_kind') AS scope_kind,json_extract(snapshot_json,'$.scope_label') AS scope_label,json_extract(snapshot_json,'$.lifecycle') AS lifecycle,json_extract(snapshot_json,'$.owner') AS owner,json_extract(snapshot_json,'$.access_scope') AS access_scope,json_extract(snapshot_json,'$.library_id') AS library_id,json_extract(snapshot_json,'$.medium') AS medium,json_extract(snapshot_json,'$.location') AS location,json_extract(snapshot_json,'$.content_hash') AS content_hash,json_extract(snapshot_json,'$.version') AS version FROM sys_object_version WHERE object_type='knowledge') k ON k.library_id='project:'||w.project_id AND k.access_scope='project'
 JOIN biz_improvement_proposal p ON p.id=k.candidate_id AND p.status='approved'
 JOIN (SELECT p.id AS candidate_id,p.decision_actor AS actor,p.decision_json, o.result_json AS receipt_json,json_extract(j.result_json,'$.body') AS artifact_text,j.status,j.reason,p.decision_at AS decided_at FROM biz_improvement_proposal p JOIN run_job j ON j.id='placement:'||p.id LEFT JOIN run_operation o ON o.domain='learning.save' AND o.operation_key=p.id) d ON d.candidate_id=p.id AND d.status='saved'
 WHERE r.id=? AND k.lifecycle='verified' AND d.artifact_text IS NOT NULL ORDER BY k.approved_at DESC LIMIT 5`).all(runId);
}
export function recordEvolutionUses(db:DatabaseSync,input:{eventId:string;version:string}[],acknowledged:unknown,
 invocationId:string,runId:string,workItemId:string,caseId:string){
 if(!Array.isArray(acknowledged))return;
 const insert=db.prepare(`INSERT OR IGNORE INTO log_timeline(stream,type,event_key,subject_id,invocation_id,work_item_id,payload_json,occurred_at)
 VALUES('evolution.use','knowledge.used',?,?,?,?,?,?)`);
 for(const {eventId,version} of input)if(acknowledged.includes(eventId))
  insert.run(JSON.stringify(['knowledge.used',eventId,invocationId]),eventId,invocationId,workItemId,JSON.stringify({runId,caseId,version}),Date.now());
}
