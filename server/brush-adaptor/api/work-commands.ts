import { resolveReview, resolveDecision, supersedeReviews } from '../../brush-engine/common/attention/index';
import { acquireContext, routeProjects } from '../../brush-engine/common/context/index';
import { findSource } from '../../brush-engine/common/connector/index';
import {writeRows} from '../../brush-infrastructure/outadaptor/repository/changes.js';
import {checkSnapshot} from '../../brush-engine/common/authorization-evidence/index';
import {checkChildren} from '../../brush-engine/execution/workflow/freeze.js';
import {scheduleFeedback} from '../../brush-engine/business/requirement/schedule-feedback.js';
import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Hono } from 'hono';
import { hashText } from '../../brush-infrastructure/observability/events.js';
import { createStudioEntry, StudioError } from './studio';
import { meetingWorkflow, queueProjectDelegation } from '../../brush-engine/execution/runtime/project-delegation.js';
import { fileURLToPath } from 'node:url';
import { ProjectDirectoryError } from '../../brush-infrastructure/outadaptor/context/project-directory.js';
import { deleteQueueEntry, QueueDeleteError } from './queue-delete';
import { deleteConfiguration } from './config-delete';
import { applyGoalCommand, goalLifecycleStatus, GoalError, submitAcceptedContent } from '../../brush-engine/business/goal/legacy';
import { confirmPlan, recordGoalDecision, proposePlan } from '../../brush-engine/business/goal/lifecycle';
import { assess } from '../../brush-application/usecase/goal/assessment';
import { answerAssessment } from '../../brush-engine/business/goal/assessment';
import { planOutline, confirmOutline } from '../../brush-engine/business/goal/outline';
import { planStage, startPlan } from '../../brush-engine/business/goal/stage-planning';
import { dispatchIsCurrent } from '../../brush-engine/business/goal/progression';
import { executeChatGoal } from '../../brush-application/usecase/goal/chat';
import { executeChatConfiguration, runConfigurationReviewPilot } from '../../brush-application/usecase/workitem/chat-configuration';
import { queueDeliveryRetry } from '../../brush-engine/execution/acceptance/delivery-retry.js';
import { transaction } from '../../brush-infrastructure/persistence/sqlite/transaction';

const operator = 'local-user';
class CommandError extends Error {}
function audit(database: DatabaseSync, action: string, kind: string, id: string, detail: object) {
  database.prepare("INSERT INTO log_audit(actor,action,target_kind,target_id,detail_json,occurred_at) VALUES (?,?,?,?,?,?)")
    .run(operator, action, kind, id, JSON.stringify(detail), Date.now());
}
function value(input: Record<string, unknown>, key: string, max: number) {
  const entry = typeof input[key] === 'string' ? input[key].trim() : '';
  if (!entry || entry.length > max) throw new CommandError(`请填写有效的 ${key}（最多 ${max} 字符）。`);
  return entry;
}
function requireProject(database: DatabaseSync, id: string) {
  if (!database.prepare("SELECT 1 FROM biz_project WHERE id=? AND archived_at IS NULL").get(id)) throw new CommandError('请选择有效的项目空间。');
}
function requireGoalProject(database: DatabaseSync, goalId: string, projectId: string) {
  if (goalLifecycleStatus(database, goalId) === 'paused') throw new CommandError('目标已暂停，请先恢复目标。');
  if (!database.prepare(`SELECT 1 FROM biz_goal g JOIN (SELECT o.id AS goal_id,json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.reference') AS reference,json_extract(j.value,'$.label') AS label FROM biz_goal o,json_each(o.contexts_json) j WHERE 1 AND json_extract(j.value,'$._type')='reference') r ON r.goal_id=g.id
    WHERE g.id=? AND g.status<>'cancelled' AND g.owner=? AND r.kind='project' AND r.reference=?`).get(goalId, operator, projectId)) {
    throw new CommandError('请选择目标上下文已关联的项目。');
  }
}

