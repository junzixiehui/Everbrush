import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {checkChildren} from '../workflow/freeze.js';
import { deliveryGate, readyForDevelopment } from '../acceptance/stage-gate';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { workDiscoveryExecutor } from '../workflow/nodes';
import { discoverWork, storeWorkDiscoveries } from '../../triage/discovery/work-discovery';
import { readWorkflowRunSnapshot, workflowTransaction } from '../workflow/configuration';
import { readyWorkflowNodes, type NodeResult, type WorkflowEdge, type WorkflowNode } from '../../../brush-domain/workflow/service/graph';
import { requestWorkflowApproval } from '../workflow/approvals';
import { executeConfiguredAgent, prepareConfiguredAgent, recoverConfiguredAgent, type AgentWork } from '../workflow/agent';
import { ProjectDirectoryError } from '../../../brush-infrastructure/outadaptor/context/project-directory.js';
import { w06WorkingVersion } from '../../../brush-infrastructure/outadaptor/git/w06-worktree';
import { queueInterruptedW06 } from '../../business/requirement/w06-interruption-retry';

type Run = { id: string; work_item_id: string; project_id: string; context_snapshot_id: string; active: number };
type Step = { id: string; step_key: string; status: string; executor_ref: string | null; invocation_id: string | null; result_json: string | null };
type Graph = { nodes: WorkflowNode[]; edges: WorkflowEdge[] };
type Receipt = Parameters<typeof recoverConfiguredAgent>[2];
type Recovery = { step: Step; receipt: Receipt; run: Run };
type DiscoveryWork = { discoveryRun: Run; stepId: string };

function setRun(database: DatabaseSync, runId: string, status: string) {
  writeRows(database, database.prepare(`UPDATE run_execution SET status=?,version=version+1 WHERE id=? AND status<>? RETURNING *`), [status, runId, status], checkChildren);
}

export function tickConfiguredWorkflows(database: DatabaseSync) {
  const work = workflowTransaction(database, () => {
    queueInterruptedW06(database);
    const run = database.prepare(`SELECT r.id,r.work_item_id,w.project_id,r.context_snapshot_id,
      (a.ended_at IS NULL AND e.enabled=1 AND w.status<>'cancelled') AS active
      FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r JOIN (SELECT id AS run_id,flow_workflow_key AS workflow_key,flow_source_kind AS source_kind,flow_snapshot_json AS snapshot_json,flow_captured_at AS captured_at FROM run_execution WHERE flow_workflow_key IS NOT NULL) snapshot ON snapshot.run_id=r.id
      JOIN biz_assignment a ON a.id=r.assignment_id JOIN cfg_digital_employee e ON e.id=a.employee_id
      JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=r.work_item_id
      WHERE snapshot.source_kind='current_config' AND r.status IN ('queued','running')
      ORDER BY r.created_at,r.id LIMIT 1`).get() as Run | undefined;
    if (!run) return false;
    return advance(database, run);
  });
  if (typeof work === 'boolean') return work;
  if ('discoveryRun' in work) return runDiscovery(database, work);
  return 'receipt' in work ? reconcileAgent(database, work) : runAgent(database, work);
}

function readSteps(database: DatabaseSync, runId: string) {
  return database.prepare(`SELECT s.id,s.step_key,s.status,s.executor_ref,a.invocation_id,a.result_json FROM run_workflow_step s
    LEFT JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') a ON a.id=(SELECT id FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') WHERE step_id=s.id ORDER BY attempt_no DESC LIMIT 1)
    WHERE s.run_id=?`).all(runId) as Step[];
}

function stepResults(steps: Step[]) {
  return new Map<string, NodeResult>(steps.filter(step => step.status === 'succeeded')
    .map(step => [step.step_key, JSON.parse(step.result_json ?? '{}')]));
}

