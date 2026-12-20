import {bindMember} from '../../brush-infrastructure/outadaptor/repository/project-member';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { agentGuide, employeeGuide, flowGuide, guideLabels, type CapabilityGuide } from '../../../shared/capability-guides';
import { readWorkflowConfig } from '../../brush-engine/execution/workflow/configuration';

export class StudioError extends Error {}

const acceptedInvocations = `accepted_invocations AS (
    SELECT DISTINCT invocation.id AS invocation_id,step.run_id
    FROM biz_acceptance acceptance
    JOIN (SELECT o.id AS acceptance_id,j.value AS evidence_link_id FROM biz_acceptance o,json_each(o.evidence_ids) j WHERE 1) link ON link.acceptance_id=acceptance.id
    JOIN biz_evidence evidence ON evidence.id=link.evidence_link_id
    JOIN biz_artifact artifact ON artifact.id=evidence.artifact_id
    JOIN run_agent_invocation invocation ON invocation.id=artifact.invocation_id
    JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') session ON session.id=invocation.session_id
    JOIN run_workflow_step step ON step.id=session.step_id
    JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) run ON run.id=step.run_id AND run.work_item_id=acceptance.work_item_id
    WHERE acceptance.verdict='accepted'
  )`;
const acceptedRuns = `accepted_runs AS (
    SELECT diagnosis.run_id FROM biz_acceptance acceptance
    JOIN biz_attention attention ON attention.response_acceptance_id=acceptance.id
    JOIN run_diagnosis diagnosis ON diagnosis.id=attention.case_id
    WHERE acceptance.verdict='accepted'
    UNION
    SELECT run_id FROM accepted_invocations
  )`;

function readWorkflowStatuses(database: DatabaseSync) {
  return Object.fromEntries(database.prepare(`WITH ${acceptedInvocations}, ${acceptedRuns}, workflow_progress AS (
    SELECT coalesce(run.workflow_version_id,workflow.id) AS id,
      CASE WHEN run.status='succeeded' AND accepted.run_id IS NOT NULL THEN 2 ELSE 1 END AS progress
    FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) run LEFT JOIN accepted_runs accepted ON accepted.run_id=run.id
    LEFT JOIN (SELECT id AS run_id,flow_workflow_key AS workflow_key,flow_source_kind AS source_kind,flow_snapshot_json AS snapshot_json,flow_captured_at AS captured_at FROM run_execution WHERE flow_workflow_key IS NOT NULL) snapshot ON snapshot.run_id=run.id AND snapshot.source_kind='current_config'
    LEFT JOIN cfg_workflow workflow ON workflow.workflow_key=snapshot.workflow_key
      AND workflow.revision=coalesce((
        SELECT json_extract(definition.value,'$.workflow.revision')
        FROM json_each(snapshot.snapshot_json,'$.definitions') definition WHERE definition.key=workflow.id
      ),1)
    UNION ALL SELECT id,1 FROM cfg_workflow WHERE enabled=1
  )
  SELECT id,CASE max(progress) WHEN 2 THEN 'accepted' ELSE 'connecting' END AS status
  FROM workflow_progress WHERE id IS NOT NULL GROUP BY id`).all().map(row => [String(row.id), String(row.status)]));
}

function readAgentValidation(database: DatabaseSync) {
  const records = database.prepare(`WITH ${acceptedInvocations}
    SELECT session.agent_version_id AS id,
      json_group_array(DISTINCT CASE WHEN invocation.status='completed' AND accepted.invocation_id IS NOT NULL
        THEN CASE WHEN version.id='project-delegation-v1' THEN '只读项目交办'
          ELSE coalesce(version.name,workflow.name) END END) AS scenes
    FROM run_agent_invocation invocation JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') session ON session.id=invocation.session_id
    LEFT JOIN accepted_invocations accepted ON accepted.invocation_id=invocation.id
    LEFT JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) run ON run.id=accepted.run_id
    LEFT JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') version ON version.id=run.workflow_version_id
    LEFT JOIN (SELECT id AS run_id,flow_workflow_key AS workflow_key,flow_source_kind AS source_kind,flow_snapshot_json AS snapshot_json,flow_captured_at AS captured_at FROM run_execution WHERE flow_workflow_key IS NOT NULL) snapshot ON snapshot.run_id=run.id AND snapshot.source_kind='current_config'
    LEFT JOIN cfg_workflow workflow ON workflow.workflow_key=snapshot.workflow_key
    GROUP BY session.agent_version_id`).all();
  return new Map(records.map(record => {
    const scenes = (JSON.parse(String(record.scenes)) as (string | null)[]).filter((scene): scene is string => Boolean(scene)).sort();
    return [String(record.id), { status: scenes.length ? 'verified' : 'validating', scenes }];
  }));
}