function archiveGoalMeeting(database: DatabaseSync, input: Record<string, unknown>) {
  const goalId = value(input, 'goalId', 120), projectId = value(input, 'projectId', 120);
  const title = value(input, 'title', 120), source = value(input, 'source', 200);
  const document = URL.parse(source);
  if (!document || document.protocol !== 'https:' || document.username || document.password) throw new CommandError('请输入有效的 HTTPS 文档链接。');
  requireGoalProject(database, goalId, projectId);
  requireProject(database, projectId);
  const sourceUrl = document.href;
  const prior = database.prepare(`SELECT c.id AS caseId FROM run_diagnosis c JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id
    JOIN run_context_snapshot s ON s.id=r.context_snapshot_id WHERE r.workflow_version_id=?
    AND json_extract(s.manifest_json,'$.goalId')=? AND json_extract(s.manifest_json,'$.projectId')=?
    AND json_extract(s.manifest_json,'$.meetingSource')=? ORDER BY r.created_at DESC LIMIT 1`)
    .get(meetingWorkflow, goalId, projectId, sourceUrl);
  if (prior) return { ...prior, reused: true };
  const id = randomUUID(), description = `归档会议纪要 ${sourceUrl}`;
  database.prepare(`INSERT INTO biz_work_item(id,project_id,title,purpose,scope,owner,status,created_at) VALUES (?,?,?,?,?,?,'pending',?)`)
    .run(id, projectId, title, description, 'goal-meeting', operator, Date.now());
  return queueProjectDelegation(database, id, projectId, description, operator, meetingWorkflow, { goalId, meetingSource: sourceUrl });
}

