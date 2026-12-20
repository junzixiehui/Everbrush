export class ApiError extends Error {
  status: number;
  constructor(status: number, message?: string) { super(message || `请求失败（${status}）`); this.status = status; }
}
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', ...options });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const message=body?.message ?? body?.error?.message;
    throw new ApiError(response.status, typeof message === 'string' ? message : undefined);
  }
  return response.json() as Promise<T>;
}

export function postJson<T>(path: string, data: unknown, signal?: AbortSignal) {
  return api<T>(path, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
}
