import type { DatabaseSync } from 'node:sqlite';

interface Candidate {
  id:string;signalId:string;text:string|null;category:string|null;outcome:string|null;primaryInput:string|null;
  evidenceBlocked:number;origin:string;createdAt:number;title:string|null;workStatus:string|null;
  assessmentStatus:string;owner:string|null;
}

const selection=`SELECT i.id,i.origin,coalesce(json_extract(i.snapshot_json,'$.rootSignalId'),i.signal_id) AS signalId,i.created_at AS createdAt,
  json_extract(i.snapshot_json,'$.text') AS text,w.title,w.status AS workStatus,w.input_id AS primaryInput,
  j.status AS assessmentStatus,
  COALESCE((SELECT COALESCE(employee.name, assignment.employee_id)
    FROM biz_assignment assignment LEFT JOIN cfg_digital_employee employee ON employee.id=assignment.employee_id
    WHERE assignment.work_item_id=w.id AND assignment.ended_at IS NULL
    ORDER BY assignment.assigned_at DESC,assignment.id DESC LIMIT 1),NULLIF(trim(w.owner),'')) AS owner,
  EXISTS(SELECT 1 FROM run_job t WHERE t.work_id=w.id AND t.kind='task' AND t.status IN ('failed','unknown')
    AND json_extract(t.request_json,'$.executorRef')='builtin:reference@1') AS evidenceBlocked,
  json_extract(j.result_json,'$.issueKind') AS category,json_extract(j.result_json,'$.outcome') AS outcome
  FROM run_execution_input i JOIN run_job j ON j.input_id=i.id AND j.kind='assessment'
  LEFT JOIN biz_work_item w ON w.id=CASE WHEN json_extract(j.result_json,'$.outcome')='link'
    THEN (SELECT json_extract(t.payload_json,'$.workId') FROM log_timeline t
      WHERE t.stream='execution' AND t.input_id=i.id AND t.type='work_linked' ORDER BY t.sequence DESC LIMIT 1)
    ELSE (SELECT id FROM biz_work_item WHERE input_id=i.id) END
  WHERE (coalesce(json_extract(j.result_json,'$.issueKind'),'')<>''
    OR ltrim(json_extract(i.snapshot_json,'$.text')) LIKE '【%')`;

export function issueCandidates(db:DatabaseSync) {
  return db.prepare(selection+' ORDER BY i.created_at DESC,i.id').all() as unknown as Candidate[];
}

export function issueForInput(db:DatabaseSync,id:string) {
  return db.prepare(selection+' AND i.id=?').get(id);
}
