import type { Hono } from 'hono';
import { previewGoal } from '../../brush-application/usecase/goal/preview';
import { previewWork } from '../../brush-application/usecase/preview';
import { V2StorageError, type V2Storage } from '../../brush-infrastructure/persistence/sqlite/storage';
import { configurationKind, signalConfigurationService } from '../../brush-application/usecase/signal/configuration';
import { ConfigurationError } from '../../brush-engine/signal/ingress/configuration-validation';
import type { Context } from 'hono';
import { projectConfigurationService } from '../../brush-application/usecase/project/configuration';
import { goalConfigurationService } from '../../brush-engine/business/goal/configuration';
import type { SignalService } from '../../brush-engine/signal/processing/service';
import { registerSignalApi } from './signal';
import type { ExecutionService } from '../../brush-engine/execution/runtime/service';
import { registerExecutionApi } from './execution';
import { registerEvolutionApi } from '../../brush-application/usecase/evolution/learning';
import { requirementService } from '../../brush-engine/business/requirement/service';
import type { DatabaseSync } from 'node:sqlite';
import { registerRequirementWorkspace } from './requirement/workspace';
import { registerSkillApi } from './skill';

function configurationResponse(context: Context, run: () => unknown) {
  try { return context.json(run()); }
  catch (error) {
    if (error instanceof ConfigurationError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof V2StorageError) return context.json({ error: { code: error.code, message: error.message, retryable: error.retryable } }, 503);
    console.error('signal configuration operation failed', error);
    return context.json({ error: { code: 'CONFIGURATION_UNAVAILABLE', message: '配置操作暂时不可用。请先核对原操作回执，再用同一操作标识重试。' } }, 503);
  }
}

export function registerV2Api(app: Hono, storage: V2Storage, signals: SignalService, execution: ExecutionService, root: string,
  legacy: DatabaseSync) {
  registerExecutionApi(app, execution);
  registerEvolutionApi(app, storage, root);
  registerSignalApi(app, signals);
  registerSkillApi(app,storage,legacy,root);
  const requirements = requirementService(storage, legacy);
  registerRequirementWorkspace(app, storage, legacy, root);
  app.get('/api/v2/requirements', context => configurationResponse(context, () => requirements.list(context.req.query('view'))));
  app.post('/api/commands/v2/requirements', async context => {
    const input = await context.req.json().catch(() => null);
    return configurationResponse(context, () => requirements.command(input));
  });
  const goals = goalConfigurationService(storage);
  app.post('/api/commands/v2/work-preview', async context => {
    const body=await context.req.json().catch(()=>null);
    if(!['employee','requirement','triage'].includes(body?.kind)||!Array.isArray(body.messages)||!body.messages.length||
      !body.messages.every((m:unknown)=>typeof m==='string'&&m.trim())||JSON.stringify(body).length>60000){
      return context.json({message:'请精简输入后重试。'},400);
    }
    const { model, ...preview } = body;
    try { return context.json(await previewWork(legacy,body.kind,preview,model)); }
    catch (error) {
      const message = error instanceof Error && error.message.includes('重新选择模型') ? error.message
        : '预览失败，尚未执行操作。请检查 Codex 连接和执行权限，或重新选择模型。';
      return context.json({message},503);
    }
  });
  app.post('/api/commands/v2/goals/preview', async context => {
    const body = await context.req.json().catch(() => null);
    if (!Array.isArray(body?.messages) || !body.messages.length ||
        !body.messages.every((line: unknown) => typeof line === 'string' && line.trim()) ||
        JSON.stringify(body).length > 32000) {
      return context.json({error:{message:'请精简对话或附件内容后再发送。'}},400);
    }
    try {
      return context.json(await previewGoal(legacy, goals.list(), body.messages, body.requirementId, body.model));
    } catch (error) {
      const message = error instanceof Error && error.message.includes('重新选择模型')
        ? error.message : '请检查 Codex 连接和执行权限，或重新选择模型。';
      return context.json({error:{message:'未能生成目标预览，尚未创建。'+message}},503);
    }
  });
  app.get('/api/v2/goals', context => configurationResponse(context, goals.list));
  app.get('/api/v2/goals/:id/journal', context => configurationResponse(context, () => goals.journal(context.req.param('id'))));
  app.post('/api/commands/v2/goals/:id/journal', async context => {
    const input = await context.req.json().catch(() => null);
    return configurationResponse(context, () => goals.record(context.req.param('id'), input));
  });
  app.get('/api/v2/goals/:id/revisions', context => configurationResponse(context, () => goals.history(context.req.param('id'))));
  app.post('/api/commands/v2/goals', async context => {
    const input = await context.req.json().catch(() => null);
    return configurationResponse(context, () => goals.command(input));
  });
  const projects = projectConfigurationService(storage);
  app.get('/api/v2/projects', context => configurationResponse(context, projects.list));
  app.get('/api/v2/projects/:id/revisions', context => configurationResponse(context, () => projects.history(context.req.param('id'))));
  app.get('/api/v2/projects/operations/:key', context => configurationResponse(context, () => projects.operation(context.req.param('key'))));
  app.post('/api/commands/v2/projects', async context => {
    const input = await context.req.json().catch(() => null);
    return configurationResponse(context, () => projects.command(input));
  });
  const configuration = signalConfigurationService(storage, signals.registry);
  app.get('/api/v2/signal-configuration', context => configurationResponse(context, () => configuration.read()));
  app.get('/api/v2/signal-configuration/:kind/:id/revisions', context => configurationResponse(context, () => configuration.history(configurationKind(context.req.param('kind')), context.req.param('id'))));
  app.get('/api/v2/signal-configuration/operations/:key', context => configurationResponse(context, () => configuration.operation(context.req.param('key'))));
  app.post('/api/commands/v2/signal-configuration', async context => {
    let input: unknown;
    try { input = await context.req.json(); }
    catch { return context.json({ error: { code: 'INVALID_JSON', message: '请求内容不是有效 JSON。' } }, 400); }
    return configurationResponse(context, () => configuration.command(input));
  });
  app.get('/api/v2/bootstrap', context => {
    try { return context.json(storage.readBootstrap()); }
    catch (error) {
      if (!(error instanceof V2StorageError)) throw error;
      return context.json({ error: { code: error.code, message: error.message, retryable: error.retryable } }, 503);
    }
  });
  app.all('/api/v2/*', context => context.json({ error: { code: 'V2_NOT_FOUND', message: '新版尚未提供这个操作。', retryable: false } }, 404));
}