function readEmployeeValidation(database: DatabaseSync) {
  return new Map(database.prepare(`WITH ${acceptedInvocations}, ${acceptedRuns}
    SELECT assignment.employee_id AS id,
      CASE max(CASE WHEN run.status='succeeded' AND accepted.run_id IS NOT NULL THEN 2 ELSE 1 END)
        WHEN 2 THEN 'verified' ELSE 'validating' END AS status
    FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) run JOIN biz_assignment assignment ON assignment.id=run.assignment_id
    LEFT JOIN accepted_runs accepted ON accepted.run_id=run.id GROUP BY assignment.employee_id`)
    .all().map(row => [String(row.id), String(row.status)]));
}

function readEmployeeWork(database: DatabaseSync) {
  return database.prepare(`SELECT assignment.employee_id,w.id AS work_id,w.title,w.status AS work_status,
    latest.status AS run_status,
    (SELECT d.id FROM run_diagnosis d WHERE d.run_id=latest.id AND d.queue_deleted_at IS NULL
      ORDER BY d.created_at DESC,d.id DESC LIMIT 1) AS case_id
    FROM biz_assignment assignment JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=assignment.work_item_id
    LEFT JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) latest ON latest.id=(SELECT r.id FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r WHERE r.work_item_id=assignment.work_item_id
      ORDER BY r.created_at DESC,r.id DESC LIMIT 1)
    WHERE assignment.ended_at IS NULL AND w.status NOT IN ('completed','cancelled')
    ORDER BY (latest.status='running') DESC,w.created_at DESC,w.id DESC`).all();
}

