import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants, closeSync, fstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, rmdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { Hono } from 'hono';
import { projectDirectoryQuery, ProjectDirectoryError, verifyProjectDirectory } from '../../brush-infrastructure/outadaptor/context/project-directory.js';

const blockedNames = /^(?:\.git|\.runtime|\.everbrush|\.ssh|\.aws|\.gnupg|\.env(?:\..*)?|\.npmrc|\.netrc|node_modules|id_(?:rsa|ed25519|ecdsa|dsa)|.*\.(?:key|pem|p12|pfx))$/i;
const maxPreviewBytes = 2 * 1024 * 1024;
const imageTypes: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' };
const materialLocations = {
  memory: ['memory', '.memory', 'memories', '.agents/memory', '.claude/memory', '项目记忆', '记忆', 'MEMORY.md'],
  skills: ['skills', '.agents/skills', '.claude/skills', '.codex/skills', '项目技能', '技能'],
  knowledge: ['.knowledge', 'knowledge', 'knowledge-base', '.agents/knowledge', '项目知识库', '知识库', 'docs/知识库'],
};
const runGit = promisify(execFile);

export async function projectBranches(root: string) {
  try {
    const { stdout } = await runGit('git', ['for-each-ref', '--format=%(HEAD) %(refname:short)', 'refs/heads'], {
      cwd: root, timeout: 3000, maxBuffer: 256 * 1024,
    });
    const rows = stdout.split('\n').filter(Boolean);
    return { current: rows.find(row => row.startsWith('* '))?.slice(2) ?? null, branches: rows.map(row => row.slice(2)) };
  } catch (error) {
    if ((error as { code?: string | number }).code === 128) return { current: null, branches: [] };
    throw new ProjectDirectoryError('无法读取本地分支。');
  }
}

async function fileChanges(root: string, path: string) {
  if (!path) throw new ProjectDirectoryError('请选择要查看变更的文件。');
  const file = previewFile(root, path);
  if (!('content' in file)) return { message: '此文件类型没有文本变更视图。' };
  const options = { cwd: root, timeout: 4000, maxBuffer: maxPreviewBytes };
  try {
    const { stdout: head } = await runGit('git', ['rev-parse', '--verify', 'HEAD'], options);
    const { stdout: prefix } = await runGit('git', ['rev-parse', '--show-prefix'], options);
    const treePath = prefix.replace(/\r?\n$/, '') + path;
    const { stdout: entry } = await runGit('git', ['--literal-pathspecs', 'ls-tree', '--full-tree', head.trim(), '--', treePath], options);
    const blob = entry.match(/^100[0-7]{3} blob ([a-f\d]+)\t/)?.[1];
    if (!blob) return { message: 'Git HEAD 中没有此文件的文本版本。' };
    const { stdout } = await runGit('git', ['cat-file', 'blob', blob], { ...options, encoding: 'buffer' });
    const before = new TextDecoder('utf-8', { fatal: true }).decode(stdout);
    return before === file.content ? { message: '与 Git HEAD 相比没有变更。' } : { before };
  } catch (error) {
    if ((error as { code?: string | number }).code === 128) return { message: '此目录没有可读取的 Git 基线。' };
    throw new ProjectDirectoryError('无法读取文件变更，可能超出预览大小或读取时间。');
  }
}

function validateEntry(path: string) {
  if (path && path.split('/').some(segment => !segment || segment === '.' || segment === '..' ||
    segment.includes('\\') || segment.includes('\0') || blockedNames.test(segment))) {
    throw new ProjectDirectoryError('该路径不能在项目中打开。');
  }
}

function resolveEntry(root: string, path: string) {
  validateEntry(path);
  const candidate = resolve(root, path);
  const canonical = realpathSync(candidate);
  const within = relative(root, canonical);
  if (canonical !== candidate || isAbsolute(within) || within === '..' || within.startsWith('..' + sep)) {
    throw new ProjectDirectoryError('该路径不能在项目中打开。');
  }
  return canonical;
}

function listDirectory(directory: string) {
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => !blockedNames.test(entry.name) && (entry.isDirectory() || entry.isFile()))
    .map(entry => ({ name: entry.name, kind: entry.isDirectory() ? 'directory' as const : 'file' as const }))
    .sort((first, second) => first.kind.localeCompare(second.kind) || first.name.localeCompare(second.name, 'zh-CN', { numeric: true }));
}

