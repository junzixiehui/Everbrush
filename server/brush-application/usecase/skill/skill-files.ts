import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import type { LocalSkill } from '../../../brush-engine/common/skill/index';
import { hasEnglishSkillDescription } from '../../../../shared/skill-frontmatter';

const maxBytes = 256 * 1024;
const maxTranslationBytes = 48 * 1024;
const textTypes = new Set(['.md', '.mdx', '.txt', '.rst', '.json', '.yaml', '.yml', '.toml', '.csv',
  '.ts', '.tsx', '.js', '.mjs', '.jsx', '.py', '.sh', '.sql', '.html', '.css', '.xml', '.java', '.go', '.rs']);
const proseTypes = new Set(['.md', '.mdx', '.txt', '.rst']);
const blockedName = /^(?:\.|node_modules$|__pycache__$)|(?:^|[._-])(?:secrets?|credentials?|private[-_]?keys?|tokens?|passwd|passwords?)(?:[._-]|$)|\.(?:pem|key|p12|pfx|keystore)$/iu;

export class SkillFileError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 422) { super(message); }
}

function previewable(name: string) {
  return textTypes.has(extname(name).toLowerCase()) || /^(?:README|LICENSE|NOTICE|Makefile)$/u.test(name);
}

async function resolveEntry(skill: LocalSkill, relativePath: string) {
  const root = dirname(await realpath(skill.path));
  const parts = relativePath ? relativePath.split('/') : [];
  if (relativePath.length > 2048 || parts.some(part => !part || part === '..' || blockedName.test(part) || /[\\\0]/u.test(part))) {
    throw new SkillFileError('无效的技能文件路径。', 400);
  }
  let target = root;
  for (const part of parts) {
    target = join(target, part);
    const info = await lstat(target).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new SkillFileError('技能文件不存在。', 404);
      throw error;
    });
    if (info.isSymbolicLink()) throw new SkillFileError('该路径无法预览。', 404);
  }
  if (await realpath(target) !== target) throw new SkillFileError('该路径无法预览。', 404);
  return target;
}

export async function listSkillFiles(skill: LocalSkill, relativePath: string) {
  const target = await resolveEntry(skill, relativePath);
  if (!(await lstat(target)).isDirectory()) throw new SkillFileError('请选择技能中的目录。', 400);
  const entries = await readdir(target, { withFileTypes: true });
  return entries.filter(entry => !blockedName.test(entry.name) && (entry.isDirectory() || entry.isFile()))
    .map(entry => ({ name: entry.name, directory: entry.isDirectory(), previewable: entry.isFile() && previewable(entry.name) }))
    .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, 'zh-CN'));
}

type SkillTreeEntry = Awaited<ReturnType<typeof listSkillFiles>>[number] & { children?: SkillTreeEntry[] };

export async function listSkillTree(skill: LocalSkill, directory: string) {
  let remainingDirectories = 32;
  async function expand(path: string, depth: number): Promise<SkillTreeEntry[]> {
    const entries = await listSkillFiles(skill, path);
    const tree: SkillTreeEntry[] = [];
    for (const entry of entries) {
      if (!entry.directory || depth >= 3 || remainingDirectories === 0) {
        tree.push(entry);
        continue;
      }
      remainingDirectories--;
      const child = [path, entry.name].filter(Boolean).join('/');
      try { tree.push({ ...entry, children: await expand(child, depth + 1) }); }
      catch { tree.push(entry); }
    }
    return tree;
  }
  return expand(directory, 0);
}

export async function readSkillFile(skill: LocalSkill, relativePath: string) {
  if (!previewable(relativePath)) throw new SkillFileError('这种文件格式暂不支持预览。', 422);
  const target = await resolveEntry(skill, relativePath);
  if (!(await lstat(target)).isFile()) throw new SkillFileError('请选择技能中的文件。', 400);
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > maxBytes) throw new SkillFileError('文件过大或无法预览。', 422);
    const buffer = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > maxBytes || buffer.subarray(0, bytesRead).includes(0)) throw new SkillFileError('文件过大或无法预览。', 422);
    let content: string;
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead)); }
    catch { throw new SkillFileError('仅支持预览 UTF-8 文本。', 422); }
    const extension = extname(relativePath).toLowerCase();
    const markdown = extension === '.md' || extension === '.mdx';
    const prose = content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u, '').replace(/```[\s\S]*?```/gu, '');
    const han = prose.match(/\p{Script=Han}/gu)?.length ?? 0;
    const latin = prose.match(/\p{Script=Latin}/gu)?.length ?? 0;
    const translatable = (proseTypes.has(extension) || relativePath.split('/').at(-1) === 'README')
      && bytesRead <= maxTranslationBytes && (latin > han * 2 || (markdown && hasEnglishSkillDescription(content)));
    return { content, markdown, translatable };
  } finally {
    await file.close();
  }
}