function delegate(database: DatabaseSync, input: Record<string, unknown>) {
  const project = value(input, 'projectId', 120), description = value(input, 'description', 120), id = value(input, 'requestId', 36);
  const problemCategory = input.problemCategory ?? null;
  if (problemCategory !== null && problemCategory !== 'troubleshooting_consultation') throw new CommandError('问题类型无效。');
  const goalId = input.goalId === undefined ? null : value(input, 'goalId', 120);
  if (goalId) requireGoalProject(database, goalId, project);
  const inputs = { ...(problemCategory ? { problemCategory } : {}), ...(goalId ? { goalId } : {}) };
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new CommandError('交办标识无效。');
  requireProject(database, project);
  const prior = database.prepare(`SELECT project_id,purpose,scope,status FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) WHERE id=?`).get(id);
  if (prior) {
    if (prior.project_id !== project || prior.purpose !== description || prior.scope !== 'manual-delegation') throw new CommandError('交办标识已被使用。');
    const execution = database.prepare(`SELECT cases.id AS caseId,cases.signal_id AS signalId,
      json_extract(context.manifest_json,'$.problemCategory') AS category,json_extract(context.manifest_json,'$.goalId') AS goalId
      FROM run_diagnosis cases JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) AS run_workflow_execution ON run_workflow_execution.id=cases.run_id
      JOIN run_context_snapshot context ON context.id=run_workflow_execution.context_snapshot_id WHERE cases.work_item_id=?`).get(id);
    if (execution && (execution.category !== problemCategory || execution.goalId !== goalId)) throw new CommandError('交办标识已被使用。');
    if (execution) return { id, caseId: execution.caseId, signalId: execution.signalId };
    return { id, ...(prior.status === 'pending' ? queueProjectDelegation(database, id, project, description, operator, undefined, inputs) : null) };
  }
  database.prepare(`INSERT INTO biz_work_item(id,project_id,title,purpose,scope,owner,status,created_at) VALUES (?,?,?,?,?,?,'pending',?)`)
    .run(id, project, description, description, 'manual-delegation', operator, Date.now());
  audit(database, 'work.delegated', 'work_item', id, { projectId: project });
  const execution = queueProjectDelegation(database, id, project, description, operator, undefined, inputs);
  return { id, ...execution };
}
function accept(database: DatabaseSync, caseId: string, attentionId: string, rejectionReason?: string, scope?: unknown) {
  const verdict = rejectionReason ? 'rejected' : 'accepted';
  const work = database.prepare(`SELECT w.id,w.version,w.status,c.status AS diagnosis_status,c.result_json,c.run_id,
      a.status AS attention_status,a.response_acceptance_id,a.subject_version,a.superseded_at,a.delivery_snapshot_id
    FROM biz_attention a JOIN run_diagnosis c ON c.id=a.case_id
    JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=c.work_item_id AND w.id=a.work_item_id
    WHERE a.id=? AND c.id=? AND a.assignee_id=? AND w.owner=a.assignee_id`)
    .get(attentionId, caseId, operator);
  if (!work) throw new CommandError('关注项已失效或当前用户无权处理，请重新查看。');
  const choosing = database.prepare("SELECT 1 FROM biz_goal_dispatch WHERE work_id=? AND json_extract(contract_json,'$.intent.decision')='choose'").get(work.id);
  if (choosing && !rejectionReason) {
    const choices=JSON.parse(String(work.result_json || '{}'))?.choices;
    if (typeof scope!=='string' || !Array.isArray(choices) || !choices.includes(scope))
      throw new CommandError('请在目标推进全景中选择当前交付列出的一个候选项。');
  }
  if (work.attention_status === 'Resolved') {
    const prior = database.prepare("SELECT id,decided_at,delivery_snapshot_id,verdict,reason FROM biz_acceptance WHERE id=?").get(work.response_acceptance_id);
    if (prior?.verdict !== verdict || (choosing && !rejectionReason && prior.reason!==scope) || (rejectionReason && prior.reason !== rejectionReason)) throw new CommandError('这份交付已处理，请查看最新状态。');
    return prior;
  }
  if (work.superseded_at !== null || work.subject_version !== work.version || !work.delivery_snapshot_id) throw new CommandError('交付已更新，请重新查看。');
  if (!dispatchIsCurrent(database,String(work.id))) throw new CommandError('目标、授权或执行时段已变化，请先核对当前计划。');
  if (work.status !== 'awaiting_acceptance' || work.diagnosis_status !== 'completed' || !work.result_json) throw new CommandError('当前事项不具备验收条件。');
  if (!rejectionReason && database.prepare("SELECT 1 FROM biz_goal_dispatch WHERE work_id=? AND json_extract(contract_json,'$.intent.reviewSkillId') IS NOT NULL").get(work.id)) {
    const result=JSON.parse(String(work.result_json));
    const review=result.reviewHistory?.at(-1);
    if (review?.verdict!=='pass' || review.hash!==hashText(result.recommendation))
      throw new CommandError('当前正文尚未通过独立复核，请查看复核意见并退回修改。');
  }
  const evidence = database.prepare(`SELECT json_extract(x.value,'$.evidenceId') AS id FROM (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') d,
    json_each(d.manifest_json,'$.evidence') x WHERE d.id=? AND json_extract(x.value,'$.verdict')='supports'`).all(work.delivery_snapshot_id);
  if (!rejectionReason && !evidence.length) throw new CommandError('交付快照缺少支持验收的诊断证据。');
  const id = randomUUID(), decided_at = Date.now();
  writeRows(database, database.prepare(`INSERT INTO biz_acceptance(id,work_item_id,subject_version,verdict,decided_by,reason,decided_at,delivery_snapshot_id) VALUES (?,?,?,?,?,?,?,?) RETURNING *`), [id, work.id, work.version, verdict, operator, rejectionReason ?? (choosing ? String(scope) : '确认交付快照及关联证据'), decided_at, work.delivery_snapshot_id], checkSnapshot);
  const linkEvidence = database.prepare(`WITH input_row(acceptance_id,evidence_link_id) AS (VALUES (?,?))
UPDATE biz_acceptance SET evidence_ids=json_insert(evidence_ids,'$[#]',(SELECT evidence_link_id FROM input_row)) WHERE id=(SELECT acceptance_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS acceptance_id,j.value AS evidence_link_id FROM biz_acceptance o,json_each(o.evidence_ids) j WHERE 1) WHERE acceptance_id IS (SELECT acceptance_id FROM input_row) AND evidence_link_id IS (SELECT evidence_link_id FROM input_row))`);
  for (const item of evidence) linkEvidence.run(id, item.id);
  const runId = rejectionReason
    ? queueDeliveryRetry(database, work.id, caseId, work.run_id, work.delivery_snapshot_id, rejectionReason)
    : null;
  if (!rejectionReason) {
    recordGoalDecision(database,String(work.run_id),attentionId,scope);
    database.prepare("UPDATE biz_work_item SET status='completed' WHERE id=?").run(work.id);
    submitAcceptedContent(database,String(work.run_id));
  }
  resolveReview(database,attentionId,id,decided_at);
  const event = rejectionReason ? 'work.returned' : 'work.accepted';
  audit(database, event, 'work_item', String(work.id), { acceptanceId: id, caseId, deliverySnapshotId: work.delivery_snapshot_id, runId });
  database.prepare(`INSERT INTO log_timeline(stream,legacy_sequence,event_key,work_item_id,invocation_id,type,payload_json,occurred_at) VALUES('application',NULL,?,?,NULL,?,?,?)`)
    .run(`acceptance:${id}`, work.id, event, JSON.stringify({ acceptanceId: id, runId }), decided_at);
  return { id, decided_at, delivery_snapshot_id: work.delivery_snapshot_id, runId };
}
function dismissAttention(database: DatabaseSync, attentionId: string) {
  const prior = database.prepare(`SELECT 1 FROM log_audit e JOIN biz_attention a ON a.id=e.target_id
    LEFT JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=a.work_item_id LEFT JOIN biz_goal g ON g.id=a.goal_id
    WHERE e.actor=? AND e.action='attention.dismissed' AND e.target_kind='attention_item' AND a.id=?
      AND a.assignee_id=e.actor AND a.subject_version=COALESCE(w.version,g.version)
      AND COALESCE(w.owner,g.owner)=e.actor AND COALESCE(w.status,g.status)='cancelled'`).get(operator, attentionId);
  if (prior) return { id: attentionId };
  const attention = database.prepare(`SELECT a.work_item_id,a.goal_id FROM biz_attention a
    LEFT JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=a.work_item_id
    LEFT JOIN biz_goal g ON g.id=a.goal_id
    WHERE a.id=? AND a.assignee_id=? AND a.status='Pending' AND a.superseded_at IS NULL
    AND ((w.owner=a.assignee_id AND w.version=a.subject_version AND w.status='awaiting_acceptance')
      OR (g.owner=a.assignee_id AND g.version=a.subject_version AND g.status='awaiting_acceptance'))`).get(attentionId, operator);
  if (!attention) throw new CommandError('关注项已失效或当前用户无权处理，请重新查看。');
  if (attention.work_item_id) {
    database.prepare("UPDATE biz_work_item SET status='cancelled' WHERE id=?").run(attention.work_item_id);
  } else {
    database.prepare("UPDATE biz_goal SET status='cancelled' WHERE id=?").run(attention.goal_id);
  }
  supersedeReviews(database,{id:attentionId});
  audit(database, 'attention.dismissed', 'attention_item', attentionId, {});
  return { id: attentionId };
}
function dismissSignal(database: DatabaseSync, id: string) {
  const closed = database.prepare(`SELECT 1 FROM (SELECT sequence AS rowid,id,routed_source AS source_id,external_event_id,content_hash,payload_ref,received_at,status FROM run_signal WHERE external_event_id IS NOT NULL) s JOIN log_audit a ON a.target_id=s.id
    WHERE s.id=? AND s.status='ignored' AND a.target_kind='signal' AND a.action='signal.dismissed'`).get(id);
  if (closed) return { id };
  const result = database.prepare(`UPDATE run_signal SET status='ignored' WHERE id=? AND status='needs_input'
    AND (SELECT json_extract(detail_json,'$.outcome') FROM log_audit
      WHERE target_kind='signal' AND target_id=run_signal.id AND action='signal.routing.completed'
      ORDER BY sequence DESC LIMIT 1)='human'
    AND NOT EXISTS (SELECT 1 FROM (SELECT json_extract(j.value,'$.signal_id') AS signal_id,o.id AS work_item_id,json_extract(j.value,'$.reason') AS reason,json_extract(j.value,'$.linked_by') AS linked_by FROM biz_work_item o,json_each(o.signal_links_json) j WHERE 1) WHERE signal_id=run_signal.id)`).run(id);
  if (result.changes !== 1) throw new CommandError('这条信号已不在等待人工决定，请刷新后查看。');
  audit(database, 'signal.dismissed', 'signal', id, {});
  return { id };
}