export function previewFile(directory: string, path: string) {
  const file = openSync(resolveEntry(directory, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(file);
    const current = statSync(resolveEntry(directory, path));
    if (!opened.isFile() || opened.dev !== current.dev || opened.ino !== current.ino) {
      throw new ProjectDirectoryError('文件已发生变化，请刷新目录后重试。');
    }
    if (opened.size > maxPreviewBytes) throw new ProjectDirectoryError('文件超过 2 MB，无法在此预览。');
    const buffer = Buffer.alloc(opened.size + 1);
    const bytes = buffer.subarray(0, readSync(file, buffer));
    if (bytes.length > maxPreviewBytes || bytes.length !== opened.size) {
      throw new ProjectDirectoryError('文件已发生变化，请重新打开。');
    }
    const extension = basename(path).split('.').at(-1)?.toLowerCase() ?? '';
    const mime = Object.hasOwn(imageTypes, extension) ? imageTypes[extension] : undefined;
    if (mime) return { kind: 'image', src: 'data:' + mime + ';base64,' + bytes.toString('base64') };
    if (!bytes.includes(0)) {
      try {
        return { kind: /^(md|markdown)$/.test(extension) ? 'markdown' : 'text', content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
      } catch { /* Binary or non-UTF-8 content. */ }
    }
    throw new ProjectDirectoryError('此文件格式暂不支持网页预览。');
  } finally {
    closeSync(file);
  }
}

export async function branchReference(root:string, branch:string, path?:string) {
  const options={cwd:root,timeout:4000,maxBuffer:maxPreviewBytes};
  try {
    const {stdout}=await runGit('git',['rev-parse','--verify','--end-of-options','refs/heads/'+branch+'^{commit}'],options);
    const commit=stdout.trim();
    const prefix=(await runGit('git',['rev-parse','--show-prefix'],options)).stdout.trimEnd();
    if(!path)return {commit,prefix};
    validateEntry(path);
    const entry=await runGit('git',['--literal-pathspecs','ls-tree','--full-tree',commit,'--',prefix+path],options);
    const blob=entry.stdout.match(/^100[0-7]{3} blob ([a-f\d]+)\t/)?.[1];
    if(!blob)throw new Error();
    const file=await runGit('git',['cat-file','blob',blob],{...options,encoding:'buffer'});
    const content=new TextDecoder('utf-8',{fatal:true}).decode(file.stdout);
    if(content.includes('\0')||content.length>24000)throw new Error();
    return {commit,prefix,content};
  } catch {
    throw new ProjectDirectoryError('请核对本地分支和引用路径，分支引用限 24,000 字符以内的文本文件。');
  }
}

export function readProjectChatReference(directory: string, path: string) {
  const file = previewFile(directory, path);
  if (typeof file.content !== 'string') throw new ProjectDirectoryError('聊天引用当前支持文本文件。');
  if (file.content.length > 24000) throw new ProjectDirectoryError('引用文件超过 24,000 字符，请改用较短的文件。');
  return file.content;
}

export function registerProjectFiles(app: Hono, database: DatabaseSync) {
  app.get('/api/projects/:id/files', async context => {
    const id = context.req.param('id');
    const project = database.prepare("SELECT id FROM biz_project WHERE id=? AND owner='local-user' AND archived_at IS NULL").get(id);
    if (!project) return context.json({ message: '项目不存在或无法访问。' }, 404);
    try {
      const root = verifyProjectDirectory(database.prepare(projectDirectoryQuery).get(id)?.local_path);
      if (context.req.query('branches') === '1') return context.json(await projectBranches(root));
      const path = context.req.query('path') ?? '';
      if (context.req.query('diff') === '1') return context.json(await fileChanges(root, path));
      if (context.req.query('preview') === '1') return context.json(previewFile(root, path));
      const entries = listDirectory(resolveEntry(root, path));
      if (path) return context.json({ entries });
      const materials = Object.entries(materialLocations).map(([category, locations]) => ({
        category,
        entries: locations.flatMap(location => {
          try {
            if (category === 'knowledge' && location === 'knowledge') {
              const projectKnowledge = location + '/' + id;
              if (listDirectory(resolveEntry(root, location)).some(entry => entry.kind === 'directory' && entry.name === id)) {
                return [{ name: projectKnowledge, kind: 'directory' }];
              }
            }
            const entry = statSync(resolveEntry(root, location));
            if (entry.isDirectory()) return [{ name: location, kind: 'directory' }];
            if (entry.isFile()) return [{ name: location, kind: 'file' }];
          } catch (error) {
            if (!(error instanceof ProjectDirectoryError) && !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM']
              .includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
          }
          return [];
        }),
      }));
      return context.json({ entries, materials });
    } catch (error) {
      if (error instanceof ProjectDirectoryError) return context.json({ message: error.message }, 400);
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        return context.json({ message: '路径已失效或无法读取，请刷新目录。' }, 404);
      }
      throw error;
    }
  });

  app.post('/api/commands/add-project-folder', async context => {
    const input = await context.req.json().catch(() => null);
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const purpose = typeof input?.purpose === 'string' ? input.purpose.trim() : '';
    const createFolder = input?.createFolder === true;
    const defaultEmployeeId = input?.defaultEmployeeId;
    if (defaultEmployeeId != null && (typeof defaultEmployeeId !== 'string' || !defaultEmployeeId.trim()))
      return context.json({ message: '请填写有效的员工标识。' }, 400);
    if (defaultEmployeeId && !database.prepare("SELECT 1 FROM cfg_digital_employee WHERE id=? AND retired_at IS NULL AND enabled=1").get(defaultEmployeeId))
      return context.json({ message: '默认员工不存在或未启用。' }, 409);
    if (!name || name.length > 80 || purpose.length > 1000) return context.json({ message: '请填写项目名称，名称最多 80 字，描述最多 1000 字。' }, 400);
    let folder: string;
    try {
      const requestedPath: string = typeof input?.path === 'string' ? input.path.trim() : '';
      if (requestedPath.length > 4096 || !isAbsolute(requestedPath) || requestedPath.split(sep)
        .some(segment => segment === '..' || segment === '.' || blockedNames.test(segment) || segment.includes('\0'))) {
        throw new ProjectDirectoryError('请输入有效的项目绝对路径。');
      }
      folder = createFolder ? resolve(verifyProjectDirectory(dirname(requestedPath)), basename(requestedPath)) : verifyProjectDirectory(requestedPath);
      if (folder === dirname(folder) || folder === homedir() || folder.split(sep).some(segment => blockedNames.test(segment))) {
        throw new ProjectDirectoryError('请选择具体的项目目录。');
      }
    } catch (error) {
      if (error instanceof ProjectDirectoryError) return context.json({ message: error.message }, 400);
      throw error;
    }
    const now = Date.now();
    const uri = pathToFileURL(folder).href;
    let folderCreated = false;
    database.exec('BEGIN IMMEDIATE');
    try {
      const linked = database.prepare(`SELECT p.id, p.name FROM biz_project p JOIN (SELECT project_id,id AS resource_id,purpose,allowed_actions_json FROM biz_resource WHERE project_id IS NOT NULL) pr ON pr.project_id=p.id
        JOIN biz_resource r ON pr.resource_id=r.id WHERE p.archived_at IS NULL AND (r.canonical_uri=? OR r.local_path=?) LIMIT 1`).get(uri, folder);
      if (linked) {
        database.exec('ROLLBACK');
        return context.json({ message: '该目录已关联项目「' + linked.name + '」。' }, 409);
      }
      if (createFolder) {
        mkdirSync(folder, { mode: 0o700 });
        folderCreated = true;
      }
      const id = randomUUID();
      const resource = database.prepare(`SELECT id FROM biz_resource r WHERE (canonical_uri=? OR local_path=?)
        AND NOT EXISTS(SELECT 1 FROM (SELECT project_id,id AS resource_id,purpose,allowed_actions_json FROM biz_resource WHERE project_id IS NOT NULL) p WHERE p.resource_id=r.id) ORDER BY id LIMIT 1`).get(uri, folder);
      const resourceId = String(resource?.id ?? randomUUID());
      if (!resource) database.prepare("INSERT INTO biz_resource (id,kind,canonical_uri,local_path,created_at) VALUES (?,?,?,?,?)")
        .run(resourceId, 'directory', uri, folder, now);
      database.prepare("INSERT INTO biz_project (id,name,purpose,owner,rules_json,created_at) VALUES (?,?,?,?,?,?)")
        .run(id, name, purpose, 'local-user', defaultEmployeeId ? JSON.stringify({defaultEmployeeId}) : '{}', now);
      if (defaultEmployeeId) database.prepare(`WITH input_row(project_id,employee_id) AS (VALUES (?,?))
UPDATE biz_project SET employee_ids=json_insert(employee_ids,'$[#]',(SELECT employee_id FROM input_row)) WHERE id=(SELECT project_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) WHERE project_id IS (SELECT project_id FROM input_row) AND employee_id IS (SELECT employee_id FROM input_row))`).run(id, defaultEmployeeId);
      database.prepare(`WITH input_row(project_id,resource_id,purpose,allowed_actions_json) AS (VALUES (?,?,?,?))
UPDATE biz_resource SET project_id=(SELECT project_id FROM input_row),purpose=(SELECT purpose FROM input_row),allowed_actions_json=(SELECT allowed_actions_json FROM input_row) WHERE id=(SELECT resource_id FROM input_row)`)
        .run(id, resourceId, '本地项目文件', '["read"]');
      database.exec('COMMIT');
      return context.json({ id }, 201);
    } catch (error) {
      database.exec('ROLLBACK');
      if (folderCreated) {
        try { rmdirSync(folder); } catch { throw new Error('项目登记失败，且新目录无法撤回。', { cause: error }); }
      }
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return context.json({ message: '目录已存在，请返回并选择打开本地文件夹。' }, 409);
      if (['EACCES', 'EPERM', 'ENOENT'].includes(code ?? '')) return context.json({ message: '无法创建文件夹，请检查上级目录和写入权限。' }, 400);
      throw error;
    }
  });
}
