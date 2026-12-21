import {recoverRead} from '../../brush-engine/execution/runtime/evidence';
import {directAssessment} from '../../brush-engine/triage/routing/direct';
import {issueSubscriber} from '../../brush-engine/business/issue/index';
import { createServer } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { resolve, extname } from 'node:path';
import { Hono, type Context } from 'hono';
import { stream } from 'hono/streaming';
import { getRequestListener } from '@hono/node-server';
import { SignalService } from '../../brush-engine/signal/processing/service';
import { ExecutionService } from '../../brush-engine/execution/runtime/service';
import { SignalRegistry } from '../../brush-engine/signal/ingress/registry';
import { waitingSubscriber } from '../../brush-engine/common/waiting/index';
import { goalReviewSubscriber } from '../../brush-engine/business/goal/progression';
import { startEventListener } from '../../brush-infrastructure/events/subscriber';
import { supervisionSubscriber } from '../../brush-engine/supervision/subscriber';
import { startRecovery } from '../../brush-engine/supervision/recovery';
import { evolutionSubscriber, startLearningWorker } from '../../brush-engine/evolution/learning';
import { bodyLimit } from 'hono/body-limit';
import { validateSignal, receiveSignal } from '../../brush-engine/signal/ingress/legacy.js';

import { hashText, redact } from '../../brush-infrastructure/observability/events.js';
import { listCases, caseDetail, caseEvidence, caseArtifact, caseDeliveries, projectSessions } from './case-api.js';
import { readOverview } from '../../brush-application/usecase/workitem/overview';
import { readProjectContext } from '../../brush-infrastructure/outadaptor/context/project-context';
import { readStudio } from './studio';
import { evolutionEmployee } from '../../brush-engine/evolution/employee';
import { employeeHealth, inspectContracts, issueList } from '../../brush-engine/evolution/inspection';
import { registerEvolutionWorkbench, authorizeEvolution } from './evolution/workbench';
import { dispatchIssue,linkedWork } from '../../brush-engine/evolution/dispatch';
import { readToolbox, removeFromSkillList, reviewCapability } from '../../brush-application/usecase/toolbox/toolbox';
import { skillList } from '../../brush-application/usecase/toolbox/relations';
import { openToolboxSkillDirectory, readToolboxLocalSkill, resolveToolboxLocalSkill, ToolboxLocalError } from '../../brush-application/usecase/toolbox/toolbox-local';
import { translateSkillDocument } from '../../brush-application/usecase/skill/skill-translation';
import { listChatModels, readDefaultModel } from '../../brush-infrastructure/outadaptor/runtime/runtime-settings';
import { discoverLocalSkills, readLocalSkillDocument } from '../../brush-engine/common/skill/index';
import { discoverSkillMapInstallations } from '../../brush-application/usecase/skill/skill-map-discovery';
import { registerKnowledgeCards } from './knowledge';
import { SkillUninstallError, uninstallSkillInstallation } from '../../brush-application/usecase/skill/skill-uninstall';
import { collectMapSkill, parseSkillClassification, readSkillMap, saveSkillClassification, syncSkillMap, syncedDocument } from '../../brush-application/usecase/skill/skill-map';
import { listSkillFiles, listSkillTree, readSkillFile, SkillFileError } from '../../brush-application/usecase/skill/skill-files';
import { projectDirectoryQuery } from '../../brush-infrastructure/outadaptor/context/project-directory.js';
import { readGoal, readGoalArtifact, readGoals } from '../../brush-engine/business/goal/legacy';
import { readGoalPanorama } from '../../brush-application/usecase/goal/panorama';

import { registerWorkCommands } from './work-commands';
import { personalKnowledgeSettings, savePersonalKnowledgeSettings, readKnowledgeLibrary } from '../../brush-engine/common/knowledge/index';
import { readMarkdownKnowledge } from '../../brush-application/usecase/knowledge/markdown-knowledge';

import { authorizeRequirementDocument } from '../../brush-engine/business/requirement/requirement-document-permissions.js';
import { submitClarificationReply } from '../../brush-engine/business/requirement/requirement-clarification';
import { ProjectDirectoryError } from '../../brush-infrastructure/outadaptor/context/project-directory.js';
import { enqueueWebhookRouting, reclassifyFailedMeeting, retryWebhookRouting } from '../../brush-engine/triage/routing/webhook-routing.js';
import { registerScheduledTasksApi } from './automation';
import { queryWorkDiscoveries } from '../../brush-engine/triage/discovery/work-discovery';
import { registerProjectOverviewPreferences } from './project-overview-preferences';
import { registerProjectFiles } from './project-files';
import { registerEmployeeFiles } from './employee-files';
import { registerProjectChat } from './project-chat';
import { createConfiguredWorkflowRun } from '../../brush-engine/execution/workflow/configuration';
import { decideConfiguredWorkflow } from '../../brush-engine/execution/workflow/approvals';
import { queueInterruptedW06 } from '../../brush-engine/business/requirement/w06-interruption-retry';
import { storagePaths } from '../../brush-infrastructure/persistence/paths.js';
import { readCredential } from '../../brush-infrastructure/policy/credentials.js';
import { createUnifiedStorage, type V2Storage } from '../../brush-infrastructure/persistence/sqlite/storage';
import { registerV2Api } from './v2';

