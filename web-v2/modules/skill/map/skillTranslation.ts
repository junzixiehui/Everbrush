type TranslationUpdate = { type: 'partial' | 'complete'; content: string } | { type: 'error'; message: string };

export async function requestSkillTranslation(path: string, partial: (content: string) => void, input?: object) {
  const response = await fetch(path, {
    method: 'POST', credentials: 'same-origin',
    headers: { Accept: 'application/x-ndjson', ...(input ? { 'Content-Type': 'application/json' } : {}) },
    body: input ? JSON.stringify(input) : undefined,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message ?? '翻译请求失败。');
  }
  if (!response.body || !response.headers.get('content-type')?.includes('application/x-ndjson')) {
    throw new Error('翻译响应格式无效。');
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('翻译响应提前结束，请重试。');
      pending += chunk.value;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const update = JSON.parse(line) as TranslationUpdate;
        if (update.type === 'error') throw new Error(update.message);
        if (update.type === 'complete') return update.content;
        partial(update.content);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
