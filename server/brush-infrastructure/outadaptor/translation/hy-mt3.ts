import { storagePaths } from '../../persistence/paths.js';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

type Runtime = { base: string; headers: Record<string, string> };
let runtime: Promise<Runtime> | undefined;
let activeChild: ReturnType<typeof spawn> | undefined;
process.once('exit', () => activeChild?.kill());

function availablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = createServer();
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const address = socket.address();
      socket.close(() => {
        if (address && typeof address !== 'string') resolve(address.port);
        else reject(new Error('无法分配本机模型端口。'));
      });
    });
  });
}

async function startModel(root: string): Promise<Runtime> {
  const model = join(storagePaths(root).translation, 'hy-mt3', 'Hy-MT3-1.8B-Q4_K_M.gguf');
  const binary = process.env.AI_WORK_OS_LLAMA_SERVER || '/opt/homebrew/bin/llama-server';
  await Promise.all([access(model), access(binary)]);
  const port = await availablePort();
  const base = 'http://127.0.0.1:' + port;
  const key = randomBytes(24).toString('hex');
  const headers = { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
  const child = spawn(binary, ['--model', model, '--host', '127.0.0.1', '--port', String(port), '--api-key', key,
    '--ctx-size', '8192', '--parallel', '1', '--jinja', '--n-gpu-layers', '99', '--no-webui'], { stdio: 'ignore' });
  activeChild = child;
  let stopped = false;
  function clear() {
    stopped = true;
    if (activeChild === child) { activeChild = undefined; runtime = undefined; }
  }
  child.once('error', clear);
  child.once('close', clear);
  const timeout = Date.now() + 30_000;
  while (!stopped && Date.now() < timeout) {
    const healthy = await fetch(base + '/health', { headers, signal: AbortSignal.timeout(1000) })
      .then(response => response.ok, () => false);
    if (healthy) return { base, headers };
    await wait(250);
  }
  child.kill();
  throw new Error('本机 Hy-MT3 翻译模型启动失败。');
}

const delimiter = '\n【分段】\n';
export const translationModelRevision = 'Hy-MT3-1.8B-Q4_K_M:bae6e591103654ff43ef0de7d1492f6e6df1f955505f6bb2cc52e86fc399a942';

async function translateBatch(connection: Runtime, segments: string[], signal: AbortSignal, metrics: { requests: number }): Promise<string[]> {
  const source = segments.join(delimiter);
  const terms = [
    [/\bontology\b/iu, 'Ontology 译为「本体」'],
    [/\bqueryable\b/iu, 'queryable 译为「可查询」'],
    [/\bmutation\b/iu, '知识图谱或数据操作中的 mutation 译为「变更」'],
  ] as const;
  const terminology = terms.filter(([pattern]) => pattern.test(source)).map(([, translation]) => translation).join('，');
  const prompt = (terminology ? '术语约定：' + terminology + '。\n' : '')
    + '将以下英文技术文档翻译为简体中文。忠实保留条件、顺序和技术含义，只输出译文。'
    + (segments.length > 1 ? '保留每个【分段】分隔符，分隔符数量及各段顺序必须与原文一致。' : '') + '\n\n' + source;
  metrics.requests++;
  const response = await fetch(connection.base + '/v1/chat/completions', {
    method: 'POST', headers: connection.headers, signal,
    body: JSON.stringify({ messages: [{ role: 'user', content: prompt }], temperature: 0, max_tokens: 4096 }),
  });
  if (!response.ok) throw new Error('本机 Hy-MT3 推理失败。');
  const body = await response.json() as { choices?: { finish_reason?: string; message?: { content?: string } }[] };
  const result = body.choices?.[0];
  const parts = result?.message?.content?.split(/\s*【分段】\s*/u).map(part => part.trim()) ?? [];
  if (result?.finish_reason !== 'length' && parts.length === segments.length && parts.every(Boolean)) return parts;
  if (segments.length === 1) throw new Error('Hy-MT3 返回的译文不完整。');
  const middle = Math.floor(segments.length / 2);
  return [...await translateBatch(connection, segments.slice(0, middle), signal, metrics),
    ...await translateBatch(connection, segments.slice(middle), signal, metrics)];
}

export async function translateWithHyMt3(root: string, input: string[], progress: (output: string[]) => void) {
  const startedAt = performance.now();
  runtime ??= startModel(root).catch(error => { runtime = undefined; throw error; });
  const connection = await runtime;
  const inferenceStartedAt = performance.now();
  const metrics = { requests: 0 };
  const translations = new Map<string, string>();
  const unique = [...new Set(input)];
  const signal = AbortSignal.timeout(240_000);
  const prefix: string[] = [];
  let start = 0;
  while (start < unique.length) {
    let end = start + 1;
    let size = unique[start].length;
    while (end < unique.length && end - start < 20 && size + unique[end].length <= 3500) {
      size += unique[end].length;
      end++;
    }
    const batch = unique.slice(start, end);
    const output = await translateBatch(connection, batch, signal, metrics);
    batch.forEach((source, index) => translations.set(source, output[index]));
    while (prefix.length < input.length && translations.has(input[prefix.length])) prefix.push(translations.get(input[prefix.length])!);
    if (prefix.length < input.length) progress(prefix);
    start = end;
  }
  return { output: prefix, requests: metrics.requests, startupMs: Math.round(inferenceStartedAt - startedAt),
    inferenceMs: Math.round(performance.now() - inferenceStartedAt), uniqueSegments: unique.length };
}