export function readStudio(database: DatabaseSync) {
  const profiles = database.prepare(`SELECT * FROM (SELECT json_extract(capability_json,'$.id') AS id,json_extract(capability_json,'$.employee_id') AS employee_id,json_extract(capability_json,'$.workflow_version_id') AS workflow_version_id,json_extract(capability_json,'$.agent_version_id') AS agent_version_id,json_extract(capability_json,'$.profile_json') AS profile_json FROM cfg_digital_employee WHERE capability_json IS NOT NULL UNION ALL SELECT json_extract(capability_json,'$.id') AS id,json_extract(capability_json,'$.employee_id') AS employee_id,json_extract(capability_json,'$.workflow_version_id') AS workflow_version_id,json_extract(capability_json,'$.agent_version_id') AS agent_version_id,json_extract(capability_json,'$.profile_json') AS profile_json FROM sys_object_version WHERE capability_json IS NOT NULL)`).all();
  const agentValidation = readAgentValidation(database);
  const employeeValidation = readEmployeeValidation(database);
  const profile = (column: string, entry: Record<string, SQLOutputValue>, fallback: CapabilityGuide) => ({ ...entry, profile: JSON.parse(String(
    profiles.find(record => record[column] === entry.id)?.profile_json || JSON.stringify(fallback))) });
  return {
    people: database.prepare('SELECT * FROM cfg_digital_employee WHERE retired_at IS NULL ORDER BY enabled DESC,name').all().map(entry => ({
      ...profile('employee_id', entry, employeeGuide({ id: String(entry.id), responsibility: String(entry.responsibility) })),
      validationStatus: entry.enabled ? employeeValidation.get(String(entry.id)) ?? 'new' : 'disabled',
    })),
    workflows: database.prepare(`SELECT * FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') WHERE workflow_key<>'project-coordination' ORDER BY created_at,id`).all().map(entry => profile('workflow_version_id', entry,
      flowGuide({ workflow_key: String(entry.workflow_key), name: String(entry.name), definition_json: String(entry.definition_json) }))),
    agents: database.prepare(`SELECT * FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') ORDER BY created_at,id`).all().map(entry => ({
      ...profile('agent_version_id', entry, agentGuide({ agent_key: String(entry.agent_key), role: String(entry.role), instructions: String(entry.instructions) })),
      id: entry.id, display_name: entry.display_name, role: entry.role, instructions: entry.instructions,
      validation: agentValidation.get(String(entry.id)) ?? { status: 'new', scenes: [] },
    })),
    employeeWorkflows: database.prepare(`SELECT * FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1)`).all(),
    workflowStatuses: readWorkflowStatuses(database),
    configuredWorkflows: database.prepare(`SELECT DISTINCT workflow_id FROM (SELECT o.id AS workflow_id,json_extract(j.value,'$.node_key') AS node_key,json_extract(j.value,'$.name') AS name,json_extract(j.value,'$.node_type') AS node_type,json_extract(j.value,'$.business_task_id') AS business_task_id,json_extract(j.value,'$.executor_kind') AS executor_kind,json_extract(j.value,'$.agent_version_id') AS agent_version_id,json_extract(j.value,'$.executor_ref') AS executor_ref,json_extract(j.value,'$.sub_workflow_id') AS sub_workflow_id,json_extract(j.value,'$.input_mapping_json') AS input_mapping_json,json_extract(j.value,'$.config_json') AS config_json,json_extract(j.value,'$.agent_capability') AS agent_capability,json_extract(j.value,'$.human_gate_kind') AS human_gate_kind,json_extract(j.value,'$.human_gate_instruction') AS human_gate_instruction FROM cfg_workflow o,json_each(o.nodes_json) j WHERE 1) ORDER BY workflow_id`).all()
      .map(row => readWorkflowConfig(database, String(row.workflow_id))),
    employeeWorkflowConfigs: database.prepare(`SELECT * FROM (SELECT o.id AS employee_id,j.value AS workflow_id FROM cfg_digital_employee o,json_each(o.workflow_ids) j WHERE 1)`).all(),
    businessTasks: database.prepare("SELECT * FROM biz_business_task ORDER BY task_key").all(),
    employeeProjects: database.prepare(`SELECT pe.employee_id,p.name,p.id FROM (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) pe JOIN biz_project p ON p.id=pe.project_id`).all(),
    employeeWork: readEmployeeWork(database),
    employeeUsage: Object.fromEntries(database.prepare(`SELECT assignment.employee_id AS id,count(*) AS count
      FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r JOIN biz_assignment assignment ON assignment.id=r.assignment_id
      WHERE EXISTS (SELECT 1 FROM run_workflow_step step JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') attempt ON attempt.step_id=step.id
        WHERE step.run_id=r.id AND attempt.started_at IS NOT NULL) GROUP BY assignment.employee_id`)
      .all().map(row => [String(row.id), Number(row.count)])),
    projects: database.prepare("SELECT id,name FROM biz_project WHERE archived_at IS NULL ORDER BY name").all(),
    runs: database.prepare(`SELECT DISTINCT d.id AS case_id,assignment.employee_id,r.workflow_version_id,s.agent_version_id,w.title,r.status
      FROM run_diagnosis d JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON d.run_id=r.id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=r.work_item_id
      JOIN biz_assignment assignment ON assignment.id=r.assignment_id
      LEFT JOIN run_workflow_step step ON step.run_id=r.id
      LEFT JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s ON s.step_id=step.id AND EXISTS (
        SELECT 1 FROM run_agent_invocation i WHERE i.session_id=s.id AND i.status='completed'
      ) ORDER BY r.created_at DESC LIMIT 100`).all(),
  };
}
function field(input: Record<string, unknown>, key: string, limit: number) {
  const result = typeof input[key] === 'string' ? input[key].trim() : '';
  if (!result || result.length > limit) throw new StudioError('请检查登记字段，必填内容不能为空或超长。');
  return result;
}
function ids(input: Record<string, unknown>, key: string) {
  const values = input[key];
  if (!Array.isArray(values) || values.length > 30 || values.some(id => typeof id !== 'string' || id.length > 120)) throw new StudioError('关联对象无效。');
  return [...new Set(values as string[])];
}
function saveProfile(database: DatabaseSync, input: Record<string, unknown>, kind: string, id: string) {
  if (input.profile === undefined) return;
  if (!input.profile || typeof input.profile !== 'object') throw new StudioError('职责介绍格式无效。');
  const profile = Object.fromEntries(Object.keys(guideLabels).map(key => [key, field(input.profile as Record<string, unknown>, key, 1000)]));
  const column = { employee: 'employee_id', workflow: 'workflow_version_id', agent: 'agent_version_id' }[kind];
  if (!column) throw new StudioError('配置对象类型无效。');
  const destination=kind==='employee'?'cfg_digital_employee':'sys_object_version';
  const key=kind==='employee'?'id':kind==='agent'?'agent_id':'workflow_id';
  const updated=database.prepare(`UPDATE ${destination} SET capability_json=json_object(
    'id',coalesce(json_extract(capability_json,'$.id'),?),?,?, 'profile_json',?) WHERE ${key}=?`)
    .run(randomUUID(),column,id,JSON.stringify(profile),id);
  if(!updated.changes)throw new StudioError('配置对象不存在。');
}
export function createStudioEntry(database: DatabaseSync, input: Record<string, unknown>) {
  const kind = field(input, 'kind', 24);
  if (kind === 'workflow-unlink') {
    const id = field(input, 'id', 120);
    const employeeId = field(input, 'employeeId', 120);
    if (database.prepare(`SELECT 1 FROM cfg_automation task JOIN (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) binding ON binding.project_id=task.project_id
      WHERE binding.employee_id=? AND task.workflow_version_id=? AND task.enabled=1 LIMIT 1`).get(employeeId, id)) {
      throw new StudioError('该关联仍有启用的定时任务，请先调整定时任务。');
    }
    const fieldName=input.configured===true?'workflow_ids':'workflow_version_ids';
    database.prepare(`UPDATE cfg_digital_employee SET ${fieldName}=(SELECT json_group_array(value) FROM json_each(${fieldName}) WHERE value<>?) WHERE id=?`).run(id,employeeId);
    return { id, kind };
  }
  if (kind === 'workflow-link') {
    const id = field(input, 'id', 120);
    const employee = field(input, 'employeeId', 120);
    linkStudioWorkflow(database, employee, id, input.configured === true);
    return { id, kind };
  }
  const name = field(input, 'name', 80);
  if (kind === 'workflow-config') {
    const id = field(input, 'id', 120);
    const workflow = database.prepare('SELECT revision,nodes_json FROM cfg_workflow WHERE id=?').get(id);
    if (!workflow || workflow.revision !== input.revision) throw new StudioError('工作流已更新，请重新打开后再编辑。');
    const objective = field(input, 'objective', 1000);
    const description = typeof input.description === 'string' && input.description.length <= 4000 ? input.description : '';
    if (!Array.isArray(input.nodes)) throw new StudioError('步骤配置无效。');
    const stages: Record<string,unknown>[] = JSON.parse(String(workflow.nodes_json));
    for (const node of input.nodes) {
      if (!node || typeof node !== 'object') throw new StudioError('步骤配置无效。');
      const key = field(node, 'key', 120);
      const stage = stages.find(entry => entry.node_key === key);
      if (!stage) throw new StudioError('步骤已变化，请重新打开工作流。');
      const label = field(node, 'name', 120);
      const config = JSON.parse(String(stage.config_json));
      if (typeof node.instructions !== 'string' || node.instructions.length > 4000) throw new StudioError('步骤提示词无效。');
      const settings = JSON.stringify({ ...config, instructions: node.instructions.trim() });
      if (node.agentVersionId !== undefined) {
        const agentVersionId = field(node, 'agentVersionId', 120);
        if (stage.executor_kind !== 'agent' || !database.prepare(`SELECT 1 FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') WHERE id=?`).get(agentVersionId)) {
          throw new StudioError('步骤引用的 Agent 版本无效。');
        }
        stage.agent_version_id = agentVersionId;
      }
      stage.name = label;
      stage.config_json = settings;
    }
    const saved = database.prepare(`UPDATE cfg_workflow SET name=?,objective=?,description=?,nodes_json=?,
      revision=revision+1,updated_at=? WHERE id=? AND revision=?`)
      .run(name, objective, description, JSON.stringify(stages), Date.now(), id, workflow.revision);
    if (!saved.changes) throw new StudioError('工作流已更新，请重新打开后再编辑。');
    return { id, kind };
  }
  const previousId = input.id === undefined ? null : field(input, 'id', 120);
  const previous = previousId && (kind === 'agent'
    ? database.prepare(`SELECT agent_key AS key,(SELECT max(revision) FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') WHERE agent_key=a.agent_key) AS revision FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') a WHERE id=?`).get(previousId)
    : kind === 'workflow' ? database.prepare(`SELECT workflow_key AS key,(SELECT max(revision) FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') WHERE workflow_key=w.workflow_key) AS revision,definition_json FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') w WHERE id=?`).get(previousId)
    : database.prepare('SELECT id AS key,1 AS revision FROM cfg_digital_employee WHERE id=? AND retired_at IS NULL').get(previousId));
  if (previousId && !previous) throw new StudioError('配置对象不存在，或已删除。');
  const key = previous ? String(previous.key) : randomUUID();
  const revision = previous ? Number(previous.revision) + 1 : 1;
  const version = key + '-v' + revision;
  if (kind === 'agent') {
    const role = field(input, 'role', 30);
    if (!['controller', 'coordinator', 'specialist'].includes(role)) throw new StudioError('请选择有效的 Agent 角色。');
    const instructions = field(input, 'instructions', 4000);
    const skills = input.skills ?? [];
    if (!Array.isArray(skills) || skills.length > 30 || skills.some(skill => typeof skill !== 'string' || !skill.trim() || skill.length > 1000)) {
      throw new StudioError('本地技能引用无效。');
    }
    database.prepare(`WITH input_row(id,agent_key,revision,role,instructions,skills_json,created_at,display_name) AS (VALUES (?,?,?,?,?,?,?,?))
INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,change_reason,content_hash) VALUES('agent',(SELECT agent_key FROM input_row),(SELECT revision FROM input_row),json_object('id',(SELECT id FROM input_row),'agent_key',(SELECT agent_key FROM input_row),'revision',(SELECT revision FROM input_row),'role',(SELECT role FROM input_row),'instructions',(SELECT instructions FROM input_row),'skills_json',(SELECT skills_json FROM input_row),'created_at',(SELECT created_at FROM input_row),'display_name',(SELECT display_name FROM input_row)),(SELECT created_at FROM input_row),NULL,NULL,everbrush_hash(json_object('id',(SELECT id FROM input_row),'agent_key',(SELECT agent_key FROM input_row),'revision',(SELECT revision FROM input_row),'role',(SELECT role FROM input_row),'instructions',(SELECT instructions FROM input_row),'skills_json',(SELECT skills_json FROM input_row),'created_at',(SELECT created_at FROM input_row),'display_name',(SELECT display_name FROM input_row))))`).run(version, key, revision, role, instructions,
      JSON.stringify([...new Set(skills)]), Date.now(), name);
    saveProfile(database, input, kind, version);
    return { id: version, kind };
  }
  if (kind === 'workflow') {
    if (!Array.isArray(input.steps) || !input.steps.length || input.steps.length > 20) throw new StudioError('请填写 1 至 20 个执行步骤。');
    const definition = previous ? JSON.parse(String(previous.definition_json)) : {};
    const isRouting = key === 'work-routing';
    if (isRouting && input.steps.length !== 1) throw new StudioError('统一路由与规划只配置一个总控步骤。');
    const steps = input.steps.map((step, index) => {
      if (!step || typeof step !== 'object') throw new StudioError('步骤格式无效。');
      const label = field(step, 'label', 120);
      if (isRouting && (!step.agentVersionId || !database.prepare(`SELECT 1 FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') WHERE id=? AND role='controller'`).get(step.agentVersionId))) {
        throw new StudioError('路由步骤必须引用总控 Agent。');
      }
      const prior = definition.steps?.[index];
      const fields = prior && typeof prior === 'object' ? prior : {};
      if (step.executorKind === 'system') return { ...fields, label, executorKind: 'system', agentVersionId: null, workflowVersionId: undefined };
      if (step.executorKind === 'sub_workflow' && fields.workflowVersionId) {
        return { ...fields, label, instructions: typeof step.instructions === 'string' && step.instructions.trim() ? field(step, 'instructions', 4000) : undefined };
      }
      const agentVersionId = step.agentVersionId === null ? null : field(step, 'agentVersionId', 120);
      if (agentVersionId && !database.prepare(`SELECT 1 FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') WHERE id=?`).get(agentVersionId)) throw new StudioError('步骤引用的 Agent 版本不存在。');
      const instructions = isRouting || (typeof step.instructions === 'string' && step.instructions.trim())
        ? field(step, 'instructions', 4000) : undefined;
      return { ...fields, label, executorKind: agentVersionId ? 'agent' : 'human', agentVersionId, instructions, workflowVersionId: undefined,
        projectWorkflows: isRouting ? definition.steps[index].projectWorkflows : fields.projectWorkflows };
    });
    const output = previous && input.output === '' ? '' : field(input, 'output', 1000);
    database.prepare(`WITH input_row(id,workflow_key,revision,name,definition_json,created_at) AS (VALUES (?,?,?,?,?,?))
INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,change_reason,content_hash) VALUES('workflow',(SELECT workflow_key FROM input_row),(SELECT revision FROM input_row),json_object('id',(SELECT id FROM input_row),'workflow_key',(SELECT workflow_key FROM input_row),'revision',(SELECT revision FROM input_row),'name',(SELECT name FROM input_row),'definition_json',(SELECT definition_json FROM input_row),'created_at',(SELECT created_at FROM input_row)),(SELECT created_at FROM input_row),NULL,NULL,everbrush_hash(json_object('id',(SELECT id FROM input_row),'workflow_key',(SELECT workflow_key FROM input_row),'revision',(SELECT revision FROM input_row),'name',(SELECT name FROM input_row),'definition_json',(SELECT definition_json FROM input_row),'created_at',(SELECT created_at FROM input_row))))`)
      .run(version, key, revision, name, JSON.stringify({ ...definition, output, steps }), Date.now());
    saveProfile(database, input, kind, version);
    if (input.employeeId !== undefined && (!previous || input.adoptVersion === true)) {
      const employeeId = field(input, 'employeeId', 120);
      linkStudioWorkflow(database, employeeId, version, false);
      if(previousId)database.prepare('UPDATE cfg_digital_employee SET workflow_version_ids=(SELECT json_group_array(value) FROM json_each(workflow_version_ids) WHERE value<>?) WHERE id=?').run(previousId,employeeId);
    }
    return { id: version, kind };
  }
  if (kind !== 'employee') throw new StudioError('登记对象类型无效。');
  const responsibility = field(input, 'responsibility', 1000);
  if (previous) {
    database.prepare("UPDATE cfg_digital_employee SET name=?,responsibility=? WHERE id=?").run(name, responsibility, key);
    database.prepare("UPDATE cfg_digital_employee SET workflow_version_ids='[]' WHERE id=?").run(key);
    database.prepare("UPDATE biz_project SET employee_ids=(SELECT json_group_array(value) FROM json_each(employee_ids) WHERE value<>?) WHERE EXISTS(SELECT 1 FROM json_each(employee_ids) WHERE value=?)").run(key,key);
  } else {
    database.prepare("INSERT INTO cfg_digital_employee (id,name,responsibility,enabled) VALUES (?,?,?,0)").run(key, name, responsibility);
  }
  for (const id of ids(input, 'workflows')) {
    if (!database.prepare(`SELECT 1 FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') WHERE id=? AND workflow_key<>'project-coordination'`).get(id)) throw new StudioError('关联工作流不存在或已停用。');
    database.prepare(`WITH input_row(employee_id,workflow_version_id) AS (VALUES (?,?))
UPDATE cfg_digital_employee SET workflow_version_ids=json_insert(workflow_version_ids,'$[#]',(SELECT workflow_version_id FROM input_row)) WHERE id=(SELECT employee_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) WHERE employee_id IS (SELECT employee_id FROM input_row) AND workflow_version_id IS (SELECT workflow_version_id FROM input_row))`).run(key, id);
  }
  for (const id of ids(input, 'projects')) {
    if (!database.prepare("SELECT 1 FROM biz_project WHERE id=? AND archived_at IS NULL").get(id)) throw new StudioError('关联项目不可用。');
    bindMember(database,id,key);
  }
  saveProfile(database, input, kind, key);
  return { id: key, kind };
}

