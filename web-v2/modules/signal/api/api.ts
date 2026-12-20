import type { SignalDetail, SignalFact, SignalReceipt } from '../../../../shared/signals';
import type { SignalConfiguration } from '../../../../shared/signal-configuration';

export class SignalRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message); }
}
async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  try {
    const response = await fetch(path, { ...options, credentials: 'same-origin', cache: 'no-store', signal: options.signal ?? AbortSignal.timeout(15000) });
    const result = await response.json();
    if (!response.ok) throw new SignalRequestError(result.error?.message ?? '暂时无法读取信号。', response.status, result.error?.code ?? 'UNAVAILABLE');
    return result;
  } catch (error) {
    if (options.signal?.aborted || error instanceof SignalRequestError) throw error;
    throw new SignalRequestError('暂时无法连接信号接入服务，请重试；提交中的输入请用原提交核对。', 503, 'SIGNAL_CONNECTION_UNAVAILABLE');
  }
}
export function readSignals(before: number, signal?: AbortSignal) { return request<{ version: 'v2'; signals: SignalFact[]; nextCursor: number }>(`/api/v2/signals?before=${before}&limit=50`, { signal }); }
export function readSignal(id: string, signal?: AbortSignal) { return request<SignalDetail>('/api/v2/signals/' + encodeURIComponent(id), { signal }); }
export function readSources(signal?: AbortSignal) { return request<SignalConfiguration>('/api/v2/signal-configuration', { signal }); }
export interface ManualInput { sourceId: string; submissionKey: string; text: string; autoAssess?:boolean; evidenceUrl?:string }
export function receiveSignal(input: ManualInput) { return request<SignalReceipt>('/api/commands/v2/signals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }); }
