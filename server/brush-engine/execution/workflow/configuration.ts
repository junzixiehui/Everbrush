import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { validateRunnableConfiguration } from './nodes';

import type { BusinessTask, Workflow } from '../../../brush-domain/workflow/entity/definition';

import { transaction as workflowTransaction } from '../../../brush-infrastructure/persistence/sqlite/transaction';
export { workflowTransaction };

export function saveBusinessTask(database: DatabaseSync, task: BusinessTask) {
  if (!task.name.trim() || !task.objective.trim()) throw new Error('业务任务需要名称和目标');
  const now = Date.now();
  const result = database.prepare(`INSERT INTO biz_business_task VALUES (?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,objective=excluded.objective,
    input_schema_json=excluded.input_schema_json,output_schema_json=excluded.output_schema_json,
    acceptance_rules_json=excluded.acceptance_rules_json,constraints_json=excluded.constraints_json,updated_at=excluded.updated_at,
    purpose=excluded.purpose
    WHERE biz_business_task.task_key=excluded.task_key`).run(task.id, task.key, task.name, task.objective,
    JSON.stringify(task.inputSchema), JSON.stringify(task.outputSchema), JSON.stringify(task.acceptanceRules),
    JSON.stringify(task.constraints), now, now, task.purpose ?? '');
  if (!result.changes) throw new Error('业务任务标识不能修改');
}

function validateGraph(workflow: Workflow) {
  if (!workflow.name.trim() || !workflow.objective.trim() || !workflow.nodes.length) {
    throw new Error('工作流需要名称、目标和流程节点');
  }
  const incoming = new Map(workflow.nodes.map(node => [node.key, 0]));
  const outgoing = new Map(workflow.nodes.map(node => [node.key, [] as string[]]));
  if (incoming.size !== workflow.nodes.length) throw new Error('工作流节点键重复');
  for (const edge of workflow.edges) {
    const targets = outgoing.get(edge.from);
    const dependencyCount = incoming.get(edge.to);
    if (!targets || dependencyCount === undefined) throw new Error(`工作流连线端点不存在：${edge.key}`);
    targets.push(edge.to);
    incoming.set(edge.to, dependencyCount + 1);
  }
  const ready = [...incoming].filter(([, count]) => count === 0).map(([key]) => key);
  for (let index = 0; index < ready.length; index++) {
    for (const target of outgoing.get(ready[index]) ?? []) {
      const remaining = Number(incoming.get(target)) - 1;
      incoming.set(target, remaining);
      if (remaining === 0) ready.push(target);
    }
  }
  if (ready.length !== workflow.nodes.length) throw new Error('工作流存在循环依赖');
}

