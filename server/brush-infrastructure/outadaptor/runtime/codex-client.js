import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { storagePaths } from '../../persistence/paths.js';

const RPC_TIMEOUT_MS = 60000;
const personalCodexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
const executionCodexHome = process.env.EVERBRUSH_CODEX_HOME || storagePaths().codex;
function disabledServers(home) {
  let config;
  try { config = readFileSync(join(home, 'config.toml'), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  // CLI table overrides merge with user settings. Explicitly disable each registered server.
  const names = [...config.matchAll(/^\s*\[mcp_servers\.["']?([\w-]+)["']?\]/gm)].map(match => match[1]);
  return names.flatMap(name => ['-c', 'mcp_servers.' + name + '.enabled=false']);
}
export function requireAgentConsent(method, interactiveChat = false) {
  if (interactiveChat && process.env.EVERBRUSH_ALLOW_FULL_ACCESS === undefined) return;
  if (['thread/start','thread/resume','thread/fork','turn/start','turn/steer','review/start'].includes(method)
      && process.env.EVERBRUSH_ALLOW_FULL_ACCESS !== '1') {
    throw Error('当前执行未启用。仅在可信项目中确认完整权限风险后，设置 EVERBRUSH_ALLOW_FULL_ACCESS=1 并重启。');
  }
}
export class CodexClient {
  sequence = 0;
  pending = new Map();
  closed = false;
  constructor(onMessage, onFailure, allowLocalReads = false, readPersonalHistory = false, publicSearch = false, interactiveChat = false) {
    this.interactiveChat = interactiveChat;
    this.onMessage = onMessage;
    this.onFailure = onFailure;
    const disabled = ['plugins', 'apps', 'hooks', 'multi_agent', 'browser_use', 'computer_use'];
    if (!allowLocalReads) disabled.push('shell_tool', 'unified_exec');
    if (!readPersonalHistory) {
      mkdirSync(executionCodexHome, { recursive: true, mode: 0o700 });
      mkdirSync(storagePaths().codex, { recursive:true, mode:0o700 });
    }
    const storage = readPersonalHistory ? { CODEX_HOME: personalCodexHome } : {
      CODEX_HOME: executionCodexHome, CODEX_SQLITE_HOME: storagePaths().codex,
    };
    this.child = spawn('codex', ['app-server', '--listen', 'stdio://', ...disabled.flatMap(key => ['--disable', key]),
      ...(allowLocalReads ? ['--enable', 'shell_tool', '--enable', 'unified_exec'] : []),
      '-c', publicSearch && !allowLocalReads && !readPersonalHistory ? 'web_search="live"' : 'web_search="disabled"', '-c', 'mcp_servers={}',
      ...disabledServers(storage.CODEX_HOME),
    ],
    { stdio: 'pipe', env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
      LANG: process.env.LANG, SystemRoot: process.env.SystemRoot, ...storage } });
    createInterface({ input: this.child.stdout }).on('line', line => {
      if (this.closed) return;
      try { this.receive(JSON.parse(line)); } catch (error) { this.fail(error); }
    });
    createInterface({ input: this.child.stderr }).on('line', line => {
      if (this.closed) return;
      try { onMessage('stderr', { text: line }); } catch (error) { this.fail(error); }
    });
    this.child.once('error', error => this.fail(error));
    this.child.once('exit', code => { if (!this.closed) this.fail(new Error(`Codex exited: ${code}`)); });
    this.child.stdin.on('error', error => this.fail(error));
  }
  receive(message) {
    if (message.method) {
      this.onMessage(message.method, message.params || {});
      if (message.id !== undefined) {
        this.write({ id: message.id, error: { code: -32601, message: 'This diagnostic workflow does not authorize tool or approval requests' } });
        this.fail(new Error(`Unexpected server request: ${message.method}`));
      }
      return;
    }
    const waiting = this.pending.get(message.id);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.pending.delete(message.id);
    if (message.error) waiting.reject(new Error(message.error.message));
    else waiting.resolve(message.result);
  }
  write(message) {
    if (this.closed) throw new Error('Codex connection closed');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  request(method, params) {
    requireAgentConsent(method, this.interactiveChat);
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`RPC timeout: ${method}`)); }, RPC_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      try { this.write({ id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  async initialize() {
    await this.request('initialize', { clientInfo: { name: 'everbrush', version: '0.2.0' }, capabilities: { experimentalApi: true } });
    this.write({ method: 'initialized' });
  }
  fail(error) { if (!this.closed) { this.close(); this.onFailure(error); } }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const waiting of this.pending.values()) { clearTimeout(waiting.timer); waiting.reject(new Error('Codex disconnected')); }
    this.pending.clear();
    this.child.stdin.end();
    this.child.kill();
  }
}
