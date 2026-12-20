import type { Hono } from 'hono';
import { SignalError } from '../../brush-engine/signal/ingress/validation';
import { V2StorageError } from '../../brush-infrastructure/persistence/sqlite/storage';
import type { ExecutionService } from '../../brush-engine/execution/runtime/service';

export function registerExecutionApi(app: Hono, service: ExecutionService) {
  const response = async (context: import('hono').Context, run: () => unknown) => {
    try { return context.json(await run()); }
    catch (error) {
      if (error instanceof SignalError || error instanceof V2StorageError) return context.json({ error: { code: error.code, message: error.message } }, error instanceof SignalError ? error.status : 503);
      process.stderr.write(JSON.stringify({ event: 'v2.execution.request.failed', errorType: error instanceof Error ? error.name : 'UnknownError' }) + '\n');
      return context.json({ error: { code: 'EXECUTION_UNAVAILABLE', message: '执行记录暂时不可用，请核对原操作或重试读取。' } }, 503);
    }
  };
  app.get('/api/v2/attention', context => response(context, () => ({ items: service.attention() })));
  app.get('/api/v2/supervision', context => response(context, () => service.supervision()));
  app.get('/api/v2/issues', context => response(context, () => ({ inputs: service.listIssues() })));
  app.get('/api/v2/panorama', context => response(context, () => ({ inputs: service.list(context.req.query('signal')) })));
  app.get('/api/v2/panorama/:id', context => response(context, () => service.detail(context.req.param('id'))));
  app.post('/api/commands/v2/execution', context => response(context, async () => {
    const value = await context.req.json().catch(() => { throw new SignalError(400, 'INVALID_JSON', '执行请求不是有效JSON。'); });
    return service.command(value);
  }));
}