function linkStudioWorkflow(database: DatabaseSync, employeeId: string, id: string, configured: boolean) {
  if (!database.prepare('SELECT 1 FROM cfg_digital_employee WHERE id=? AND retired_at IS NULL').get(employeeId)) throw new StudioError('数字员工不存在。');
  if (configured) {
    if (!database.prepare(`SELECT 1 FROM (SELECT o.id AS workflow_id,json_extract(j.value,'$.node_key') AS node_key,json_extract(j.value,'$.name') AS name,json_extract(j.value,'$.node_type') AS node_type,json_extract(j.value,'$.business_task_id') AS business_task_id,json_extract(j.value,'$.executor_kind') AS executor_kind,json_extract(j.value,'$.agent_version_id') AS agent_version_id,json_extract(j.value,'$.executor_ref') AS executor_ref,json_extract(j.value,'$.sub_workflow_id') AS sub_workflow_id,json_extract(j.value,'$.input_mapping_json') AS input_mapping_json,json_extract(j.value,'$.config_json') AS config_json,json_extract(j.value,'$.agent_capability') AS agent_capability,json_extract(j.value,'$.human_gate_kind') AS human_gate_kind,json_extract(j.value,'$.human_gate_instruction') AS human_gate_instruction FROM cfg_workflow o,json_each(o.nodes_json) j WHERE 1) WHERE workflow_id=?`).get(id)) throw new StudioError('工作流不存在。');
    database.prepare(`WITH input_row(employee_id,workflow_id) AS (VALUES (?,?))
UPDATE cfg_digital_employee SET workflow_ids=json_insert(workflow_ids,'$[#]',(SELECT workflow_id FROM input_row)) WHERE id=(SELECT employee_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS employee_id,j.value AS workflow_id FROM cfg_digital_employee o,json_each(o.workflow_ids) j WHERE 1) WHERE employee_id IS (SELECT employee_id FROM input_row) AND workflow_id IS (SELECT workflow_id FROM input_row))`).run(employeeId, id);
  } else {
    if (!database.prepare(`SELECT 1 FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') WHERE id=? AND workflow_key<>'project-coordination'`).get(id)) throw new StudioError('工作流版本不存在或已停用。');
    database.prepare(`WITH input_row(employee_id,workflow_version_id) AS (VALUES (?,?))
UPDATE cfg_digital_employee SET workflow_version_ids=json_insert(workflow_version_ids,'$[#]',(SELECT workflow_version_id FROM input_row)) WHERE id=(SELECT employee_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) WHERE employee_id IS (SELECT employee_id FROM input_row) AND workflow_version_id IS (SELECT workflow_version_id FROM input_row))`).run(employeeId, id);
  }
}
