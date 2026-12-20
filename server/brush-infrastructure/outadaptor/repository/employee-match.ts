import type { DatabaseSync } from 'node:sqlite';

export function candidates(db:DatabaseSync, projectId?:string, requiredSkills:readonly string[]=[]) {
  const row=projectId ? db.prepare(`SELECT employee_ids,json_extract(rules_json,'$.defaultEmployeeId') AS defaultId
    FROM biz_project WHERE id=? AND archived_at IS NULL`).get(projectId) : undefined;
  if (projectId && !row) return null;
  const project=row ? {employees:JSON.parse(String(row.employee_ids)) as string[],defaultId:row.defaultId as string|null} : null;
  const employees=db.prepare(`SELECT e.id,e.name,e.responsibility,e.workflow_version_ids FROM cfg_digital_employee e
    WHERE e.enabled=1 AND e.retired_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM json_each($skills) required WHERE NOT EXISTS (
        SELECT 1 FROM cfg_skill s WHERE s.id=required.value AND s.enabled=1 AND s.path IS NOT NULL
          AND s.id IN (SELECT value FROM json_each(e.skill_ids))))
    ORDER BY e.id `).all({$skills:JSON.stringify(requiredSkills)});
  return {project,employees};
}

export function workloadOf(db:DatabaseSync) {
  const active=db.prepare(`SELECT count(*) AS n FROM biz_assignment a JOIN biz_work_item w ON w.id=a.work_item_id
    WHERE a.employee_id=? AND a.ended_at IS NULL AND w.status NOT IN ('completed','cancelled')`);
  return (id:string)=>Number(active.get(id)?.n);
}
