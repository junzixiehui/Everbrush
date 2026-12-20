import type { DatabaseSync } from 'node:sqlite';
import { readToolbox } from './toolbox';

export function skillList(database: DatabaseSync) {
  const items = readToolbox(database);
  const employees = database.prepare(`SELECT name,skill_ids,workflow_ids,workflow_version_ids
    FROM cfg_digital_employee WHERE retired_at IS NULL`).all().map(row => ({
      name: String(row.name), skills: JSON.parse(String(row.skill_ids ?? '[]')) as string[],
      flows: new Set<string>([...JSON.parse(String(row.workflow_ids ?? '[]')), ...JSON.parse(String(row.workflow_version_ids ?? '[]'))])
    }));
  const dependencies = database.prepare(`SELECT s.id,j.value dependency FROM cfg_skill s,json_each(s.dependency_ids) j
    WHERE s.path IS NOT NULL`).all();
  const agents = database.prepare(`SELECT json_extract(snapshot_json,'$.id') id,
    coalesce(json_extract(snapshot_json,'$.display_name'),object_id) name,
    json_extract(snapshot_json,'$.skills_json') skills,version=max(version) OVER(PARTITION BY object_id) latest
    FROM sys_object_version WHERE object_type='agent'`).all().map(row => ({
      id:String(row.id), name:String(row.name), latest:Boolean(row.latest), skills:JSON.parse(String(row.skills ?? '[]')) as string[]
    }));
  const steps = database.prepare(`WITH versions AS (
      SELECT json_extract(snapshot_json,'$.id') id,json_extract(snapshot_json,'$.name') name,
        json_extract(snapshot_json,'$.definition_json') definition,version=max(version) OVER(PARTITION BY object_id) latest
      FROM sys_object_version WHERE object_type='workflow'
    )
    SELECT w.id,w.name,json_extract(j.value,'$.agent_version_id') agent,
      CASE WHEN json_extract(j.value,'$.executor_kind') IN ('skill','tool') THEN json_extract(j.value,'$.executor_ref') END ref
    FROM cfg_workflow w,json_each(w.nodes_json) j
    UNION ALL
    SELECT w.id,w.name,json_extract(j.value,'$.agentVersionId'),
      CASE WHEN json_extract(j.value,'$.executorKind') IN ('skill','tool') THEN json_extract(j.value,'$.executorRef') END
    FROM versions w,json_each(w.definition,'$.steps') j
    WHERE j.type='object' AND (w.latest OR EXISTS (SELECT 1 FROM cfg_digital_employee e,json_each(e.workflow_version_ids) b
      WHERE e.retired_at IS NULL AND b.value=w.id))`).all();
  const names = (rows: {name:unknown}[]) => [...new Set(rows.map(row => String(row.name)))].sort();
  for (const item of items) {
    if (!item.review || item.kind !== '技能') continue;
    const ids = new Set<string>();
    if (item.registration) ids.add(item.registration.id);
    for (const id of ids) {
      for (const edge of dependencies) if (edge.dependency === id) ids.add(String(edge.id));
    }
    const refs = new Set([item.id,...ids]);
    if (item.registration) refs.add(item.registration.path);
    if (!items.some(other => other !== item && other.registration?.id === item.name)) refs.add(item.name);
    const linked = agents.filter(agent => agent.skills.some(ref => refs.has(ref)));
    const flows = steps.filter(step => refs.has(String(step.ref)) || linked.some(agent => agent.id === step.agent));
    item.relations = {
      employees: names(employees.filter(employee => employee.skills.some(id => ids.has(id)) ||
        flows.some(flow => employee.flows.has(String(flow.id))))),
      agents: names(linked.filter(agent => agent.latest || flows.some(flow => flow.agent === agent.id))),
      workflows: names(flows.map(flow => ({name:flow.name})))
    };
  }
  return items;
}