export function saveWorkflowConfig(database: DatabaseSync, workflow: Workflow) {
  validateGraph(workflow);
  for(const node of workflow.nodes){
    if(node.humanGate&&!node.humanGate.instruction?.trim())throw Error('人工确认步骤必须填写操作说明');
    if(node.agentVersionId&&!database.prepare('SELECT 1 FROM sys_object_version WHERE agent_id=?').get(node.agentVersionId))
      throw Error('工作流引用的 Agent 版本不存在');
    if(node.taskId&&!database.prepare('SELECT 1 FROM biz_business_task WHERE id=?').get(node.taskId))
      throw Error('工作流引用的任务不存在');
    if(node.subWorkflowId&&!database.prepare('SELECT 1 FROM cfg_workflow WHERE id=?').get(node.subWorkflowId))
      throw Error('子工作流不存在');
  }
  workflowTransaction(database, () => {
    const now = Date.now();
    const result = database.prepare(`INSERT INTO cfg_workflow(id,workflow_key,name,objective,description,enabled,
      input_schema_json,output_schema_json,acceptance_rules_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,objective=excluded.objective,description=excluded.description,
      enabled=excluded.enabled,input_schema_json=excluded.input_schema_json,output_schema_json=excluded.output_schema_json,
      acceptance_rules_json=excluded.acceptance_rules_json,updated_at=excluded.updated_at,revision=cfg_workflow.revision+1
      WHERE cfg_workflow.workflow_key=excluded.workflow_key`).run(workflow.id, workflow.key, workflow.name,
      workflow.objective, workflow.description, Number(workflow.enabled), JSON.stringify(workflow.inputSchema ?? {}),
      JSON.stringify(workflow.outputSchema ?? {}), JSON.stringify(workflow.acceptanceRules ?? []), now, now);
    if (!result.changes) throw new Error('工作流标识不能修改');
    database.prepare("UPDATE cfg_workflow SET nodes_json='[]',edges_json='[]',triggers_json='[]' WHERE id=?").run(workflow.id);
    database.prepare(`UPDATE cfg_digital_employee SET workflow_ids=(SELECT json_group_array(value) FROM json_each(workflow_ids) WHERE value<>?)
      WHERE EXISTS(SELECT 1 FROM json_each(workflow_ids) WHERE value=?)`).run(workflow.id,workflow.id);
    const insertNode = database.prepare(`WITH input_row(workflow_id,node_key,name,node_type,business_task_id,executor_kind,agent_version_id,executor_ref,sub_workflow_id,input_mapping_json,config_json,agent_capability,human_gate_kind,human_gate_instruction) AS (VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?))
UPDATE cfg_workflow SET nodes_json=json_insert(nodes_json,'$[#]',json_object('node_key',(SELECT node_key FROM input_row),'name',(SELECT name FROM input_row),'node_type',(SELECT node_type FROM input_row),'business_task_id',(SELECT business_task_id FROM input_row),'executor_kind',(SELECT executor_kind FROM input_row),'agent_version_id',(SELECT agent_version_id FROM input_row),'executor_ref',(SELECT executor_ref FROM input_row),'sub_workflow_id',(SELECT sub_workflow_id FROM input_row),'input_mapping_json',(SELECT input_mapping_json FROM input_row),'config_json',(SELECT config_json FROM input_row),'agent_capability',(SELECT agent_capability FROM input_row),'human_gate_kind',(SELECT human_gate_kind FROM input_row),'human_gate_instruction',(SELECT human_gate_instruction FROM input_row))) WHERE id=(SELECT workflow_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS workflow_id,json_extract(j.value,'$.node_key') AS node_key,json_extract(j.value,'$.name') AS name,json_extract(j.value,'$.node_type') AS node_type,json_extract(j.value,'$.business_task_id') AS business_task_id,json_extract(j.value,'$.executor_kind') AS executor_kind,json_extract(j.value,'$.agent_version_id') AS agent_version_id,json_extract(j.value,'$.executor_ref') AS executor_ref,json_extract(j.value,'$.sub_workflow_id') AS sub_workflow_id,json_extract(j.value,'$.input_mapping_json') AS input_mapping_json,json_extract(j.value,'$.config_json') AS config_json,json_extract(j.value,'$.agent_capability') AS agent_capability,json_extract(j.value,'$.human_gate_kind') AS human_gate_kind,json_extract(j.value,'$.human_gate_instruction') AS human_gate_instruction FROM cfg_workflow o,json_each(o.nodes_json) j WHERE 1) WHERE workflow_id IS (SELECT workflow_id FROM input_row) AND node_key IS (SELECT node_key FROM input_row))`);
    for (const node of workflow.nodes) {
      insertNode.run(workflow.id, node.key, node.name, node.type, node.taskId ?? null, node.executorKind ?? null,
        node.agentVersionId ?? null, node.executorRef ?? null, node.subWorkflowId ?? null,
        JSON.stringify(node.inputMapping ?? {}), JSON.stringify(node.config ?? {}), node.agentCapability ?? '',
        node.humanGate?.kind ?? null, node.humanGate?.instruction ?? null);
    }
    const insertEdge = database.prepare(`WITH input_row(workflow_id,edge_key,from_node_key,to_node_key,condition_json,is_default) AS (VALUES (?,?,?,?,?,?))
UPDATE cfg_workflow SET edges_json=json_insert(edges_json,'$[#]',json_object('edge_key',(SELECT edge_key FROM input_row),'from_node_key',(SELECT from_node_key FROM input_row),'to_node_key',(SELECT to_node_key FROM input_row),'condition_json',(SELECT condition_json FROM input_row),'is_default',(SELECT is_default FROM input_row))) WHERE id=(SELECT workflow_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS workflow_id,json_extract(j.value,'$.edge_key') AS edge_key,json_extract(j.value,'$.from_node_key') AS from_node_key,json_extract(j.value,'$.to_node_key') AS to_node_key,json_extract(j.value,'$.condition_json') AS condition_json,json_extract(j.value,'$.is_default') AS is_default FROM cfg_workflow o,json_each(o.edges_json) j WHERE 1) WHERE workflow_id IS (SELECT workflow_id FROM input_row) AND edge_key IS (SELECT edge_key FROM input_row))`);
    for (const edge of workflow.edges) {
      insertEdge.run(workflow.id, edge.key, edge.from, edge.to,
        edge.condition == null ? null : JSON.stringify(edge.condition), Number(Boolean(edge.isDefault)));
    }
    const insertTrigger = database.prepare(`WITH input_row(workflow_id,trigger_key,trigger_type,source_id,config_json) AS (VALUES (?,?,?,?,?))
UPDATE cfg_workflow SET triggers_json=json_insert(triggers_json,'$[#]',json_object('trigger_key',(SELECT trigger_key FROM input_row),'trigger_type',(SELECT trigger_type FROM input_row),'source_id',(SELECT source_id FROM input_row),'config_json',(SELECT config_json FROM input_row))) WHERE id=(SELECT workflow_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS workflow_id,json_extract(j.value,'$.trigger_key') AS trigger_key,json_extract(j.value,'$.trigger_type') AS trigger_type,json_extract(j.value,'$.source_id') AS source_id,json_extract(j.value,'$.config_json') AS config_json FROM cfg_workflow o,json_each(o.triggers_json) j WHERE 1) WHERE workflow_id IS (SELECT workflow_id FROM input_row) AND trigger_key IS (SELECT trigger_key FROM input_row))`);
    for (const trigger of workflow.triggers ?? []) {
      insertTrigger.run(workflow.id, trigger.key, trigger.type, trigger.sourceId ?? null, JSON.stringify(trigger.config ?? {}));
    }
    const bind = database.prepare(`WITH input_row(employee_id,workflow_id) AS (VALUES (?,?))
UPDATE cfg_digital_employee SET workflow_ids=json_insert(workflow_ids,'$[#]',(SELECT workflow_id FROM input_row)) WHERE id=(SELECT employee_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS employee_id,j.value AS workflow_id FROM cfg_digital_employee o,json_each(o.workflow_ids) j WHERE 1) WHERE employee_id IS (SELECT employee_id FROM input_row) AND workflow_id IS (SELECT workflow_id FROM input_row))`);
    for (const employeeId of workflow.employeeIds) bind.run(employeeId, workflow.id);
    collectWorkflowSnapshot(database, workflow.id, workflow.enabled);
  });
}

