import { readFileSync, realpathSync } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { basename } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { CodexClient } from '../outadaptor/runtime/codex-client.js';
import { hashText, recordEvent } from '../observability/events.js';

export type LocalSkill = { name: string; path: string; description: string; enabled: boolean; installation?: 'Claude' | 'Codex';
  scope?: 'user' | 'repo' | 'system' | 'admin' };
const maxPreviewBytes = 256 * 1024;
export async function discoverLocalSkills(cwds: string[]) {
  const client = new CodexClient(() => {}, () => {});
  try {
    await client.initialize();
    const response = await client.request('skills/list', { cwds, forceReload: true });
    const entries = response.data as { cwd: string; skills: LocalSkill[]; errors: { path: string; message: string }[] }[];
    const unique = new Map(entries.flatMap(entry => entry.skills).map(skill => [skill.path, skill]));
    return { skills: [...unique.values()].sort((first, second) => first.name.localeCompare(second.name)),
      errors: [...new Map(entries.flatMap(entry => entry.errors || []).map(error => [error.path + error.message, error])).values()] };
  } finally { client.close(); }
}
export async function readLocalSkillDocument(skill: LocalSkill) {
  const resolvedPath = await realpath(skill.path);
  if (basename(resolvedPath) !== 'SKILL.md') throw new Error('技能文件路径已变化。');
  const file = await open(resolvedPath, 'r');
  try {
    const information = await file.stat();
    if (!information.isFile() || information.size > maxPreviewBytes) throw new Error('技能文件不可预览或超过大小限制。');
    const buffer = Buffer.alloc(maxPreviewBytes + 1);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead > maxPreviewBytes) throw new Error('技能文件超过预览大小限制。');
    const content = buffer.toString('utf8', 0, bytesRead);
    if (!content.trim()) throw new Error('技能文件内容为空。');
    return { name: skill.name, path: skill.path, content };
  } finally { await file.close(); }
}
export function resolveSkillReferences(references: string[], available: LocalSkill[]) {
  return references.map(reference => {
    const matches = available.filter(skill => skill.enabled !== false && (skill.path === reference || skill.name === reference));
    const files = new Map(matches.map(skill => [realpathSync(skill.path), skill]));
    if (!files.size) throw new Error('本地技能不可用或已禁用：' + reference);
    if (files.size > 1) throw new Error('本地技能存在同名版本，请在 Agent 中选择具体路径：' + reference);
    const skill = [...files.values()][0];
    const content = readFileSync(skill.path, 'utf8');
    if (!content.trim()) throw new Error('本地技能内容为空：' + reference);
    return { type: 'skill' as const, name: skill.name, path: skill.path, content, sha256: hashText(content) };
  });
}
export async function loadInvocationSkills(client: CodexClient, database: DatabaseSync, invocationId: string, cwd: string,
  pinned?: { name: string; path: string }[], registered?: {name:string;path:string;sha256:string}) {
  const agent = database.prepare(`SELECT a.* FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') a JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s ON s.agent_version_id=a.id
    JOIN run_agent_invocation i ON i.session_id=s.id WHERE i.id=?`).get(invocationId);
  if (!agent) throw new Error('本次执行缺少 Agent 版本。');
  const references: string[] = pinned ? pinned.map(skill => skill.path) : JSON.parse(String(agent.skills_json));
  if (!references.length && !registered) return { agent, skills: [] };
  const response = references.length ? await client.request('skills/list', { cwds: [cwd], forceReload: true }) : {data:[]};
  const skills = resolveSkillReferences(references, response.data.flatMap((entry: { skills: LocalSkill[] }) => entry.skills));
  if (registered) {
    const [selected] = resolveSkillReferences([registered.path],[{...registered,description:'',enabled:true}]);
    if (selected.sha256!==registered.sha256) throw Error('员工技能内容已经变化，请重新核对计划。');
    if (!skills.some(s=>s.path===selected.path)) skills.push(selected);
  }
  const invocation = database.prepare("SELECT connection_id FROM run_agent_invocation WHERE id=?").get(invocationId)!;
  for (const skill of skills) database.prepare("INSERT INTO run_skill_use(phase,id,name,path,content,sha256) VALUES('loaded',?,?,?,?,?)")
    .run(invocationId, skill.name, skill.path, skill.content, skill.sha256);
  recordEvent(database, invocation.connection_id, invocationId, 'agent.skills.loaded',
    { agentVersionId: agent.id, skills: skills.map(({ content, ...reference }) => reference) }, 'application');
  return { agent, skills };
}
