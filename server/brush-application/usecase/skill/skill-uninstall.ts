import { lstat, realpath, rm, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path';
import { hashText } from '../../../brush-infrastructure/observability/events.js';

export class SkillUninstallError extends Error {
  constructor(message: string, readonly status: 409 | 422) { super(message); }
}

export async function uninstallSkillInstallation(path: string, installationId: string) {
  const directory = dirname(path);
  const parent = dirname(directory);
  if (!isAbsolute(path) || path !== resolve(path) || basename(path) !== 'SKILL.md'
    || !parent.split(sep).some(part => part === 'skills' || part === '.skills')) {
    throw new SkillUninstallError('该入口不在受支持的技能目录内。', 422);
  }
  const [entry, canonicalParent, canonicalDocument] = await Promise.all([lstat(directory), realpath(parent), realpath(path)]);
  if (canonicalParent !== parent || hashText(canonicalDocument) !== installationId) {
    throw new SkillUninstallError('技能安装路径已变化，请重新发现后再操作。', 409);
  }
  if (entry.isSymbolicLink()) {
    await unlink(directory);
    return { kind: 'link' as const };
  }
  if (!entry.isDirectory()) throw new SkillUninstallError('该入口不是独立的技能目录。', 422);
  await rm(directory, { recursive: true });
  return { kind: 'directory' as const };
}
