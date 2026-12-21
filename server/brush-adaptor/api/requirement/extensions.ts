import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

export const externalActions = new Set(['schedule', 'submitTest', 'preRelease', 'integration']);
const previews = new Map<string, { key: string; expires: number }>();

export async function readBackRequirement(projectId: string, requirementId: string): Promise<string> {
  const file = process.env.EVERBRUSH_REQUIREMENT_EXTENSION;
  if (!file || !isAbsolute(file) || !projectId || !requirementId) return '';
  try {
    const { default: provider } = await import(pathToFileURL(file).href);
    if (provider?.projectId !== projectId || typeof provider.readBack !== 'function') return '';
    const summary = await provider.readBack(Object.freeze({ projectId, requirementId }));
    if (typeof summary !== 'string' || !summary.trim() || summary.length > 4000) throw Error();
    return '\n\n最新记录\n' + summary.trim();
  } catch {
    return '\n\n未能回读关联需求，请核对扩展配置和访问权限，不要重复提交操作。';
  }
}

export async function prepareExtension(request: { id: string; projectId: string; requirementId: string; action: string }, approval?: string) {
  const file = process.env.EVERBRUSH_REQUIREMENT_EXTENSION;
  if (!file || !isAbsolute(file) || !externalActions.has(request.action)) throw Error('请先配置本地需求扩展。');
  const { default: provider } = await import(pathToFileURL(file).href);
  if (!request.projectId || provider?.projectId !== request.projectId || !Object.hasOwn(provider.actions ?? {}, request.action))
    throw Error('扩展未授权此项目或操作。');
  const action = provider.actions[request.action];
  const input = Object.freeze({ ...request });
  const { target, impact, version } = await action.preview(input);
  if (![target, impact, version].every(value => typeof value === 'string' && value.trim() && value.length <= 300) || typeof action.execute !== 'function')
    throw Error('扩展缺少目标、影响范围、版本或执行方法。');
  const plan = Object.freeze({ target, impact, version });
  const key = JSON.stringify([file, input, plan]);
  for (const [token, entry] of previews) if (entry.expires <= Date.now()) previews.delete(token);
  if (!approval) {
    if (previews.size >= 500) throw Error('预览过多，请稍后再试。');
    const token = randomUUID();
    previews.set(token, { key, expires: Date.now() + 120000 });
    return { preview: { ...plan, token } };
  }
  const previous = previews.get(approval);
  previews.delete(approval);
  if (previous?.key !== key) throw Error('确认过期或操作已变更，请重新预览。');
  return { run: async () => {
    const result = await action.execute(input, plan);
    if (result?.verified !== true) throw Error('未确认结果');
  } };
}