function advance(database: DatabaseSync, run: Run): boolean | AgentWork | Recovery | DiscoveryWork {
  if (!run.active) { setRun(database, run.id, 'cancelled'); return true; }
  const { config } = readWorkflowRunSnapshot(database, run.id);
  const graph: Graph = config.definitions[config.rootWorkflowId];
  const steps = readSteps(database, run.id);
  const running = steps.find(step => step.status === 'running');
  if (running) {
    if (running.executor_ref === workDiscoveryExecutor) return { discoveryRun: run, stepId: running.id };
    const receipt = JSON.parse(running.result_json ?? '{}').receipt;
    if (receipt) return { step: running, receipt, run };
    setRun(database, run.id, 'unknown');
    return true;
  }
  const results = stepResults(steps);
  const plan = readyWorkflowNodes(graph.nodes, graph.edges, results);
  const next = plan.ready[0];
  if (!next) { setRun(database, run.id, plan.complete ? 'succeeded' : 'failed'); return true; }
  const retry = (config.rootWorkflowId === 'delivery' && ['design', 'code', 'verification'].includes(next.node_key))
    ? steps.find(step => step.step_key === next.node_key && step.status === 'failed') : undefined;
  const stepId = retry?.id ?? randomUUID();
  const task = config.tasks[next.business_task_id];
  const context = database.prepare("SELECT manifest_json FROM run_context_snapshot WHERE id=?").get(run.context_snapshot_id);
  const input = JSON.parse(String(context?.manifest_json));
  const dependencies = Object.fromEntries(graph.edges.filter(edge => edge.to_node_key === next.node_key && plan.selected.has(edge.edge_key))
    .map(edge => [edge.from_node_key, results.get(edge.from_node_key)!]));
  if (retry) database.prepare("UPDATE run_workflow_step SET status='running' WHERE id=?").run(stepId);
  else database.prepare(`INSERT INTO run_workflow_step(id,run_id,step_key,status,executor_kind,executor_ref,agent_version_id)
    VALUES (?,?,?,'running',?,?,?)`).run(stepId, run.id, next.node_key, next.executor_kind,
    next.executor_kind === 'agent' ? null : next.executor_ref ?? next.node_key, next.agent_version_id);
  if (next.executor_kind === 'agent') {
    const agent = config.agents[next.agent_version_id!];
    setRun(database, run.id, 'running');
    try {
      if (config.rootWorkflowId==='delivery' && next.node_key==='code' && !readyForDevelopment(input.requirement?.stageHistory)) {
        throw new Error('研发准入缺少完整阶段依据，请先核对需求探索至研发准备的记录。');
      }
      const integration = next.node_key === 'verification' ? database.prepare(`SELECT request_json FROM biz_decision
        WHERE work_item_id=? AND status='resolved' AND decided_by='local-user'
          AND json_extract(request_json,'$.stepId')=? AND json_extract(answer_json,'$.effect')='continue'
          AND json_type(request_json,'$.integrationScope')='object' ORDER BY decided_at DESC LIMIT 1`).get(run.work_item_id, stepId) : undefined;
      return prepareConfiguredAgent(database, { runId: run.id, stepId, projectId: run.project_id,
        workItemId: run.work_item_id, contextSnapshotId: run.context_snapshot_id, agentVersionId: next.agent_version_id!,
        instructions: String(agent.instructions), input: { task: task.objective, context: input, dependencies,
          ...(retry ? { previousAttempt: JSON.parse(retry.result_json ?? '{}') } : {}),
          ...(integration ? { integrationScope: JSON.parse(String(integration.request_json)).integrationScope,
            approvedOperations: JSON.parse(String(integration.request_json)).instruction } : {}) },
        deliveryStage: config.rootWorkflowId === 'delivery' ? next.node_key as 'design' | 'code' | 'verification' : undefined });
    } catch (error) {
      if (!(error instanceof ProjectDirectoryError)) throw error;
      database.prepare("UPDATE run_workflow_step SET status='failed' WHERE id=?").run(stepId);
      setRun(database, run.id, 'failed');
      database.prepare(`INSERT INTO log_audit(actor,action,target_kind,target_id,detail_json,occurred_at)
        VALUES ('application','workflow.agent.blocked','run_step',?,?,?)`).run(stepId, JSON.stringify({ error: error.message }), Date.now());
      return true;
    }
  }
  const now = Date.now();
  database.prepare(`INSERT INTO run_attempt(channel,id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at) VALUES('step',?,?,1,NULL,NULL,?,?,?,NULL)`).run(randomUUID(), stepId, next.executor_kind, next.executor_ref ?? next.node_key, now);
  if (next.executor_ref === workDiscoveryExecutor) {
    setRun(database, run.id, 'running');
    return { discoveryRun: run, stepId };
  }
  const result = next.executor_kind === 'human' ? { passed: true } : { passed: false, error: '该系统执行器已不可用，请检查工作流配置。' };
  finishStep(database, run, graph, next, stepId, result, dependencies);
  return true;
}

