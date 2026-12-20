import type { DatabaseSync } from 'node:sqlite';
import { catalog, type Capability, type CatalogCapability, type Usage } from '../../../../shared/toolbox';
import { capabilityMetadata } from './toolbox-metadata';
import { skillDetails } from './toolbox-descriptions';

type Binding = { name: string; actor: string; workflow: string; step: string; href: string | null };
type Load = { name: string; actor: string; workflow: string; workId: string | null; invocationId: string };

function readBindings(database: DatabaseSync) {
  return database.prepare(`
    WITH steps AS (
      SELECT a.skills_json skills, w.name workflow, n.name step, d.name actor, d.id employee_id, w.id flow_id
      FROM (SELECT o.id AS workflow_id,json_extract(j.value,'$.node_key') AS node_key,json_extract(j.value,'$.name') AS name,json_extract(j.value,'$.node_type') AS node_type,json_extract(j.value,'$.business_task_id') AS business_task_id,json_extract(j.value,'$.executor_kind') AS executor_kind,json_extract(j.value,'$.agent_version_id') AS agent_version_id,json_extract(j.value,'$.executor_ref') AS executor_ref,json_extract(j.value,'$.sub_workflow_id') AS sub_workflow_id,json_extract(j.value,'$.input_mapping_json') AS input_mapping_json,json_extract(j.value,'$.config_json') AS config_json,json_extract(j.value,'$.agent_capability') AS agent_capability,json_extract(j.value,'$.human_gate_kind') AS human_gate_kind,json_extract(j.value,'$.human_gate_instruction') AS human_gate_instruction FROM cfg_workflow o,json_each(o.nodes_json) j WHERE 1) n JOIN cfg_workflow w ON w.id=n.workflow_id JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') a ON a.id=n.agent_version_id
      LEFT JOIN (SELECT o.id AS employee_id,j.value AS workflow_id FROM cfg_digital_employee o,json_each(o.workflow_ids) j WHERE 1) b ON b.workflow_id=w.id LEFT JOIN cfg_digital_employee d ON d.id=b.employee_id
      UNION ALL
      SELECT a.skills_json, w.name, coalesce(json_extract(s.value,'$.label'),a.display_name,a.id),
        d.name, d.id, w.id
      FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') w
      JOIN json_each(w.definition_json,'$.steps') s ON s.type='object'
      JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') a ON a.id=json_extract(s.value,'$.agentVersionId')
      LEFT JOIN (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) b ON b.workflow_version_id=w.id LEFT JOIN cfg_digital_employee d ON d.id=b.employee_id
      WHERE w.revision=(SELECT max(latest.revision) FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') latest WHERE latest.workflow_key=w.workflow_key)
        OR b.employee_id IS NOT NULL
    )
    SELECT DISTINCT skill.value name, coalesce(actor,'未绑定数字员工') actor, workflow, step,
      CASE WHEN employee_id IS NOT NULL THEN '/people?id=' || employee_id || '&workflow=' || flow_id END href
    FROM steps JOIN json_each(steps.skills) skill WHERE skill.type='text'
    ORDER BY name, workflow, actor, step
  `).all() as Binding[];
}

function readLoads(database: DatabaseSync) {
  return database.prepare(`
    WITH loaded AS (
      SELECT name, invocation_id FROM (SELECT id AS invocation_id,name,path,content,sha256 FROM run_skill_use WHERE phase='loaded')
    )
    SELECT DISTINCT loaded.name, loaded.invocation_id invocationId, r.work_item_id workId,
      coalesce(d.name,a.display_name,a.id) actor, coalesce(w.name, r.workflow_version_id, '未关联运行') workflow
    FROM loaded JOIN run_agent_invocation i ON i.id=loaded.invocation_id
    JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') session ON session.id=i.session_id JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') a ON a.id=session.agent_version_id
    LEFT JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') attempt ON attempt.invocation_id=i.id LEFT JOIN run_workflow_step step ON step.id=attempt.step_id
    LEFT JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=step.run_id LEFT JOIN biz_assignment wa ON wa.id=r.assignment_id
    LEFT JOIN cfg_digital_employee d ON d.id=wa.employee_id LEFT JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') w ON w.id=r.workflow_version_id
    WHERE loaded.name IS NOT NULL
    ORDER BY loaded.name, actor, workflow, workId
  `).all() as Load[];
}