const MAX_BODY_BYTES = 65536;
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp' };
function equalSecret(actual: string, expected: string) {
  const first = Buffer.from(actual), second = Buffer.from(expected);
  return first.length === second.length && timingSafeEqual(first, second);
}
function configureSecurity(app: Hono, token: string) {
  app.use('*', async (context, next) => {
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(context.req.header('host') || '')) return context.json({ error: 'INVALID_HOST' }, 403);
    context.header('X-Content-Type-Options', 'nosniff');
    await next();
  });
  app.use('/api/*', async (context, next) => {
    context.header('Cache-Control', 'no-store');
    const bearer = equalSecret(context.req.header('authorization') || '', `Bearer ${token}`);
    const origin = context.req.header('origin');
    const fetchSite = context.req.header('sec-fetch-site');
    const sameOrigin = origin === `http://${context.req.header('host')}`;
    if ((origin && !sameOrigin) || fetchSite === 'cross-site' || fetchSite === 'same-site') {
      return context.json({ error: 'INVALID_ORIGIN' }, 403);
    }
    const browserAction = context.req.method === 'POST' && context.req.path.startsWith('/api/commands/') && sameOrigin;
    const signedSignalIngress = context.req.method === 'POST' && /^\/api\/v2\/signals\/ingress\/[^/]+$/.test(context.req.path);
    if (context.req.method !== 'GET' && !browserAction && !bearer && !signedSignalIngress) return context.json({ error: 'UNAUTHORIZED' }, 401);
    await next();
  });
  app.use('/api/*', bodyLimit({ maxSize: MAX_BODY_BYTES, onError: context => context.json({ error: 'BODY_TOO_LARGE' }, 413) }));
}
async function skillTranslationResponse(context: Context, database: DatabaseSync, root: string, content: string, markdown: boolean) {
  if (context.req.header('accept') !== 'application/x-ndjson') {
    return context.json(await translateSkillDocument(database, root, content, markdown));
  }
  context.header('Content-Type', 'application/x-ndjson; charset=utf-8');
  context.header('Cache-Control', 'no-store');
  return stream(context, async output => {
    let writes = Promise.resolve();
    const publish = (message: object) => {
      if (!output.aborted) writes = writes.then(async () => {
        if (!output.aborted) await output.writeln(JSON.stringify(message));
      }).catch(() => {});
    };
    try {
      const result = await translateSkillDocument(database, root, content, markdown, partial => publish({ type: 'partial', content: partial }));
      publish({ type: 'complete', ...result });
    } catch {
      publish({ type: 'error', message: '翻译失败，可以继续查看原文或稍后重试。' });
    }
    await writes;
  });
}