async function runDiscovery(database: DatabaseSync, work: DiscoveryWork) {
  const run = work.discoveryRun;
  const context = database.prepare("SELECT manifest_json FROM run_context_snapshot WHERE id=?").get(run.context_snapshot_id);
  const { config } = readWorkflowRunSnapshot(database, run.id);
  const graph: Graph = config.definitions[config.rootWorkflowId];
  const node = graph.nodes.find(item => item.executor_ref === workDiscoveryExecutor)!;
  try {
    const batch = await discoverWork(database, run.project_id, String(JSON.parse(String(context?.manifest_json)).projectDirectory));
    workflowTransaction(database, () => {
      const active = database.prepare(`SELECT 1 FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r JOIN biz_assignment a ON a.id=r.assignment_id
        JOIN cfg_digital_employee e ON e.id=a.employee_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=r.work_item_id
        WHERE r.id=? AND r.status='running' AND a.ended_at IS NULL AND e.enabled=1 AND w.status<>'cancelled'`).get(run.id);
      if (!active) {
        database.prepare("UPDATE run_workflow_step SET status='cancelled' WHERE id=?").run(work.stepId);
        setRun(database, run.id, 'cancelled');
        return;
      }
      storeWorkDiscoveries(database, batch);
      finishStep(database, run, graph, node, work.stepId, { passed: true, scanned: batch.scanned,
        candidates: batch.changes.length, coverageGaps: batch.coverageGaps, receipts: batch.receipts }, {});
      database.prepare("UPDATE biz_work_item SET status='completed' WHERE id=?").run(run.work_item_id);
    });
  } catch (error) {
    workflowTransaction(database, () => {
      finishStep(database, run, graph, node, work.stepId, {
        passed: false, error: error instanceof Error ? error.message : '工作发现失败',
      }, {});
    });
  }
  return true;
}

function finishStep(database: DatabaseSync, run: Run, graph: Graph, node: WorkflowNode, stepId: string,
  result: NodeResult, dependencies: Record<string, NodeResult>) {
  const wait = result.passed && (node.executor_kind === 'human' || node.human_gate_kind);
  database.prepare(`UPDATE run_attempt SET result_json=?,finished_at=? WHERE channel='step' AND  id=(SELECT id FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') WHERE step_id=? ORDER BY attempt_no DESC LIMIT 1)`)
    .run(JSON.stringify(result), wait ? null : Date.now(), stepId);
  database.prepare("UPDATE run_workflow_step SET status=? WHERE id=?").run(wait ? 'blocked' : result.passed ? 'succeeded' : 'failed', stepId);
  if (wait) {
    requestWorkflowApproval(database, stepId, run.work_item_id, node,
      node.executor_kind === 'human' ? dependencies : { ...dependencies, [node.node_key]: result });
    setRun(database, run.id, 'waiting_input');
  } else {
    const complete = readyWorkflowNodes(graph.nodes, graph.edges, stepResults(readSteps(database, run.id))).complete;
    setRun(database, run.id, !result.passed ? 'failed' : complete ? 'succeeded' : 'running');
  }
}

