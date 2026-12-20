import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { hasEnglishSkillDescription } from '../../../../shared/skill-frontmatter';
import { discoverLocalSkills, readLocalSkillDocument } from '../../../brush-engine/common/skill/index';
import { discoverSkillMapInstallations } from '../skill/skill-map-discovery';
import { readToolbox } from './toolbox';

const run = promisify(execFile);

export class ToolboxLocalError extends Error {
  constructor(message: string, readonly status: 404 | 409 | 422 | 503) { super(message); }
}

export async function resolveToolboxLocalSkill(database: DatabaseSync, directories: string[], id: string) {
  const item = readToolbox(database).find(entry => entry.id === id && entry.review && entry.kind === '技能');
  if (!item) throw new ToolboxLocalError('找不到该收录技能。', 404);
  const pinned = database.prepare('SELECT coalesce(path,canonical_path) canonical_path FROM cfg_skill WHERE toolbox_id=?').get(id);
  const { skills } = await (pinned ? discoverSkillMapInstallations(directories) : discoverLocalSkills(directories));
  const matches = await Promise.all(skills.filter(skill => pinned || skill.name === item.name)
    .map(async skill => ({ skill, canonical: await realpath(skill.path).catch(() => '') })));
  const files = new Map(matches.filter(({ canonical }) => canonical && (!pinned || canonical === pinned.canonical_path))
    .map(({ skill, canonical }) => [canonical, skill]));
  if (!files.size) throw new ToolboxLocalError('本机未发现该技能的 SKILL.md。', 404);
  if (files.size > 1) throw new ToolboxLocalError('本机发现多个同名技能，无法确定正式收录的本地版本。', 409);
  const [canonical, skill] = files.entries().next().value!;
  return { ...skill, canonical };
}

export async function readToolboxLocalSkill(database: DatabaseSync, directories: string[], id: string) {
  const skill = await resolveToolboxLocalSkill(database, directories, id);
  const { content } = await readLocalSkillDocument(skill);
  const prose = content.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/u, '')
    .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\r\n]*`/gu, '');
  const han = prose.match(/\p{Script=Han}/gu)?.length ?? 0;
  const latin = prose.match(/\p{Script=Latin}/gu)?.length ?? 0;
  return { directory: dirname(skill.canonical), content, needsTranslation: (latin > 0 && han < latin / 5) || hasEnglishSkillDescription(content) };
}

export async function openToolboxSkillDirectory(directory: string) {
  await run('/usr/bin/open', [directory], { timeout: 5000 });
}