export function readWorkflowConfig(database: DatabaseSync, id: string) {
  const workflow = database.prepare("SELECT * FROM cfg_workflow WHERE id=?").get(id);
  if (!workflow) throw new Error(`工作流不存在：${id}`);
  return {
    workflow,
    nodes: database.prepare(`SELECT * FROM (SELECT o.id AS workflow_id,json_extract(j.value,'$.node_key') AS node_key,json_extract(j.value,'$.name') AS name,json_extract(j.value,'$.node_type') AS node_type,json_extract(j.value,'$.business_task_id') AS business_task_id,json_extract(j.value,'$.executor_kind') AS executor_kind,json_extract(j.value,'$.agent_version_id') AS agent_version_id,json_extract(j.value,'$.executor_ref') AS executor_ref,json_extract(j.value,'$.sub_workflow_id') AS sub_workflow_id,json_extract(j.value,'$.input_mapping_json') AS input_mapping_json,json_extract(j.value,'$.config_json') AS config_json,json_extract(j.value,'$.agent_capability') AS agent_capability,json_extract(j.value,'$.human_gate_kind') AS human_gate_kind,json_extract(j.value,'$.human_gate_instruction') AS human_gate_instruction FROM cfg_workflow o,json_each(o.nodes_json) j WHERE 1) WHERE workflow_id=? ORDER BY node_key`).all(id),
    edges: database.prepare(`SELECT * FROM (SELECT o.id AS workflow_id,json_extract(j.value,'$.edge_key') AS edge_key,json_extract(j.value,'$.from_node_key') AS from_node_key,json_extract(j.value,'$.to_node_key') AS to_node_key,json_extract(j.value,'$.condition_json') AS condition_json,json_extract(j.value,'$.is_default') AS is_default FROM cfg_workflow o,json_each(o.edges_json) j WHERE 1) WHERE workflow_id=? ORDER BY edge_key`).all(id),
    triggers: database.prepare(`SELECT * FROM (SELECT o.id AS workflow_id,json_extract(j.value,'$.trigger_key') AS trigger_key,json_extract(j.value,'$.trigger_type') AS trigger_type,json_extract(j.value,'$.source_id') AS source_id,json_extract(j.value,'$.config_json') AS config_json FROM cfg_workflow o,json_each(o.triggers_json) j WHERE 1) WHERE workflow_id=? ORDER BY trigger_key`).all(id),
  };
}