function settleAgent(database: DatabaseSync, runId: string, stepId: string, value: NodeResult) {
  workflowTransaction(database, () => {
    const run = database.prepare(`SELECT r.id,r.work_item_id,w.project_id,r.context_snapshot_id,
      (r.status='running' AND a.ended_at IS NULL AND e.enabled=1 AND w.status<>'cancelled') AS active
      FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r JOIN biz_assignment a ON a.id=r.assignment_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=r.work_item_id
      JOIN cfg_digital_employee e ON e.id=a.employee_id WHERE r.id=?`).get(runId) as Run;
    const step = readSteps(database, runId).find(item => item.id === stepId)!;
    const { config } = readWorkflowRunSnapshot(database, runId);
    const graph: Graph = config.definitions[config.rootWorkflowId];
    const node = graph.nodes.find(item => item.node_key === step.step_key)!;
    const output = value.output as NodeResult | undefined;
    const verdict = config.rootWorkflowId === 'delivery'
      ? ({ design: 'reviewPassed', code: 'implementationPassed', verification: 'integrationPassed' } as Record<string, string>)[node.node_key]
      : undefined;
    type CommandReceipt = { exitCode: number | null };
    const receipt = value.receipt as { commandReceipts?: CommandReceipt[] } | undefined;
    const commands = (value.commandReceipts as CommandReceipt[] | undefined) ?? receipt?.commandReceipts;
    const authorization = database.prepare("SELECT authorization_json FROM run_agent_invocation WHERE id=?").get(step.invocation_id);
    const workspace = JSON.parse(String(authorization?.authorization_json ?? '{}'));
    let version: string | undefined;
    let versionError: string | undefined;
    if (run.active && verdict && workspace.operation === 'w06-local-worktree' && workspace.version) {
      try {
        version = w06WorkingVersion(workspace.directory, workspace.changeId, workspace.baseRevision);
        if (node.node_key === 'verification' && version !== workspace.version) versionError = '研发验收期间工作区版本发生变化。';
      } catch {
        versionError = '无法回读研发工作区版本。';
      }
    }
    const passed = typeof output?.summary === 'string' && !!output.summary.trim() && typeof output.recommendation === 'string'
      && !versionError && (!verdict || (output[verdict] === true && deliveryGate(node.node_key,output,String(step.invocation_id)) && !!output.recommendation.trim()
        && (node.node_key === 'design' || commands?.some(command => command.exitCode === 0))));
    database.prepare("UPDATE run_agent_invocation SET status=?,finished_at=? WHERE id=?")
      .run(passed && !value.deliveryError ? 'completed' : 'failed', Date.now(), step.invocation_id);
    if (!run.active) {
      database.prepare("UPDATE run_attempt SET result_json=?,finished_at=? WHERE channel='step' AND  invocation_id=?")
        .run(JSON.stringify({ ...value, passed, cancelled: true }), Date.now(), step.invocation_id);
      database.prepare("UPDATE run_workflow_step SET status='cancelled' WHERE id=?").run(stepId);
      writeRows(database, database.prepare(`UPDATE run_execution SET status='cancelled',version=version+1 WHERE id=? AND status='running' RETURNING *`), [run.id], checkChildren);
      return;
    }
    const results = stepResults(readSteps(database, run.id));
    const selected = readyWorkflowNodes(graph.nodes, graph.edges, results).selected;
    const dependencies = Object.fromEntries(graph.edges.filter(edge => edge.to_node_key === node.node_key && selected.has(edge.edge_key))
      .map(edge => [edge.from_node_key, results.get(edge.from_node_key)!]));
    finishStep(database, run, graph, node, stepId, { ...value, passed: passed && !value.deliveryError, version, ...(versionError ? { error: versionError } : {}) }, dependencies);
  });
}

async function runAgent(database: DatabaseSync, work: AgentWork) {
  try {
    const { output, ...receipt } = await executeConfiguredAgent(database, work);
    settleAgent(database, work.runId, work.stepId, { output, receipt });
  } catch (error) {
    const step = readSteps(database, work.runId).find(item => item.id === work.stepId)!;
    const attempt = JSON.parse(step.result_json ?? '{}');
    const executionError = error instanceof Error ? error.message : 'Codex 调用异常';
    if (attempt.receipt) {
      database.prepare("UPDATE run_attempt SET result_json=? WHERE channel='step' AND  invocation_id=?").run(
        JSON.stringify({ ...attempt, executionError }), work.invocationId);
    } else {
      workflowTransaction(database, () => {
        database.prepare("UPDATE run_agent_invocation SET status='unknown' WHERE id=?").run(work.invocationId);
        database.prepare("UPDATE run_attempt SET result_json=? WHERE channel='step' AND  invocation_id=?").run(
          JSON.stringify({ error: '未取得原 Codex 轮次回执，需要核对会话状态。' + executionError }), work.invocationId);
        setRun(database, work.runId, 'unknown');
      });
    } // 已知轮次由下一次调度回读，保留原节点和派发凭证。
    throw error;
  }
  return true;
}

async function reconcileAgent(database: DatabaseSync, recovery: Recovery) {
  const attempt = JSON.parse(recovery.step.result_json ?? '{}');
  const result = await recoverConfiguredAgent(database, recovery.run.project_id, recovery.receipt, attempt.executionError);
  if (!result) return false;
  settleAgent(database, recovery.run.id, recovery.step.id, result);
  return true;
}