function addLoads(item: Capability, loads: Load[]) {
  const groups = new Map<string, Usage>();
  for (const { actor, workflow, workId } of loads) {
    const key = JSON.stringify([actor, workflow]);
    const usage = groups.get(key) ?? { actor, workflow, count: 0, measure: '加载', evidence: [] };
    usage.count = (usage.count ?? 0) + 1;
    const href = workId && '/runs?case=' + workId;
    if (href && !usage.evidence.some(evidence => evidence.href === href)) {
      usage.evidence.push({ href, label: '执行记录 ' + (usage.evidence.length + 1) });
    }
    groups.set(key, usage);
  }
  item.usage.push(...groups.values());
}

export function writeToolboxInventory(database: DatabaseSync) {
  const bindings = readBindings(database);
  const loads = readLoads(database);
  const items = new Map<string, Capability>(structuredClone(catalog).map(item => [item.id, item]));
  for (const name of new Set([...bindings, ...loads].map(row => row.name))) {
    const [category, description, scenario, problem] = skillDetails[name] ?? ['其他技能', '简介待补充', '见工作流绑定', '待核对'];
    const item = items.get(name) ?? { id: name, name, kind: '技能', category, description, scenario, problem, usage: [] };
    item.bindings = bindings.filter(binding => binding.name === name).map(({ actor, workflow, step, href }) => ({ actor, workflow, step, href }));
    addLoads(item, loads.filter(load => load.name === name));
    items.set(name, item);
  }
  const upsert = database.prepare(`INSERT INTO cfg_toolbox_capability(id,inventory_json) VALUES (?,?)
    ON CONFLICT(id) DO UPDATE SET inventory_json=CASE WHEN json_extract(cfg_toolbox_capability.inventory_json,'$.removedFromList')=1
      THEN json_set(excluded.inventory_json,'$.removedFromList',1) ELSE excluded.inventory_json END`);
  database.exec('BEGIN IMMEDIATE');
  try {
    for (const item of items.values()) upsert.run(item.id, JSON.stringify(item));
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function readToolbox(database: DatabaseSync): CatalogCapability[] {
  return database.prepare(`SELECT c.inventory_json,CASE WHEN json_extract(c.inventory_json,'$.removedFromList') IS NOT 1 THEN c.review END review,s.id,s.path,s.scope,s.enabled,s.version
    FROM cfg_toolbox_capability c LEFT JOIN cfg_skill s ON s.toolbox_id=c.id AND s.path IS NOT NULL ORDER BY c.rowid`).all()
    .map(row => {
      const item: Capability = JSON.parse(String(row.inventory_json));
      const registration = row.path ? {id:String(row.id),path:String(row.path),scope:row.scope as 'global'|'project',
        enabled:Number(row.enabled),version:String(row.version)} : undefined;
      return { ...item, ...capabilityMetadata(item), registration, review: row.review as Capability['review'] ?? undefined };
    });
}

export function removeFromSkillList(database: DatabaseSync, id: string) {
  return database.prepare(`UPDATE cfg_toolbox_capability SET inventory_json=json_set(inventory_json,'$.removedFromList',1)
    WHERE id=? AND review IS NOT NULL AND json_extract(inventory_json,'$.kind')='技能'`).run(id).changes > 0;
}

export function reviewCapability(database: DatabaseSync, id: string, decision: 'collected' | 'accepted') {
  return database.prepare(`UPDATE cfg_toolbox_capability SET review=?,reviewed_at=?
    WHERE id=? AND (review IS ? OR (?='collected' AND review IS NULL) OR (?='accepted' AND review='collected'))`)
    .run(decision, Date.now(), id, decision, decision, decision).changes > 0;
}
