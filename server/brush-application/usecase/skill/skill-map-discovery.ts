import { readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import { discoverLocalSkills, readLocalSkillDocument, type LocalSkill } from '../../../brush-engine/common/skill/index';

const claudeHome = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
const maxGroupDepth = 5;

async function readClaudeSkill(path: string) {
  const file = await stat(path).catch(error => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
    throw error;
  });
  if (!file?.isFile()) return undefined;
  const { content } = await readLocalSkillDocument({ name: '', path, description: '', enabled: true });
  const header = content.match(/^\uFEFF?---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/mu);
  if (!header || header.index !== 0) throw new Error('缺少技能元数据。');
  const metadata = parseDocument(header[1]);
  const name = metadata.get('name');
  const description = metadata.get('description');
  if (metadata.errors.length || typeof name !== 'string' || !name.trim()) throw new Error('技能名称或 YAML 元数据无效。');
  return { name: name.trim(), path, description: typeof description === 'string' ? description.trim() : '',
    enabled: true, installation: 'Claude' as const };
}

async function discoverClaudeSkills(directories: string[]) {
  const skills: LocalSkill[] = [];
  const errors: { path: string; message: string }[] = [];
  const roots = new Set<string>();
  const homes = [claudeHome, ...directories.map(directory => join(directory, '.claude'))];
  for (const home of homes) {
    const path = join(home, 'skills');
    try { roots.add(await realpath(path)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push({ path, message: '无法定位 Claude 技能目录。' });
    }
  }
  async function scan(directory: string, depth: number, linked = false) {
    const path = join(directory, 'SKILL.md');
    try {
      const skill = depth > 0 ? await readClaudeSkill(path) : undefined;
      if (skill) { skills.push(skill); return; }
      if (linked || depth >= maxGroupDepth) return;
      const entries = await readdir(directory, { withFileTypes: true });
      await Promise.all(entries.filter(entry => !entry.name.startsWith('.') && entry.name !== 'node_modules'
        && (entry.isDirectory() || entry.isSymbolicLink()))
        .map(entry => scan(join(directory, entry.name), depth + 1, entry.isSymbolicLink())));
    } catch (error) {
      errors.push({ path, message: error instanceof Error && !('code' in error) ? error.message : '无法读取 Claude 技能。' });
    }
  }
  await Promise.all([...roots].map(path => scan(path, 0)));
  return { skills, errors };
}

export async function discoverSkillMapInstallations(directories: string[]) {
  const [codex, claude] = await Promise.all([
    discoverLocalSkills(directories).catch((error: unknown) => ({
      skills: [] as LocalSkill[],
      errors: [{ path: 'Codex', message: error instanceof Error ? error.message : '无法读取 Codex 技能。' }],
    })),
    discoverClaudeSkills(directories),
  ]);
  const skills = new Map<string, LocalSkill>();
  for (const skill of claude.skills) skills.set(skill.path, skill);
  for (const skill of codex.skills) skills.set(skill.path, { ...skill, installation: 'Codex' });
  return { skills: [...skills.values()], errors: [...codex.errors, ...claude.errors] };
}
