import type { Hono, Context } from 'hono';
import type { SignalService } from '../../brush-engine/signal/processing/service';
import { SignalError, record, text } from '../../brush-engine/signal/ingress/validation';
import { V2StorageError } from '../../brush-infrastructure/persistence/sqlite/storage';
import { requestDeliveryRecovery } from '../../brush-engine/signal/delivery/recovery';

async function response(context: Context, run: () => unknown | Promise<unknown>) {
  try { return context.json(await run()); }
  catch (error) {
    if (error instanceof SignalError) return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof V2StorageError) return context.json({ error: { code: error.code, message: error.message } }, 503);
    process.stderr.write(JSON.stringify({ event: 'v2.signals.request.failed', errorType: error instanceof Error ? error.name : 'UnknownError' }) + '\n');
    return context.json({ error: { code: 'SIGNAL_UNAVAILABLE', message: '信号操作暂时不可用，请先用原请求标识查询或重试。' } }, 503);
  }
}
async function manual(context: Context, service: SignalService) {
  return response(context, async () => {
    const raw = Buffer.from(await context.req.arrayBuffer());
    let value: unknown;
    try { value = JSON.parse(raw.toString('utf8')); }
    catch { throw new SignalError(400, 'INVALID_JSON', '人工输入不是有效 JSON。'); }
    const input = record(value);
    return service.ingress.receive(text(input.sourceId, '来源标识'), raw, 'manual');
  });
}
export function registerSignalApi(app: Hono, service: SignalService) {
  app.get('/api/v2/signals/plugins', context => response(context, () => service.registry.describe()));
  app.get('/api/v2/signals', context => response(context, () => service.list(Number(context.req.query('after') ?? 0), Number(context.req.query('limit') ?? 50),
    context.req.query('before') === undefined ? undefined : Number(context.req.query('before')))));
  app.get('/api/v2/signals/receipts/:id', context => response(context, () => service.receipt(context.req.param('id'))));
  app.get('/api/v2/signals/diagnostics/:sourceId', context => response(context, () => ({ diagnostics: service.diagnostics(context.req.param('sourceId')) })));
  app.get('/api/v2/signals/quarantine/:sourceId', context => response(context, () => ({ items: service.quarantine(context.req.param('sourceId')) })));
  app.get('/api/v2/signals/:id', context => response(context, () => service.detail(context.req.param('id'))));
  app.post('/api/v2/signals/manual', context => manual(context, service));
  app.post('/api/commands/v2/signals', context => manual(context, service));
  app.post('/api/commands/v2/signal-deliveries', context => response(context, async () => {
    const input = await context.req.json().catch(() => { throw new SignalError(400, 'INVALID_JSON', '恢复请求不是有效 JSON。'); });
    return requestDeliveryRecovery(service.storage, input);
  }));
  app.post('/api/v2/signals/ingress/:sourceId', context => response(context, async () => {
    const raw = Buffer.from(await context.req.arrayBuffer());
    return service.ingress.receive(context.req.param('sourceId'), raw, 'push', context.req.header('x-hub-signature-256'), context.req.header('idempotency-key'));
  }));
}
