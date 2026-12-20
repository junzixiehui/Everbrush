import type { ConfigurationCommand, ConfigurationKind, ConfigurationRecord, ConfigurationResult, SignalConfiguration } from '../../../../shared/signal-configuration';

export class ConfigurationApiError extends Error {
  constructor(message: string, public status: number, public unknownEffect = false) { super(message); }
}
async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try { response = await fetch(path, { ...options, credentials: 'same-origin', cache: 'no-store', signal: options.signal ?? AbortSignal.timeout(15000) }); }
  catch (failure) {
    if (options.signal?.aborted) throw failure;
    throw new ConfigurationApiError(options.method === 'POST' ? '尚未取得保存回执，请核对本次结果。' : '未能读取信号接入配置，请确认本机服务后重试。', 0, options.method === 'POST');
  }
  let body;
  try { body = await response.json(); }
  catch { throw new ConfigurationApiError('未能解析服务回执，请重新核对结果。', response.status, options.method === 'POST'); }
  if (!response.ok) throw new ConfigurationApiError(body?.error?.message ?? body?.message ?? '操作未完成，请重试。', response.status, options.method === 'POST' && response.status >= 500);
  return body as T;
}
export const readConfiguration = (signal: AbortSignal) => request<SignalConfiguration>('/api/v2/signal-configuration', { signal });
export const readRevisions = (kind: ConfigurationKind, id: string, signal: AbortSignal) =>
  request<{ revisions: ConfigurationRecord[] }>(`/api/v2/signal-configuration/${kind}/${encodeURIComponent(id)}/revisions`, { signal });
export const sendConfigurationCommand = (command: ConfigurationCommand) => request<ConfigurationResult>('/api/commands/v2/signal-configuration', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command),
});
export const readOperation = (key: string) => request<ConfigurationResult>(`/api/v2/signal-configuration/operations/${encodeURIComponent(key)}`);
