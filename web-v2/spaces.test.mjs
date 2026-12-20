import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createApplication } from '../server/brush-adaptor/api/http.ts';
import { openDatabase } from '../server/brush-infrastructure/persistence/database.js';
import { testRoot } from '../server/brush-starter/tests/paths.js';
import { frontend } from './server.mjs';
import { saveWorkflowConfig } from '../server/brush-engine/execution/workflow/configuration.ts';
import { tickConfiguredWorkflows } from '../server/brush-engine/execution/scheduling/scheduler.ts';
import { execFileSync } from 'node:child_process';
import { registerSkill } from '../server/brush-engine/common/skill/index.ts';
import { bindSkill } from '../server/brush-infrastructure/outadaptor/repository/skill.ts';
import { createUnifiedStorage } from '../server/brush-infrastructure/persistence/sqlite/storage.ts';

import { writeFileSync, mkdirSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

test('项目工作区：项目设置、文件、事项和会话隔离', async (t) => {
  const root = mkdtempSync(join(testRoot, 'spaces-'));
  const parent = join(process.cwd(), 'dist');
  mkdirSync(parent, { recursive: true });
  const projectPath = mkdtempSync(join(parent, 'verify-project-'));
  t.after(() => rmSync(projectPath, { recursive: true, force: true }));
  const database = openDatabase(join(root, 'everbrush.sqlite'));
  const backend = createApplication({ database, root, token: randomUUID() });
  const app = createServer((req, res) => frontend(req, res, backend.address().port));
  t.after(async () => {
    for (const server of [app, backend]) await new Promise((resolve) => server.close(resolve));
    database.close();
    rmSync(root, { recursive: true, force: true });
  });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  const browserTest = process.env.EVERBRUSH_ORCA_PLAYWRIGHT;
  const browserPort = Number(process.argv[2]);
  if (browserTest) assert.ok(browserPort > 1024 && browserPort !== 4397 && browserPort !== 4318);
  app.listen(browserTest ? browserPort : 0, '127.0.0.1');
  await once(app, 'listening');
  const host = '127.0.0.1:' + (browserTest ? browserPort : 4397);
  function call(path, body, origin = 'http://' + host) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port: app.address().port,
          path,
          method: body ? 'POST' : 'GET',
          headers: { host, origin, 'content-type': 'application/json' },
        },
        async (res) => {
          let text = '';
          for await (const chunk of res) text += chunk;
          resolve({ status: res.statusCode, data: JSON.parse(text) });
        },
      );
      req.on('error', reject);
      req.end(body && JSON.stringify(body));
    });
  }
  async function ok(path, body) {
    const { status, data } = await call(path, body);
    assert.ok(status >= 200 && status < 300, path + ' ' + JSON.stringify(data.error ?? data.message));
    return data;
  }

  const note = randomUUID().slice(0, 8);
  writeFileSync(join(projectPath, 'README.md'), '# 工作区验证\n文件编号 ' + note);
  const { id } = await ok('/api/commands/add-project-folder', {
    path: projectPath,
    name: '项目会话验证',
    createFolder: false,
  });
  const url = '/api/projects/' + id;
  await ok('/api/commands/rename-project', { id, name: '工作区联调', purpose: '验证项目对话' });
  assert.equal((await ok('/api/overview')).projects.find((p) => p.id === id).name, '工作区联调');
  assert.equal((await call('/api/commands/delete-configuration', { kind: 'unknown', id })).status, 403);
  assert.ok((await ok(url + '/files')).entries.some((e) => e.name === 'README.md'));
  assert.ok((await ok(url + '/files?preview=1&path=README.md')).content.includes(note));
  assert.ok((await call(url + '/files?preview=1&path=..%2FREADME.md')).status >= 400);
  const workId = randomUUID(),
    workCode = randomUUID().slice(0, 8);
  database
    .prepare(
      "INSERT INTO biz_work_item(id,project_id,title,purpose,scope,owner,status,created_at) VALUES(?,?,?,?,'project','local-user','pending',?)",
    )
    .run(workId, id, '核对文件', '事项编号 ' + workCode, Date.now());
  assert.ok((await ok(url + '/workspace')).pending.some((i) => i.id === workId));
  assert.equal((await call(url + '/chat?work=unknown')).status, 404);
  assert.equal((await ok(url + '/chat')).sessionId, null);
  assert.equal((await ok(url + '/chat?work=' + workId)).sessionId, null);
  const git = (...args) => execFileSync('git', args, { cwd: projectPath });
  git('init', '-q', '-b', 'main');
  git('add', 'README.md');
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.org',
    'commit',
    '--no-gpg-sign',
    '-qm',
    '验证分支读取',
  );
  git('branch', 'review');
  writeFileSync(join(projectPath, 'README.md'), '当前目录 ' + randomUUID());
  database
    .prepare('UPDATE biz_project SET employee_ids=? WHERE id=?')
    .run(JSON.stringify(['self-evolution', 'followup']), id);
  registerSkill(
    createUnifiedStorage(database),
    { id: 'product-evolution', path: '.agents/skills/product-evolution/SKILL.md', scope: 'project' },
    process.cwd(),
  );
  bindSkill(database, 'self-evolution', 'product-evolution');
  database.prepare("UPDATE cfg_workflow SET enabled=1 WHERE id='self-evolution'").run();
  const options = await ok(url + '/chat-options?employee=self-evolution');
  assert.ok(options.branches.includes('review') && options.current === 'main');
  assert.ok(options.skills.some((s) => s.id === 'product-evolution'));
  assert.ok(options.workflows.some((w) => w.id === 'self-evolution'));
  const pick = {
    employee: 'self-evolution',
    workflow: 'self-evolution',
    skill: 'product-evolution',
    branch: 'review',
    mode: 'check',
  };
  saveWorkflowConfig(database, {
    id: 'orca-review',
    key: 'orca-review',
    name: '人工核对',
    objective: '读取真实审核状态',
    description: '',
    enabled: true,
    employeeIds: ['self-evolution'],
    nodes: [
      {
        key: 'review',
        name: '人工确认',
        type: 'human',
        executorKind: 'human',
        config: { instruction: '确认核对结果' },
      },
    ],
    edges: [],
  });
  const start = {
    requestId: randomUUID(),
    projectId: id,
    employee: pick.employee,
    workflow: 'orca-review',
    message: '核对进展',
    confirmed: true,
  };
  const command = '/api/commands/chat-workflow';
  assert.equal((await call(command, { ...start, confirmed: false })).status, 409);
  const run = await ok(command, start);
  assert.equal((await ok(command, start)).id, run.id);
  assert.equal((await call(command, { ...start, message: '不同的请求' })).status, 409);
  await tickConfiguredWorkflows(database);
  assert.equal((await ok(url + '/chat-workflow/' + run.id)).status, 'waiting_input');
  for (const patch of [
    { employee: 'ads' },
    { skill: 'missing' },
    { workflow: 'delivery' },
    { branch: 'absent' },
    { mode: 'write' },
  ]) {
    const response = await call('/api/commands/project-chat', {
      projectId: id,
      requestId: randomUUID(),
      message: '核对',
      selection: { ...pick, ...patch },
    });
    assert.equal(response.status, 400);
  }
  if (browserTest) {
    const { chromium } = await import(browserTest);
    const browser = await chromium.launch({ channel: 'chrome' });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto('http://' + host + '/spaces?project=' + id);
      const field = (label) => page.getByLabel(label, { exact: true });
      const composer = field('项目聊天草稿');
      await composer.press('@');
      await field('选择数字员工').selectOption(pick.employee);
      await field('选择技能').selectOption(pick.skill);
      await field('选择工作流').selectOption(pick.workflow);
      await field('选择分支').selectOption(pick.branch);
      await field('对话模式').selectOption(pick.mode);
      await field('引用项目文件').click();
      await field('引用文件路径').fill('README.md');
      await composer.fill('只回答引用中的文件编号。不要改文件。');
      await composer.press('Shift+Enter');
      assert.ok((await composer.inputValue()).includes('\n'));
      await field('发送消息').click();
      await page.locator('.project-chat-answer').filter({ hasText: note }).first().waitFor({ timeout: 120000 });
      await composer.fill('只回答刚才的文件编号。');
      await field('发送消息').click();
      await page.locator('.project-chat-answer').filter({ hasText: note }).nth(1).waitFor({ timeout: 120000 });
      assert.ok((await page.locator('.project-chat-status').last().innerText()).includes('续接'));
      assert.equal(git('branch', '--show-current').toString().trim(), 'main');
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  }
  if (process.env.EVERBRUSH_VERIFY_PROJECT_CHAT !== '1') return;
  async function turn(message, work = false, reference, selection) {
    const payload = {
      projectId: id,
      requestId: randomUUID(),
      message,
      workId: work ? workId : '',
      reference,
      selection,
    };
    const result = await ok('/api/commands/project-chat', payload);
    const endpoint = url + '/chat?' + new URLSearchParams({ ...selection, ...(work ? { work: workId } : {}) });
    assert.equal((await ok('/api/commands/project-chat', payload)).sessionId, result.sessionId);
    for (let i = 0; i < 210; i++) {
      const snapshot = await ok(endpoint);
      const current = snapshot.turns.find((t) => t.id === payload.requestId);
      if (current && !['running', 'queued'].includes(current.status)) {
        assert.equal(current.status, 'completed', current.error || current.status);
        const binding = database
          .prepare('SELECT sandbox,model FROM run_runtime_binding WHERE scope=?')
          .get('project-chat:' + id + ':' + result.sessionId);
        assert.equal(binding.sandbox, 'danger-full-access');
        assert.equal(binding.model, snapshot.model);
        console.log({
          work,
          model: binding.model,
          sandbox: binding.sandbox,
          resumed: current.resumed,
          tools: current.activity.map((a) => a.label),
        });
        return { ...current, session: result.sessionId };
      }
      await sleep(1000);
    }
    throw Error('未取得 Codex 回执');
  }
  const scoped = await turn(
    '请回答所选数字员工名称、技能 id、工作流名称以及引用中的文件编号，只列四项。',
    false,
    'README.md',
    pick,
  );
  for (const value of [note, '能力进化', 'product-evolution', '运行问题发现与改进'])
    assert.ok(scoped.answer.includes(value), value);
  const resumed = await turn('只回答上一轮的文件编号。', false, undefined, pick);
  assert.ok(resumed.resumed && resumed.answer.includes(note));
  assert.equal((await ok(url + '/chat')).sessionId, null);
  assert.equal(git('branch', '--show-current').toString().trim(), 'main');
  writeFileSync(join(projectPath, 'README.md'), '文件编号 ' + note);
  const first = await turn('只读验证，请用本地命令读取当前项目 README.md，只回答文件编号。不要修改文件。');
  assert.ok(first.answer.includes(note));
  const second = await turn('请只回答上一轮我让你读取的文件编号，不需要使用工具。');
  assert.ok(second.resumed && second.session === first.session && second.answer.includes(note));
  const work = await turn('只回答事项编号和引用文件的文件编号，不使用工具。', true, 'README.md');
  assert.ok(work.session !== first.session && work.answer.includes(note) && work.answer.includes(workCode));
  const again = await turn('只回答上轮的事项编号，不使用工具。', true);
  assert.ok(again.resumed && again.session === work.session && again.answer.includes(workCode));
  const requestId = randomUUID();
  await ok('/api/commands/project-chat', {
    projectId: id,
    requestId,
    message: '只读检查 README.md 并说明内容，不修改文件。',
  });
  const status = async () => (await ok(url + '/chat?turn=' + requestId)).turns[0]?.status;
  for (let i = 0; i < 100 && (await status()) === 'queued'; i++) await sleep(100);
  assert.equal(await status(), 'running');
  await ok('/api/commands/stop-project-chat', { id: requestId });
  for (let i = 0; i < 100 && (await status()) === 'running'; i++) await sleep(100);
  assert.equal(await status(), 'interrupted');
});