function collectWorkflowSnapshot(database: DatabaseSync, rootId: string, requireEnabled: boolean) {
  const definitions = new Map<string, ReturnType<typeof readWorkflowConfig>>();
  const tasks = new Map();
  const agents = new Map();
  const ancestors = new Set<string>();
  function visit(workflowId: string) {
    if (ancestors.has(workflowId)) throw new Error(`专项工作流存在循环调用：${workflowId}`);
    if (definitions.has(workflowId)) return;
    const definition = readWorkflowConfig(database, workflowId);
    if (requireEnabled && (!definition.workflow.enabled || !definition.nodes.length)) {
      throw new Error(`工作流尚未启用或缺少节点：${workflowId}`);
    }
    ancestors.add(workflowId);
    for (const node of definition.nodes) {
      if (node.business_task_id) {
        tasks.set(node.business_task_id, database.prepare("SELECT * FROM biz_business_task WHERE id=?").get(node.business_task_id));
      }
      if (node.agent_version_id) {
        agents.set(node.agent_version_id, database.prepare(`SELECT * FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') WHERE id=?`).get(node.agent_version_id));
      }
      if (node.sub_workflow_id) visit(String(node.sub_workflow_id));
    }
    ancestors.delete(workflowId);
    definitions.set(workflowId, definition);
  }
  visit(rootId);
  return { format: 1, rootWorkflowId: rootId, definitions: Object.fromEntries(definitions),
    tasks: Object.fromEntries(tasks), agents: Object.fromEntries(agents) };
}

export function createConfiguredWorkflowRun(database: DatabaseSync, input: {
  workflowId: string; workItemId: string; assignmentId: string; contextSnapshotId: string; start?: boolean;
  prepare?: () => void;
}) {
  const create = () => {
    input.prepare?.();
    const assignment = database.prepare(`SELECT 1 FROM biz_assignment assignment
      JOIN cfg_digital_employee employee ON employee.id=assignment.employee_id AND employee.enabled=1
      JOIN (SELECT o.id AS employee_id,j.value AS workflow_id FROM cfg_digital_employee o,json_each(o.workflow_ids) j WHERE 1) binding ON binding.employee_id=assignment.employee_id
      JOIN run_context_snapshot context ON context.work_item_id=assignment.work_item_id
      WHERE assignment.id=? AND assignment.work_item_id=? AND binding.workflow_id=? AND context.id=?
        AND assignment.ended_at IS NULL`).get(input.assignmentId, input.workItemId, input.workflowId, input.contextSnapshotId);
    if (!assignment) throw new Error('事项、分派、上下文或员工工作流绑定无效');
    const snapshot = collectWorkflowSnapshot(database, input.workflowId, true);
    if (input.start) validateRunnableConfiguration(snapshot);
    const workflowKey = String(snapshot.definitions[input.workflowId].workflow.workflow_key);
    const runId = randomUUID();
    const now = Date.now();
    database.prepare(`INSERT INTO run_execution(id,work_item_id,context_snapshot_id,assignment_id,status,created_at)
      VALUES (?,?,?,?,?,?)`).run(runId, input.workItemId, input.contextSnapshotId, input.assignmentId,
      input.start ? 'queued' : 'paused', now);
    database.prepare(`WITH input_row(run_id,workflow_key,source_kind,snapshot_json,captured_at) AS (VALUES (?,?,'current_config',?,?))
UPDATE run_execution SET flow_workflow_key=(SELECT workflow_key FROM input_row),flow_source_kind=(SELECT source_kind FROM input_row),flow_snapshot_json=(SELECT snapshot_json FROM input_row),flow_captured_at=(SELECT captured_at FROM input_row) WHERE id=(SELECT run_id FROM input_row) AND NOT (flow_workflow_key IS NOT NULL)`)
      .run(runId, workflowKey, JSON.stringify(snapshot), now);
    return runId;
  };
  return database.isTransaction ? create() : workflowTransaction(database, create);
}

export function readWorkflowRunSnapshot(database: DatabaseSync, runId: string) {
  const snapshot = database.prepare(`SELECT * FROM (SELECT id AS run_id,flow_workflow_key AS workflow_key,flow_source_kind AS source_kind,flow_snapshot_json AS snapshot_json,flow_captured_at AS captured_at FROM run_execution WHERE flow_workflow_key IS NOT NULL) WHERE run_id=?`).get(runId);
  if (!snapshot) throw new Error(`运行配置快照不存在：${runId}`);
  return { workflowKey: snapshot.workflow_key, sourceKind: snapshot.source_kind,
    capturedAt: snapshot.captured_at, config: JSON.parse(String(snapshot.snapshot_json)) };
}
export function canStartConfiguredWorkflow(database: DatabaseSync, workflowId: string) {
  try {
    const snapshot = collectWorkflowSnapshot(database, workflowId, true);
    if (!snapshot.definitions[workflowId].nodes.length) return false;
    validateRunnableConfiguration(snapshot);
    return true;
  } catch (error) {
    if ((error as {code?:string}).code?.includes('SQLITE')) throw error;
    return false;
  }
}
