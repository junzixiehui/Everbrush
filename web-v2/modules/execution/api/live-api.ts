import type { ExecutionAttention, ExecutionInput, ExecutionView } from '../../../../shared/execution';

export class ExecutionRequestError extends Error { constructor(message: string, readonly status: number) { super(message); } }
async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  try {
    const response = await fetch(url, { ...options, cache: 'no-store', signal: options.signal ?? AbortSignal.timeout(90000) });
    const result = await response.json();
    if (!response.ok) throw new ExecutionRequestError(result.error?.message ?? '暂时无法读取执行记录。', response.status);
    return result;
  } catch (error) { if (error instanceof ExecutionRequestError || options.signal?.aborted) throw error; throw new ExecutionRequestError('连接结果未确认，请保留原操作后重试。', 503); }
}
export const readExecutionInputs = (signal?: AbortSignal, issues=false, signalId?: string) => request<{ inputs: ExecutionInput[] }>(
  issues ? '/api/v2/issues' : '/api/v2/panorama' + (signalId ? '?' + new URLSearchParams({ signal: signalId }) : ''), { signal });
export const readExecutionAttention = (signal: AbortSignal) => request<{ items: ExecutionAttention[] }>('/api/v2/attention', { signal });
export const readExecutionView = (id: string, signal?: AbortSignal) => request<ExecutionView>('/api/v2/panorama/' + encodeURIComponent(id), { signal });
export const sendExecutionCommand = (input: Record<string, unknown>) => request<{ inputId: string }>('/api/commands/v2/execution', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
});
