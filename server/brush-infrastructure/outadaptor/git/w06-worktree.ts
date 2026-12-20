import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { storagePaths } from '../../persistence/paths.js';
import type { DatabaseSync } from 'node:sqlite';
import { ProjectDirectoryError } from '../context/project-directory.js';

const worktreeRoot = resolve(storagePaths().worktrees, 'w06');
export const w06FeatureBranch = /^feature\/\d{8}\/[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

function git(directory: string, ...args: string[]) {
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', timeout: 30000 }).trim();
}

export function w06WorkingVersion(directory: string, changeId: string, baseRevision = 'HEAD') {
  const entries = new Set([
    ...git(directory, 'diff', '--name-only', '--no-renames', '-z', baseRevision).split('\0'),
    ...git(directory, 'ls-files', '--others', '--exclude-standard', '-z').split('\0'),
  ]);
  const planDirectory = 'docs/' + changeId + '/';
  const paths = [...entries].filter(path => path && !(path.startsWith(planDirectory) && /\.(md|json)$/.test(path))
    && !(path.startsWith('docs/verification/') && /\.(md|json)$/.test(path))
    && path !== 'docs/test-cases/regression-' + changeId + '.md' && path !== '待手动操作文档.md').sort();
  const hash = createHash('sha256').update(git(directory, 'rev-parse', baseRevision));
  for (const path of paths) {
    const file = resolve(directory, path);
    if (!existsSync(file)) {
      hash.update(JSON.stringify([path, 'removed']));
      continue;
    }
    const stat = lstatSync(file);
    const contents = stat.isSymbolicLink() ? readlinkSync(file) : readFileSync(file);
    hash.update(JSON.stringify([path, stat.mode, createHash('sha256').update(contents).digest('hex')]));
  }
  return hash.digest('hex');
}

export function prepareW06Worktree(database: DatabaseSync, repository: string, runId: string, stage: 'code' | 'verification',
  approvedBase?: string, approvedBranch?: string) {
  const reviewed = database.prepare(`SELECT a.result_json,d.decided_at,w.title FROM run_workflow_step s JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') a ON a.step_id=s.id
    JOIN biz_decision d ON d.id=s.id AND d.status='resolved' AND d.decided_by='local-user'
    JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=d.work_item_id
    WHERE s.run_id=? AND s.step_key='design' AND s.status='succeeded'
      AND json_extract(d.answer_json,'$.effect')='continue' AND json_extract(a.result_json,'$.output.reviewPassed')=1`).get(runId);
  if (!reviewed) throw new ProjectDirectoryError('缺少「此刻」通过的 W06 方案评审。');
  const assessment = JSON.parse(String(reviewed.result_json)).output;
  const legacyBranch = 'codex/w06-' + runId;
  const directory = resolve(worktreeRoot, runId);
  try {
    const common = (path: string) => git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    if (!existsSync(directory)) {
      if (stage !== 'code') throw new Error('未找到编码工作区');
      const slug = typeof assessment.branchSlug === 'string' ? assessment.branchSlug : '';
      const run = database.prepare(`SELECT created_at FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) WHERE id=?`).get(runId);
      const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
        .format(new Date(Number(run?.created_at))).replaceAll('-', '');
      const branch = 'feature/' + date + '/' + slug + '_local-user';
      if (!slug || !w06FeatureBranch.test(branch) || slug.length > 64) throw new Error('已通过的方案缺少有效的英文分支名称');
      const reviewedCommit = [...new Set(String(assessment.recommendation).match(/\b[0-9a-f]{40}\b/g) ?? [])];
      const head = git(repository, 'rev-parse', 'HEAD');
      if (!reviewedCommit.includes(head)) throw new Error('方案未记录与仓库当前 HEAD 一致的完整 Git 基线');
      mkdirSync(dirname(directory), { recursive: true, mode: 0o700 });
      git(repository, 'worktree', 'add', '-b', branch, directory, head);
    }
    const branch = git(directory, 'branch', '--show-current');
    if (common(directory) !== common(repository) || (approvedBranch ? branch !== approvedBranch
      : branch !== legacyBranch && !w06FeatureBranch.test(branch))) {
      throw new Error('工作区的仓库或分支与本次运行不一致');
    }
    const changeId = 'w06-' + runId;
    const path = 'docs/' + changeId;
    const td = path + '/td.md', state = path + '/state.json';
    if (stage === 'code') {
      mkdirSync(resolve(directory, path), { recursive: true });
      const confirmedAt = new Date(Number(reviewed.decided_at)).toISOString();
      const stateDocument = JSON.stringify({ req_name: reviewed.title, change_id: changeId,
        created_at: confirmedAt, updated_at: confirmedAt,
        phases: { clarification: 'done', design: 'done', review: 'pass', confirmation: 'done', final_doc: 'done' },
        artifacts: { td_doc: td } }, null, 2) + '\n';
      const tdPath = resolve(directory, td);
      const approvedText = String(assessment.recommendation).trim() + '\n';
      if (!existsSync(tdPath)) writeFileSync(tdPath, approvedText, { flag: 'wx' });
      if (readFileSync(tdPath, 'utf8') !== approvedText) throw new Error('工作区方案与已批准方案不一致');
      if (!existsSync(resolve(directory, state))) writeFileSync(resolve(directory, state), stateDocument, { flag: 'wx' });
    }
    const baseRevision = approvedBase ?? git(directory, 'rev-parse', 'HEAD');
    if (!/^[a-f0-9]{40}$/.test(baseRevision)) throw new Error('研发工作区缺少有效基线');
    const version = w06WorkingVersion(directory, changeId, baseRevision);
    if (stage === 'verification') {
      const previous = database.prepare(`SELECT json_extract(a.result_json,'$.version') AS version
        FROM run_workflow_step s JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') a ON a.step_id=s.id
        WHERE s.run_id=? AND s.step_key='code' AND s.status='succeeded' ORDER BY a.attempt_no DESC LIMIT 1`).get(runId);
      if (previous?.version && previous.version !== version) throw new Error('已通过编码检查的工作区内容发生变化，需重新验证编码版本');
    }
    return { directory, branch, revision: git(directory, 'rev-parse', 'HEAD'), baseRevision, changeId, td, state, version };
  } catch (error) {
    throw new ProjectDirectoryError('W06 工作区准备失败：' + (error instanceof Error ? error.message : String(error)));
  }
}