function addSource(database: DatabaseSync, input: Record<string, unknown>) {
  const name = value(input, 'name', 80), project = value(input, 'projectId', 120);
  const scope = value(input, 'externalScope', 200);
  requireProject(database, project);
  if (database.prepare(`SELECT 1 FROM cfg_signal_source s JOIN (SELECT o.id AS source_id,json_extract(j.value,'$.project_id') AS project_id,json_extract(j.value,'$.credential_hash') AS credential_hash,json_extract(j.value,'$.mode') AS mode FROM cfg_signal_source o,json_each(o.bindings_json) j WHERE 1) b ON b.source_id=s.id
    WHERE b.project_id=? AND s.external_scope=? AND b.mode='live'`).get(project, scope)) throw new CommandError('当前空间已登记此来源。');
  const id = randomUUID(), token = randomBytes(32).toString('hex');
  database.prepare(`INSERT INTO cfg_signal_source(id,name,skill_path,external_scope,credential_ref,enabled) VALUES (?,?,?,?,NULL,1)`).run(id, name, 'webhook-inbound', scope);
  database.prepare(`WITH input_row(source_id,project_id,credential_hash,mode) AS (VALUES (?,?,?,'live'))
UPDATE cfg_signal_source SET bindings_json=json_insert(bindings_json,'$[#]',json_object('project_id',(SELECT project_id FROM input_row),'credential_hash',(SELECT credential_hash FROM input_row),'mode',(SELECT mode FROM input_row))) WHERE id=(SELECT source_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS source_id,json_extract(j.value,'$.project_id') AS project_id,json_extract(j.value,'$.credential_hash') AS credential_hash,json_extract(j.value,'$.mode') AS mode FROM cfg_signal_source o,json_each(o.bindings_json) j WHERE 1) WHERE source_id IS (SELECT source_id FROM input_row))`).run(id, project, hashText(token));
  audit(database, 'source.registered', 'signal_source', id, { projectId: project, externalScope: scope });
  return { id, token, path: '/api/signals/webhook' };
}
export function registerWorkCommands(app: Hono, database: DatabaseSync) {
  app.post('/api/commands/:command', async context => {
    const command = context.req.param('command');
    if (command === 'remove-attention-card') {
      const input = await context.req.json().catch(() => null);
      const id = input?.id;
      if (typeof id !== 'string' || !/^[a-f0-9-]{36,64}$/.test(id)) {
        return context.json({ message: '关注项标识无效。' }, 400);
      }
      const exists = database.prepare(`SELECT 1 FROM biz_attention WHERE id=?1 AND assignee_id=?2
        UNION ALL SELECT 1 FROM biz_decision d JOIN biz_work_item w ON w.id=d.work_item_id WHERE d.id=?1 AND w.owner=?2
        UNION ALL SELECT 1 FROM run_diagnosis c JOIN biz_work_item w ON w.id=c.work_item_id WHERE c.id=?1 AND w.owner=?2
        UNION ALL SELECT 1 FROM run_signal WHERE id=?1 AND status='needs_input'
        UNION ALL SELECT 1 FROM run_job WHERE id=?1 AND input_id IS NOT NULL
        UNION ALL SELECT 1 FROM biz_work_item WHERE id=?1 AND input_id IS NOT NULL LIMIT 1`).get({1: id, 2: operator});
      if (!exists) return context.json({ message: '找不到这条关注项。' }, 404);
      transaction(database, () => {
        if (!database.prepare(`SELECT 1 FROM log_audit WHERE actor=? AND action='attention.card_removed'
          AND target_kind='attention_card' AND target_id=?`).get(operator, id)) {
          audit(database, 'attention.card_removed', 'attention_card', id, {});
        }
      });
      return context.json({ id });
    }
    if (!['context-lookup','retry-execution', 'delegate', 'meeting-to-goal', 'accept', 'return-delivery', 'answer-work-review', 'dismiss-attention', 'dismiss-signal', 'add-source', 'register-studio', 'rename-project', 'delete-configuration', 'delete-queue-entry', 'goal', 'chat-goal', 'chat-configuration', 'sso-card-observation', 'run-configuration-review'].includes(command)) return context.json({ error: 'UNKNOWN_COMMAND' }, 404);
    if (!context.req.header('content-type')?.startsWith('application/json')) return context.json({ message: '需要 JSON 请求。' }, 415);
    const input = await context.req.json().catch(() => null);
    if (!input || typeof input !== 'object' || Array.isArray(input)) return context.json({ message: '请求格式无效。' }, 400);
    try {
      if (command === 'context-lookup') {
        const query=value(input,'query',120);
        if (input.source==='projects') return context.json({matches:routeProjects(database,query)});
        const source=findSource(input.source);
        if (!source) throw new CommandError('请指定可用的查询来源。');
        try {
          const result=await acquireContext(database,source,query,{},()=>{});
          return context.json({receipt:result.receipt,documents:result.documents});
        } catch (error) { throw new CommandError((error as Error).message); }
      }
      if (command === 'goal' && (input.action === 'acquire-context' || input.action === 'assess'))
        return context.json(await assess(database,input));
      if (command === 'goal' && input.action === 'plan-outline') return context.json(await planOutline(database,input));
      if (command === 'goal' && input.action === 'plan-stage') return context.json(await planStage(database,input));
      if (command === 'goal' && input.action === 'propose-plan') return context.json(await proposePlan(database, input));
      return context.json(transaction(database, () => {
        if (command === 'goal') {
          if (input.action === 'answer-assessment') return answerAssessment(database,input);
          if (input.action === 'confirm-outline') return confirmOutline(database,input);
          if (input.action === 'start-plan') return startPlan(database,input);
          if (input.action === 'adopt-plan') return confirmPlan(database, input);
          const result = applyGoalCommand(database, input);
          audit(database, 'goal.' + input.action, 'goal', result.id, result.operation ?? { version: input.version, criterionId: input.criterionId });
          return result;
        }
        if (command === 'chat-goal') return executeChatGoal(database, input);
        if (command === 'chat-configuration') return executeChatConfiguration(database, input);
        if (command === 'run-configuration-review') {
          if (input.confirmed !== true) throw new CommandError('请确认试跑。');
          return runConfigurationReviewPilot(database);
        }
        if (command === 'retry-execution') {
          const caseId = value(input, 'caseId', 120);
          const runId = value(input, 'runId', 120);
          const failed = database.prepare(`SELECT c.work_item_id, r.workflow_version_id FROM run_diagnosis c
            JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=c.work_item_id
            WHERE c.id=? AND c.run_id=? AND c.status='failed' AND w.owner=?`).get(caseId, runId, operator);
          if (!failed) throw new CommandError('执行状态已变化，请查看最新记录。');
          if (!dispatchIsCurrent(database,String(failed.work_item_id))) throw new CommandError('目标、授权或执行时段已变化，不能重试。');
          let description;
          if (input.correctedReview !== undefined) {
            const source = database.prepare(`SELECT w.project_id, json_extract(s.manifest_json,'$.goalId') AS goal_id
              FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r JOIN run_context_snapshot s ON s.id=r.context_snapshot_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=r.work_item_id
              JOIN biz_assignment a ON a.id=r.assignment_id JOIN cfg_digital_employee e ON e.id=a.employee_id AND e.retired_at IS NULL
              JOIN (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) p ON p.project_id=w.project_id AND p.employee_id=e.id
              WHERE r.id=? AND w.scope='manual-delegation' AND e.enabled=1
              AND json_extract(s.manifest_json,'$.project.contentOwner.id')=e.id`).get(runId);
            if (!source?.goal_id) throw new CommandError('只能修订已关联目标的内容核验。');
            requireGoalProject(database,String(source.goal_id),String(source.project_id));
            const active = database.prepare("SELECT 1 FROM biz_goal WHERE id=? AND version=? AND status='active'").get(source.goal_id,Number(input.goalVersion));
            if (!active) throw new CommandError('请核对当前目标版本。');
            description = value(input,'correctedReview',120);
          }
          const reason = description ? '按用户修订的事项范围重新核验。只读检查，不授权发布。' : '手动重试失败的执行';
          const retry = { runId: queueDeliveryRetry(database, failed.work_item_id, caseId, runId, null, reason, description) };
          audit(database, 'work.retry_requested', 'work_item', String(failed.work_item_id), { ...retry, previousRunId: runId, reason });
          return retry;
        }
        if (command === 'delegate') return delegate(database, input);
        if (command === 'meeting-to-goal') return archiveGoalMeeting(database, input);
        if (command === 'accept') return accept(database, value(input, 'caseId', 120), value(input, 'attentionId', 120), undefined, input.scope);
        if (command === 'answer-work-review') {
          const id = value(input, 'id', 120);
          const answer = value(input, 'answer', 2000);
          const result = database.prepare(`SELECT id FROM biz_decision
            WHERE id=? AND version=? AND kind='input' AND status='pending' AND json_extract(request_json,'$.category')='work_review'
            AND json_extract(request_json,'$.issueStatus')='pending'
            AND work_item_id IN (SELECT id FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) WHERE owner=? AND status NOT IN ('completed','cancelled'))`)
            .get(id,Number(input.version),operator);
          if (!result) throw new CommandError('该事项已变化或不属于你，请刷新后核对。');
          resolveDecision(database,id,Number(input.version),operator,{answer});
          audit(database,'work.review_answered','decision',id,{version:input.version});
          return {id};
        }
        if (command === 'dismiss-attention') return dismissAttention(database, value(input, 'attentionId', 120));
        if (command === 'dismiss-signal') return dismissSignal(database, value(input, 'signalId', 120));
        if (command === 'return-delivery') {
          const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
          if (!reason || reason.length > 2000) throw new CommandError('请填写打回原因（最多 2000 字）。');
          return accept(database, value(input, 'caseId', 120), value(input, 'attentionId', 120), reason);
        }
        if (command === 'rename-project') {
          const id = value(input, 'id', 120);
          requireProject(database, id);
          const name = value(input, 'name', 80);
          const purpose = input.purpose;
          if (purpose !== undefined && (typeof purpose !== 'string' || purpose.length > 1000)) {
            throw new CommandError('项目描述最多 1000 字符。');
          }
          database.prepare("UPDATE biz_project SET name=?,purpose=COALESCE(?,purpose),version=version+1 WHERE id=?")
            .run(name, purpose?.trim() ?? null, id);
          audit(database, purpose === undefined ? 'project.renamed' : 'project.updated', 'project', id, {});
          return { id };
        }
        if (command === 'delete-queue-entry') {
          const id = value(input, 'id', 120), kind = value(input, 'kind', 20);
          if (deleteQueueEntry(database, kind, id)) audit(database, 'queue_entry.deleted', kind, id, {});
          return { id };
        }
        if (command === 'delete-configuration') {
          const id = value(input, 'id', 120), kind = value(input, 'kind', 20);
          deleteConfiguration(database, kind, id);
          audit(database, 'configuration.deleted', kind, id, {});
          return { id };
        }
        if (command === 'register-studio') {
          const entry = createStudioEntry(database, input);
          audit(database, input.id === undefined ? 'studio.registered' : 'studio.updated', entry.kind, entry.id, {});
          return entry;
        }
        return addSource(database, input);
      }));
    } catch (error) {
      if (error instanceof CommandError || error instanceof QueueDeleteError || error instanceof StudioError || error instanceof ProjectDirectoryError || error instanceof GoalError) return context.json({ message: error.message }, 409);
      throw error;
    }
  });
}