function studioSkillDirectories(database: DatabaseSync) {
  const projects = database.prepare("SELECT id FROM biz_project WHERE archived_at IS NULL").all();
  const directories = projects.map(project => database.prepare(projectDirectoryQuery).get(project.id)?.local_path).filter(Boolean).map(String);
  return [...new Set([process.cwd(), ...directories])];
}
function registerApi(app: Hono, database: DatabaseSync, token: string, root: string, storage: V2Storage) {
  registerEvolutionWorkbench(app,database,storage,root);
  registerKnowledgeCards(app, database, root, () => studioSkillDirectories(database));
  registerProjectOverviewPreferences(app, database);
  registerProjectFiles(app, database);
  registerEmployeeFiles(app, database, root);
  registerProjectChat(app, database, root);
  app.get('/api/settings/personal-knowledge', context => context.json(personalKnowledgeSettings(database)));
  app.post('/api/commands/personal-knowledge-settings', async context => {
    const input = await context.req.json().catch(() => null);
    try { return context.json(savePersonalKnowledgeSettings(database, input)); }
    catch (error) { return context.json({ message: error instanceof Error && 'code' in error ? '无法读取该本地目录。' : (error as Error).message }, 400); }
  });

  app.get('/api/personal/knowledge', async context => {
    try {
      const base = personalKnowledgeSettings(database);
      if (base.provider === 'local') return context.json(readKnowledgeLibrary(database, 'personal'));
      return context.json([]);
    } catch { return context.json({ message: '无法读取本地知识库。' }, 409); }
  });
  app.get('/api/projects/:id/knowledge', context => context.json(readKnowledgeLibrary(database, 'project', context.req.param('id'))));
  app.get('/api/personal/knowledge-entries', context => context.json(readMarkdownKnowledge(root, 'personal', context.req.query())));
  app.get('/api/projects/:id/knowledge-entries', context => {
    const projectId = context.req.param('id');
    const project = database.prepare("SELECT id FROM biz_project WHERE id=? AND owner='local-user' AND archived_at IS NULL").get(projectId);
    if (!project) return context.json({ error: 'NOT_FOUND' }, 404);
    return context.json(readMarkdownKnowledge(root, projectId, context.req.query()));
  });
  app.get('/api/settings/default-model', context => context.json({ model: readDefaultModel(database) }));
  app.get('/api/settings/chat-models', async context => {
    try {
      return context.json({ model: readDefaultModel(database), models: await listChatModels() });
    } catch {
      return context.json({ message: '模型列表暂时不可用，请重试。' }, 503);
    }
  });
  app.post('/api/commands/default-model', async context => {
    const body = await context.req.json().catch(() => null);
    const model = typeof body?.model === 'string' ? body.model.trim() : '';
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/.test(model)) {
      return context.json({ message: '请输入有效的模型 ID，最多 120 个字符。' }, 400);
    }
    database.prepare("UPDATE sys_setting SET default_model = ? WHERE id = 1").run(model);
    return context.json({ model: readDefaultModel(database) });
  });
  registerScheduledTasksApi(app, database);
  app.get('/api/work-discoveries', context => {
    const { kind, projectId, status, offset: rawOffset } = context.req.query();
    const offset = Number(rawOffset ?? 0);
    if ((kind && !['goal', 'todo', 'schedule'].includes(kind)) ||
      (status && !['proposed', 'closed'].includes(status)) || !Number.isSafeInteger(offset) || offset < 0) {
      return context.json({ message: '发现结果查询条件无效。' }, 400);
    }
    return context.json({ discoveries: queryWorkDiscoveries(database, { kind, projectId, status, offset }) });
  });
  app.post('/api/configured-workflow-runs', async context => {
    const input = await context.req.json().catch(() => null);
    const fields = ['workflowId', 'workItemId', 'assignmentId', 'contextSnapshotId'] as const;
    if (!input || fields.some(field => typeof input[field] !== 'string' ||
      !input[field].trim() || input[field].length > 120)) {
      return context.json({ message: '缺少有效的工作流、事项、承接或上下文。' }, 400);
    }
    try {
      const runId = createConfiguredWorkflowRun(database, {
        workflowId: input.workflowId, workItemId: input.workItemId, assignmentId: input.assignmentId,
        contextSnapshotId: input.contextSnapshotId, start: true,
      });
      return context.json({ runId, status: 'queued' }, 202);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const sqliteError = error as Error & { errcode?: number };
      const sqliteConstraint = 19;
      if (sqliteError.errcode !== undefined && (sqliteError.errcode & 255) !== sqliteConstraint) throw error;
      return context.json({ message: redact(error.message) }, 409);
    }
  });
  app.get('/api/configured-workflow-runs/:id', context => {
    if (!equalSecret(context.req.header('authorization') || '', `Bearer ${token}`)) {
      return context.json({ error: 'UNAUTHORIZED' }, 401);
    }
    const id = context.req.param('id');
    const run = database.prepare(`SELECT r.id,r.status,r.version,s.workflow_key FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r
      JOIN (SELECT id AS run_id,flow_workflow_key AS workflow_key,flow_source_kind AS source_kind,flow_snapshot_json AS snapshot_json,flow_captured_at AS captured_at FROM run_execution WHERE flow_workflow_key IS NOT NULL) s ON s.run_id=r.id AND s.source_kind='current_config' WHERE r.id=?`).get(id);
    if (!run) return context.json({ error: 'NOT_FOUND' }, 404);
    const steps = database.prepare(`SELECT s.step_key,s.status,a.result_json FROM run_workflow_step s
      LEFT JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') a ON a.step_id=s.id WHERE s.run_id=? ORDER BY a.started_at,a.attempt_no,a.id`).all(id);
    return context.json({ ...run, steps: steps.map(({ step_key, status, result_json }) =>
      ({ stepKey: step_key, status, result: result_json ? JSON.parse(String(result_json)) : null })) });
  });
  app.post('/api/commands/configured-workflow-approval', async context => {
    const input = await context.req.json().catch(() => null);
    if (typeof input?.id !== 'string' || !/^[a-f0-9-]{36}$/.test(input.id) ||
      typeof input.choice !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(input.choice) ||
      typeof input.reason !== 'string' || input.reason.length > 1000) {
      return context.json({ message: '审批决定格式无效。' }, 400);
    }
    const error = decideConfiguredWorkflow(database, input.id, input.choice, input.reason.trim());
    return error ? context.json({ message: error }, 409) : context.json({ status: 'resolved' });
  });
  app.post('/api/commands/retry-requirement-interruption', async context => {
    const input = await context.req.json().catch(() => null);
    if (typeof input?.runId !== 'string' || !/^[a-f0-9-]{36}$/.test(input.runId)) {
      return context.json({ message: '运行 ID 无效。' }, 400);
    }
    if (!queueInterruptedW06(database, input.runId)) return context.json({ message: '该运行当前不可手动重试。' }, 409);
    return context.json({ status: 'queued' });
  });
  app.get('/api/health', context => { database.prepare('SELECT 1').get(); return context.json({ status: 'ok', stage: 'diagnosis', routingEnabled: true, routingMode: 'webhook-and-registered-replay' }); });
  app.post('/api/signals/webhook', async context => {
    const payload = await context.req.json().catch(() => null);
    if (!payload || payload.triggerType === 'manual' || !validateSignal(payload)) return context.json({ error:'INVALID_SIGNAL' },400);
    if (payload.sourceId && !database.prepare('SELECT 1 FROM cfg_signal_source WHERE enabled=1 AND id=?').get(payload.sourceId))
      return context.json({error:'SOURCE_NOT_REGISTERED'},409);
    return context.json(receiveSignal(database, payload, (id: string) => enqueueWebhookRouting(database, id)), 202);
  });
  app.post('/api/commands/create-signal', async context => {
    const input = await context.req.json().catch(() => null);
    if (typeof input?.requestId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.requestId)
      || typeof input.content !== 'string' || (input.title !== undefined && typeof input.title !== 'string')) {
      return context.json({ message: '请输入有效的信号内容。' }, 400);
    }
    const payload = { schemaVersion: 1, triggerType: 'manual', sender: '手动新增',
      messageId: input.requestId, taskId: input.requestId, title: input.title?.trim() || undefined,
      content: input.content.trim(), links: [] };
    if (payload.content.length > 10000 || !validateSignal(payload)) {
      return context.json({ message: '请填写信号内容，标题最多 120 字，内容最多 10000 字。' }, 400);
    }
    return context.json(receiveSignal(database, payload, (id: string) => enqueueWebhookRouting(database, id)), 202);
  });
  app.post('/api/commands/retry-webhook-routing', async context => {
    const input = await context.req.json().catch(() => null);
    if (typeof input?.signalId !== 'string' || !/^[a-f0-9-]{36}$/.test(input.signalId)) return context.json({ message: '信号 ID 无效。' }, 400);
    if (input.reclassifyFailedMeeting === true) {
      const receipt = reclassifyFailedMeeting(database, input.signalId);
      return receipt ? context.json({ originalSignalId: input.signalId, ...receipt }, 202)
        : context.json({ message: '该信号没有可重新分流的归档失败执行。' }, 409);
    }
    if (!retryWebhookRouting(database, input.signalId)) return context.json({ message: '该信号不属于可重试的总控路由。' }, 409);
    return context.json({ signalId: input.signalId }, 202);
  });
  app.post('/api/commands/reply-requirement-clarification', async context => {
    const input = await context.req.json().catch(() => null);
    const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    if (typeof input?.caseId !== 'string' || !uuid.test(input.caseId)
      || typeof input.requestId !== 'string' || !uuid.test(input.requestId)
      || !Number.isSafeInteger(input.revision) || typeof input.answer !== 'string'
      || !input.answer.trim() || input.answer.trim().length > 8000) {
      return context.json({ message: '请填写需求澄清答复，最多 8000 字。' }, 400);
    }
    const receipt = submitClarificationReply(database, input.caseId, input.revision, input.requestId, input.answer.trim());
    return receipt ? context.json(receipt, 202) : context.json({ message: '澄清状态已变化，请刷新后核对。' }, 409);
  });
  app.post('/api/commands/authorize-requirement-document', async context => {
    if (!equalSecret(context.req.header('authorization') || '', `Bearer ${token}`)) {
      return context.json({ error: 'UNAUTHORIZED' }, 401);
    }
    const input = await context.req.json().catch(() => null);
    if (typeof input?.caseId !== 'string' || !/^[a-f0-9-]{36}$/.test(input.caseId)) return context.json({ message: '执行 ID 无效。' }, 400);
    const receipt = authorizeRequirementDocument(database, input.caseId, 'local-user');
    return receipt ? context.json(receipt, 202) : context.json({ message: '该执行当前不可授权续跑。' }, 409);
  });
  app.get('/api/signals', context => context.json(database.prepare(`SELECT id,CASE WHEN external_event_id IS NULL THEN source_id ELSE routed_source END AS source_id,
       json_extract(snapshot_json,'$.externalEventId') AS external_event_id,coalesce(status,'received') AS status,received_at
       FROM run_signal ORDER BY received_at DESC,sequence DESC LIMIT 100`).all()));
  app.get('/api/cases', context => context.json(listCases(database)));
  app.get('/api/projects/:id/sessions', context => context.json(projectSessions(database, context.req.param('id'))));
  app.get('/api/projects/:id/cases', context => context.json(listCases(database, context.req.param('id'))));
  app.get('/api/projects/:id/workspace', context => {
    const projectId = context.req.param('id');
    const pending = database.prepare(`SELECT w.id,w.project_id,w.title,w.status,w.scope,w.created_at
      FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w WHERE w.project_id=? AND NOT EXISTS(SELECT 1 FROM run_diagnosis c WHERE c.work_item_id=w.id)
      ORDER BY w.created_at DESC,w.id`).all(projectId);
    return context.json({ runs: listCases(database, projectId), pending });
  });
  app.get('/api/projects/:id/context', async context => {
    const materials = await readProjectContext(database, context.req.param('id'));
    return materials ? context.json(materials) : context.json({ error: 'PROJECT_NOT_FOUND' }, 404);
  });
  app.get('/api/projects/:id/requirement-materials', context => context.json(database.prepare(`
    SELECT m.goal_id,g.title AS goal_title,m.content_id,m.title,m.source_url FROM (SELECT json_extract(j.value,'$.project_id') AS project_id,o.id AS goal_id,json_extract(j.value,'$.content_id') AS content_id,json_extract(j.value,'$.title') AS title,json_extract(j.value,'$.source_url') AS source_url,json_extract(j.value,'$.archive_path') AS archive_path FROM biz_goal o,json_each(o.contexts_json) j WHERE 1 AND json_extract(j.value,'$._type')='meeting') m
    JOIN biz_goal g ON g.id=m.goal_id JOIN biz_project p ON p.id=m.project_id AND p.archived_at IS NULL
    WHERE m.project_id=? ORDER BY g.title,m.content_id DESC`).all(context.req.param('id'))));
  app.get('/api/overview', context => context.json(readOverview(database)));

  app.get('/api/project-overview', async context => {
    const path = process.env.EVERBRUSH_OVERVIEW_FILE;
    if (!path) return context.json({ markdown: '', latest: null }, 200, { 'Cache-Control': 'no-store' });
    try {
      const markdown = await readFile(path, 'utf8');
      const latest = database.prepare(`SELECT json_extract(c.result_json, '$.recommendation') AS brief,
        c.id AS caseId, c.finished_at AS finishedAt FROM run_diagnosis c
        JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=c.work_item_id
        WHERE w.project_id='everbrush' AND w.scope='scheduled-task'
          AND w.title='项目总览与内容维护每日提醒' AND c.status='completed'
          AND c.result_json IS NOT NULL ORDER BY c.finished_at DESC LIMIT 1`).get();
      return context.json({ markdown, latest }, 200, { 'Cache-Control': 'no-store' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return context.json({ message: '未找到项目总览。' }, 404);
    }
  });
  app.get('/api/studio', context => {
    const studio = readStudio(database);
    const handovers = storage.withDatabase(db => db.prepare(`SELECT w.id AS work_id,w.title,w.status AS work_status,
      i.id AS input_id, json_extract(e.detail_json,'$.employee') AS employee_id
      FROM run_execution_input i JOIN (SELECT id,input_id,title,criteria_json,status,revision,accepted_at,created_at FROM biz_work_item WHERE input_id IS NOT NULL) w ON w.input_id=i.id
      JOIN (SELECT coalesce(legacy_sequence,sequence) AS sequence,input_id,type AS kind,payload_json AS detail_json,occurred_at AS created_at FROM log_timeline WHERE stream='execution') e ON e.input_id=i.id AND e.kind='requirement_taken_over'
      JOIN (SELECT space_id,issue_id,requirement_id,source_json AS snapshot_json FROM biz_requirement WHERE space_id IS NOT NULL) s ON s.requirement_id=json_extract(i.snapshot_json,'$.handover.requirementId')
      WHERE w.status<>'completed' AND EXISTS(SELECT 1 FROM json_each((SELECT snapshot_json FROM (SELECT json_extract(snapshot_json,'$.requirement_id') AS requirement_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json FROM sys_object_version WHERE object_type='requirement')
        WHERE requirement_id=s.requirement_id ORDER BY revision DESC LIMIT 1),'$.workIds') WHERE value=w.id)
      ORDER BY i.created_at DESC`).all());
    const chats = storage.withDatabase(db => db.prepare(`SELECT count(*) AS n FROM (SELECT id,requirement_id,prompt,answer,status,error,created_at FROM run_conversation_turn WHERE channel='requirement')`).get());
    const routes = database.prepare("SELECT count(*) AS n FROM run_assessment WHERE decided_by IN ('总管数字员工','路由与规划员工','员工总管')").get();
    const people = studio.people.map(person => {
      const id = String(Reflect.get(person, 'id'));
      if (!['self-evolution','product-evolution'].includes(id)) return person;
      try {
        const definition = evolutionEmployee(database, root, storage, id);
        return { ...person, definition, profile: definition.profile, instructions: definition.instructionRef.instructions };
      } catch (error) { return { ...person, instructionError: String(error) }; }
    });
    return context.json({...studio, people, chatCount: chats?.n, routeCount: routes?.n, employeeWork: [
      ...handovers.map(item => ({...item,run_status:null,case_id:null})), ...studio.employeeWork,
    ]});
  });
  app.get('/api/studio/toolbox', context => context.json(skillList(database)));
  const toolboxLocalSkill = (id: string) => readToolboxLocalSkill(database, studioSkillDirectories(database), id);
  app.get('/api/studio/toolbox/:id/local', async context => {
    try {
      if (context.req.query('view') === 'location') {
        const { path } = await resolveToolboxLocalSkill(database, studioSkillDirectories(database), context.req.param('id'));
        return context.json({ path });
      }
      return context.json(await toolboxLocalSkill(context.req.param('id')));
    } catch (error) {
      if (error instanceof ToolboxLocalError) return context.json({ message: error.message }, error.status);
      return context.json({ message: '无法读取本地技能，请重试。' }, 503);
    }
  });
  app.post('/api/commands/toolbox/:id/local/open', async context => {
    try {
      const { directory } = await toolboxLocalSkill(context.req.param('id'));
      await openToolboxSkillDirectory(directory);
      return context.json({ opened: true });
    } catch (error) {
      if (error instanceof ToolboxLocalError) return context.json({ message: error.message }, error.status);
      return context.json({ message: '无法在访达中打开技能目录，请重试。' }, 503);
    }
  });
  app.post('/api/commands/toolbox/:id/local/translate', async context => {
    try {
      const { content, needsTranslation } = await toolboxLocalSkill(context.req.param('id'));
      if (!needsTranslation) return context.json({ message: '该技能无需翻译。' }, 422);
      return await skillTranslationResponse(context, database, root, content, true);
    } catch (error) {
      if (error instanceof ToolboxLocalError) return context.json({ message: error.message }, error.status);
      return context.json({ message: '全文翻译失败。可以继续查看原文，或稍后重试。' }, 503);
    }
  });
  app.get('/api/studio/toolbox/evidence/:name', async context => {
    const name = context.req.param('name');
    const mime = name === 'expression-frameworks.mp4' ? 'video/mp4' : name === 'qwen3-tts-preview.wav' ? 'audio/wav' : null;
    if (!mime) return context.json({ error: 'NOT_FOUND' }, 404);
    try {
      const evidence = await readFile(resolve(storagePaths(root).evidence, 'toolbox', name));
      return new Response(Uint8Array.from(evidence), { headers: { 'Content-Type': mime } });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return context.json({ error: 'NOT_FOUND' }, 404);
      throw error;
    }
  });
  app.post('/api/commands/toolbox/:id/remove', context => {
    if (!removeFromSkillList(database,context.req.param('id'))) return context.json({message:'未找到已收录技能。'},404);
    return context.json({removed:true});
  });
  app.post('/api/commands/toolbox/:id/review', async context => {
    const body = await context.req.json().catch(() => null);
    const decision = body?.decision;
    if (decision !== 'collected' && decision !== 'accepted') return context.json({ message: '无效的工具箱操作。' }, 400);
    const entry = readToolbox(database).find(item => item.id === context.req.param('id'));
    if (decision === 'collected' && entry?.kind === '技能') {
      const matches = readSkillMap(database).skills.filter(skill => skill.toolboxId === entry.id);
      if (matches.length !== 1) return context.json({message:'请先在技能大盘确认本地安装版本再收录。'},409);
      try { collectMapSkill(database,matches[0]!,root); }
      catch { return context.json({message:'收录失败，请检查技能文件和元信息。'},409); }
    } else if (!reviewCapability(database, context.req.param('id'), decision)) {
      return context.json({ message: '工具不存在，或当前状态不允许该操作。' }, 409);
    }
    return context.json(skillList(database));
  });
  app.get('/api/studio/skills', async context => {
    try { return context.json(await discoverLocalSkills(studioSkillDirectories(database))); }
    catch (error) { return context.json({ message: error instanceof Error ? error.message : '本地技能发现失败' }, 503); }
  });
  app.get('/api/studio/skill-map', context => {
    try { return context.json(readSkillMap(database)); }
    catch { return context.json({ message: '读取技能大盘地图失败，请重试。' }, 503); }
  });
  let pendingSync: ReturnType<typeof syncSkillMap> | undefined;
  app.post('/api/commands/skill-map/sync', async context => {
    try {
      pendingSync ??= syncSkillMap(database,studioSkillDirectories(database)).finally(() => { pendingSync=undefined; });
      return context.json(await pendingSync);
    } catch { return context.json({message:'同步失败，已保留上次结果，请重试。'},503); }
  });
  app.get('/api/studio/skill-map/:id/document', context => {
    const document = syncedDocument(database,context.req.param('id'));
    return document ? context.json(document) : context.json({message:'没有同步到技能正文，请检查本地文件后重新同步。'},404);
  });
  const resolveDiscoveredSkill = async (path: string | undefined) => {
    if (!path || path.length > 4096) throw new SkillFileError('请选择本地技能。', 400);
    const { skills } = await discoverSkillMapInstallations(studioSkillDirectories(database));
    const skill = skills.find(item => item.path === path);
    if (!skill) throw new SkillFileError('本地技能已移除或路径已变化，请重新发现。', 404);
    return skill;
  };
  app.get('/api/studio/skill-map/files', async context => {
    try {
      const skill = await resolveDiscoveredSkill(context.req.query('path'));
      const list = context.req.query('tree') === '1' ? listSkillTree : listSkillFiles;
      return context.json({ entries: await list(skill, context.req.query('directory') ?? '') });
    } catch (error) {
      if (error instanceof SkillFileError) return context.json({ message: error.message }, error.status);
      return context.json({ message: '无法读取技能目录，请重试。' }, 503);
    }
  });
  app.get('/api/studio/skill-map/file', async context => {
    try {
      const skill = await resolveDiscoveredSkill(context.req.query('path'));
      return context.json(await readSkillFile(skill, context.req.query('file') ?? 'SKILL.md'));
    } catch (error) {
      if (error instanceof SkillFileError) return context.json({ message: error.message }, error.status);
      return context.json({ message: '无法读取技能文件，请重试。' }, 503);
    }
  });
  app.post('/api/commands/skill-map/translate', async context => {
    const input = await context.req.json().catch(() => null);
    if (typeof input?.id === 'string') {
      const doc = syncedDocument(database,input.id);
      if (!doc?.translatable) return context.json({message:'当前正文不可翻译。'},422);
      return skillTranslationResponse(context,database,root,doc.content,doc.markdown);
    }
    if (typeof input?.path !== 'string' || typeof input.file !== 'string') {
      return context.json({ message: '请选择需要翻译的技能文件。' }, 400);
    }
    try {
      const skill = await resolveDiscoveredSkill(input.path);
      const document = await readSkillFile(skill, input.file);
      if (!document.translatable) return context.json({ message: '该文件不适用中文翻译或超过翻译大小限制。' }, 422);
      return await skillTranslationResponse(context, database, root, document.content, document.markdown);
    } catch (error) {
      if (error instanceof SkillFileError) return context.json({ message: error.message }, error.status);
      return context.json({ message: '翻译失败，可以继续查看原文或稍后重试。' }, 503);
    }
  });
  app.post('/api/commands/skill-map/:id/classification', async context => {
    const id = context.req.param('id');
    const classification = parseSkillClassification(await context.req.json().catch(() => null));
    if (!/^[a-f0-9]{64}$/.test(id) || !classification) return context.json({ message: '请选择有效的领域和工作环节。' }, 400);
    const { skills } = readSkillMap(database);
    const skill = skills.find(entry => entry.id === id);
    if (!skill) return context.json({ message: '本机已找不到该技能，请重新发现。' }, 404);
    return context.json(saveSkillClassification(database, skill.name, classification));
  });
  app.post('/api/commands/skill-map/:id/collect', async context => {
    const id = context.req.param('id');
    if (!/^[a-f0-9]{64}$/.test(id)) return context.json({ message: '无效的技能标识。' }, 400);
    try {
      const catalog = readSkillMap(database);
      const skill = catalog.skills.find(item => item.id === id);
      if (!skill) return context.json({ message: '本机当前未发现该技能，请刷新地图。' }, 404);
      return context.json(collectMapSkill(database, skill, root));
    } catch { return context.json({ message: '收录失败，请刷新后重试。' }, 503); }
  });
  app.post('/api/commands/skill-map/:id/uninstall', async context => {
    const id = context.req.param('id');
    const input = await context.req.json().catch(() => null);
    if (!/^[a-f0-9]{64}$/.test(id) || typeof input?.path !== 'string' || input.path.length > 4096 || input.confirmed !== true) {
      return context.json({ message: '请确认要删除的本地安装。' }, 400);
    }
    const directories = studioSkillDirectories(database);
    let removed;
    try {
      const catalog = readSkillMap(database);
      const skill = catalog.skills.find(item => item.id === id && item.path === input.path);
      const live = await discoverSkillMapInstallations(directories);
      if (!skill || !live.skills.some(item => item.path === skill.path)) return context.json({ message: '该安装已变化或已移除，请同步本地技能。' }, 409);
      removed = await uninstallSkillInstallation(skill.path, id);
    } catch (error) {
      if (error instanceof SkillUninstallError) return context.json({ message: error.message }, error.status);
      return context.json({ message: '无法完成删除，请重新发现并检查该安装目录。' }, 503);
    }
    const catalog = await syncSkillMap(database, directories).catch(() => null);
    return context.json({ ...removed, catalog });
  });
  app.get('/api/studio/skills/document', async context => {
    const path = context.req.query('path');
    if (!path || path.length > 4096) return context.json({ message: '请选择要查看的本地技能。' }, 400);
    try {
      const catalog = await discoverLocalSkills(studioSkillDirectories(database));
      const skill = catalog.skills.find(entry => entry.path === path);
      if (!skill) return context.json({ message: '本地技能已移除或路径已变化。请重新发现后查看。' }, 404);
      return context.json(await readLocalSkillDocument(skill));
    } catch {
      return context.json({ message: '无法打开本地技能文件，请重试。' }, 503);
    }
  });
  app.get('/api/evolution/issues', context => context.json(issueList(storage).map(issue=>({
    ...issue,work:linkedWork(database,String(issue.id)),
    evidence:storage.withDatabase(v2=>v2.prepare("SELECT source_ref,evidence,created_at FROM log_evolution_occurrence WHERE issue_id=? ORDER BY created_at DESC").all(issue.id))
  }))));
  app.post('/api/commands/evolution-dispatch',async context=>{
    const input=await context.req.json().catch(()=>null);
    if(typeof input?.issueId!=='string'||input.approved!==true||typeof input.directive!=='string'||!input.directive.trim()||input.directive.length>1800)
      return context.json({message:'须提供已授权的本地改进范围'},400);
    if(input.requestId){try{return context.json(authorizeEvolution(database,storage,root,input));}catch(error){return context.json({message:(error as Error).message},409);}}
    try { return context.json({workId:dispatchIssue(database,storage,root,input.issueId,'implement',input.directive)}); }
    catch(error){return context.json({message:(error as Error).message},409);}
  });
  app.get('/api/evolution/health', context => context.json(employeeHealth(database,storage,root)));
  app.post('/api/commands/evolution-inspect', context => {
    const health = employeeHealth(database,storage,root,true);
    const reviewer = health.people.find(person => person.id === 'self-evolution');
    if (!reviewer?.enabled || !reviewer.definition || reviewer.issues.length)
      return context.json({message:'能力进化员工不可用，未检查契约。',health},409);
    return context.json({...health, contractIssues:inspectContracts(storage)});
  });
  app.get('/api/goals', context => context.json(readGoals(database)));
  app.get('/api/goals/:id/panorama', context => {
    context.header('Cache-Control', 'no-store');
    const panorama = readGoalPanorama(database, context.req.param('id'));
    return panorama ? context.json(panorama) : context.json({ message: '目标不存在。' }, 404);
  });
  app.get('/api/goals/:id', context => {
    const goal = readGoal(database, context.req.param('id'));
    return goal ? context.json(goal) : context.json({ message: '目标不存在。' }, 404);
  });
  app.get('/api/goals/:id/artifacts/:artifactId', context => {
    const artifact = readGoalArtifact(database, context.req.param('id'), context.req.param('artifactId'));
    return artifact ? context.json(artifact) : context.json({ message: '对应版本的证据不可读取。' }, 404);
  });
  registerWorkCommands(app, database);
  app.get('/api/cases/:id', context => {
    const cursor = Number(context.req.query('after') || 0);
    if (!Number.isSafeInteger(cursor) || cursor < 0) return context.json({ error: 'INVALID_CURSOR' }, 400);
    const events = context.req.query('events');
    const detail = caseDetail(database, context.req.param('id'), cursor, events === 'all' || events === 'actions' ? events : 'key');
    return detail ? context.json(detail) : context.json({ error: 'NOT_FOUND' }, 404);
  });
  app.get('/api/cases/:id/evidence/:evidenceId', context => {
    const evidence = caseEvidence(database, context.req.param('id'), context.req.param('evidenceId'), context.req.query('snapshot'));
    return evidence ? context.json(evidence) : context.json({ error: 'NOT_FOUND' }, 404);
  });
  app.get('/api/cases/:id/artifacts/:artifactId', context => {
    const artifact = caseArtifact(database, context.req.param('id'), context.req.param('artifactId'), context.req.query('snapshot'));
    return artifact ? context.json(artifact) : context.json({ error: 'NOT_FOUND' }, 404);
  });
  app.get('/api/cases/:id/deliveries', context => {
    const history = caseDeliveries(database, context.req.param('id'));
    return history ? context.json(history) : context.json({ error: 'NOT_FOUND' }, 404);
  });
}
function registerStatic(app: Hono, root: string) {
  app.get('*', async context => {
    const path = context.req.path === '/' ? '/index.html' : context.req.path;
    if (!/^\/(index\.html|assets\/[a-zA-Z0-9_.-]+)$/.test(path) || !MIME[extname(path)]) return context.json({ error: 'NOT_FOUND' }, 404);
    try {
      const content = await readFile(resolve(root, 'dist', '.' + path));
      return new Response(content, { headers: { 'Content-Type': MIME[extname(path)] } });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return context.json({ error: 'BUILD_REQUIRED_OR_NOT_FOUND' }, 404);
    }
  });
}
export function createApplication({ database, token, root, v2Storage, signalRegistry, startSignalRuntime = false }: { database: DatabaseSync; token: string; root: string; v2Storage?: V2Storage; signalRegistry?: SignalRegistry; startSignalRuntime?: boolean }) {
  if (!token || token.length < 32) throw new Error('Ingress token must contain at least 32 characters');
  const app = new Hono();
  const storage = v2Storage ?? createUnifiedStorage(database);
  configureSecurity(app, token);
  const signals = new SignalService(storage, signalRegistry ?? new SignalRegistry({ inputDirectory: resolve(storagePaths(root).home, 'signal-inputs') }));
  const execution = new ExecutionService(storage, database, root);
  if (startSignalRuntime) execution.register(signals.registry);
  registerV2Api(app, storage, signals, execution, root, database);
  registerApi(app, database, token, root, storage);
  registerStatic(app, root);
  app.onError((error, context) => {
    process.stderr.write(JSON.stringify({ level: 'error', event: 'http.failed', errorType: error.name, stack: redact(error.stack) }) + '\n');
    return context.json({ error: 'INTERNAL_ERROR' }, 500);
  });
  const server = createServer(getRequestListener(app.fetch));
  let stopEvents: (() => void) | undefined;
  let stopRecovery: (() => void) | undefined;
  let stopEvolution: (() => void) | undefined;
  if (startSignalRuntime) server.once('listening', () => {
    stopEvents = startEventListener(storage, [supervisionSubscriber, evolutionSubscriber, waitingSubscriber, goalReviewSubscriber, issueSubscriber, directAssessment, recoverRead]);
    stopRecovery = startRecovery(storage, execution.engine);
    stopEvolution = startLearningWorker(storage, database, root);
    signals.start();
    execution.engine.start();
  });
  server.once('close', () => { stopEvents?.(); stopRecovery?.(); stopEvolution?.(); signals.stop(); execution.engine.stop(); storage.close(); });
  return server;
}
