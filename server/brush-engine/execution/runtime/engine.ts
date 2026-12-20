import {prepareAssessment} from '../../triage/assessment/material';
import {evidenceExecutor} from './evidence';
import {checkChildren} from '../workflow/freeze.js';
import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {jobChanged} from '../../../brush-infrastructure/events/record.js';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import { SignalError, transaction, record, text, checkedJson } from '../../signal/ingress/validation';
import { applyAssessment } from '../../triage/assessment/assessment';
import { adoptPlan } from '../orchestration/planner';
import { event, type Job } from '../../../brush-infrastructure/outadaptor/repository/execution';
import { executeModel } from './model';
import { CodexClient } from '../../../brush-infrastructure/outadaptor/runtime/codex-client.js';
import { ExecutionExecutors } from './executors';
import { redact } from '../../../brush-infrastructure/observability/events.js';
import { applyLocalWrite, executeLocalWrite, localWriteRef, processMayBeAlive, testLocalWrite } from './local-write';
import { sealDelivery } from './delivery';
import { workItems } from '../../../brush-infrastructure/outadaptor/repository/workitem';

const LEASE_MS = 300000;
export class ExecutionEngine {
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private readonly inspections = new Set<string>();
  private stopped = false;
  constructor(readonly storage: V2Storage, readonly database: DatabaseSync, readonly root: string, readonly executors = new ExecutionExecutors()) {}
  start() {
    this.stopped = false;
    this.recoverInterruptedWorkers();
    this.timer ??= setInterval(() => { void this.tick().catch(() => process.stderr.write('v2.execution.tick.failed\n')); }, 1000);
    this.timer.unref();
  }
  recoverInterruptedWorkers() {
    this.storage.withDatabase(database => transaction(database, () => {
      const attempts = database.prepare(`SELECT a.id,a.job_id,a.request_json,j.input_id FROM (SELECT id,job_id,status,model,thread_id,turn_id,request_json,result_json,reason,started_at AS created_at,finished_at FROM run_attempt WHERE channel='task') a JOIN (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) j ON j.id=a.job_id
        WHERE a.status='running' AND j.status='running' AND json_extract(a.request_json,'$.request.executorRef')=?`).all(localWriteRef);
      for (const attempt of attempts) {
        if (processMayBeAlive(JSON.parse(String(attempt.request_json)).workerPid)) continue;
        const reason = '原执行进程已退出，正在等待自动核对。';
        database.prepare("UPDATE run_attempt SET status='unknown',reason=? WHERE channel='task' AND  id=?").run(reason, attempt.id!);
        writeRows(database, database.prepare(`UPDATE run_job SET status='unknown',reason=?,revision=revision+1,lease_until=NULL WHERE id=? RETURNING *`), [reason, attempt.job_id!], jobChanged);
        event(database, String(attempt.input_id), 'recovery_interrupted', { jobId: attempt.job_id, attemptId: attempt.id, reason });
      }
    }));
  }
  stop() { this.stopped = true; if (this.timer) clearInterval(this.timer); this.timer = undefined; }
  tick() {
    if (this.stopped || this.active) return this.active ?? Promise.resolve();
    this.active = this.advance().finally(() => { this.active = undefined; }); return this.active;
  }
  private claim() {
    return this.storage.withDatabase(database => transaction(database, () => {
      database.prepare(`UPDATE run_attempt SET status='unknown',reason='运行中断，必须核对原轮次。' WHERE channel='task' AND  status='running' AND job_id IN (SELECT id FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE status='running' AND lease_until<?)`).run(Date.now());
      writeRows(database, database.prepare(`UPDATE run_job SET status='unknown',reason='原调用租约到期，等待核对原轮次。',revision=revision+1 WHERE status='running' AND lease_until<? RETURNING *`), [Date.now()], jobChanged);
      const jobs = database.prepare(`SELECT * FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE status='queued' ORDER BY created_at,id LIMIT 100`).all() as Job[];
      const job = jobs.find(job => {
        const dependencies = this.dependencies(database, job);
        if (dependencies.every(dependency => dependency.status === 'succeeded')) return true;
        const reason = '等待前置节点成功：' + dependencies.filter(dependency => dependency.status !== 'succeeded').map(dependency => dependency.key + '（' + dependency.status + '）').join('、');
        if (job.reason !== reason) database.prepare("UPDATE run_job SET reason=?,revision=revision+1 WHERE id=?").run(reason, job.id);
        return false;
      });
      if (!job) return;
      const attempt = randomUUID();
      writeRows(database, database.prepare(`UPDATE run_job SET status='running',revision=revision+1,lease_until=?,reason=NULL WHERE id=? AND status='queued' RETURNING *`), [Date.now() + LEASE_MS, job.id], jobChanged);
      const context = { request: JSON.parse(job.request_json), workerPid: process.pid, dependencies: this.dependencies(database, job),
        knownWorks: job.kind === 'assessment' ? database.prepare(`SELECT id,title,status FROM (SELECT id,input_id,title,criteria_json,status,revision,accepted_at,created_at FROM biz_work_item WHERE input_id IS NOT NULL) ORDER BY created_at DESC LIMIT 30`).all() : [],
        replies: database.prepare(`SELECT actor,content FROM (SELECT id,input_id,job_id,actor,answer AS content,created_at FROM run_conversation_turn WHERE channel='response') WHERE input_id=? ORDER BY created_at`).all(job.input_id) };
      database.prepare(`INSERT INTO run_attempt(channel,id,job_id,status,model,thread_id,turn_id,request_json,result_json,reason,started_at,finished_at) VALUES('task',?,?,'running',NULL,NULL,NULL,?,NULL,NULL,?,NULL)`).run(attempt, job.id, JSON.stringify(context), Date.now());
      event(database, job.input_id, 'attempt_started', { jobId: job.id, attemptId: attempt, kind: job.kind });
      this.refreshRun(database, job);
      return { job, attempt, context };
    }));
  }
  private dependencies(database: DatabaseSync, job: Job) {
    if (job.kind !== 'task') return [];
    const request = JSON.parse(job.request_json);
    return (request.dependsOn as string[]).map(key => {
      const row = database.prepare(`SELECT task_key,status,result_json FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE work_id=? AND kind='task' AND task_key=?`).get(job.work_id, key);
      if (!row) throw new SignalError(409, 'DEPENDENCY_MISSING', '计划依赖对应的任务运行不存在。');
      return { key, status: row.status, result: row.result_json ? JSON.parse(String(row.result_json)) : null };
    });
  }
  private async advance() {
    const claimed = this.claim(); if (!claimed) return;
    const { job, attempt, context } = claimed;
    try {
      const started = (receipt: { model: string; threadId: string; turnId: string }) => {
        if (!this.stopped) this.storage.withDatabase(database => database.prepare("UPDATE run_attempt SET model=?,thread_id=?,turn_id=? WHERE channel='task' AND  id=? AND status='running'")
          .run(receipt.model, receipt.threadId, receipt.turnId, attempt));
      };
      if (context.request.executorRef === localWriteRef && job.kind === 'task') {
        const output = await executeLocalWrite(this.database, this.root, attempt, context.request, started, {
          prepare: facts => this.storage.withDatabase(database => {
            database.prepare("UPDATE run_attempt SET request_json=? WHERE channel='task' AND  id=?").run(JSON.stringify({ ...context, localWrite: facts }), attempt);
          }),
          test: this.testLifecycle(attempt),
        });
        if (!this.stopped) this.finish(job, attempt, output);
        return;
      }
      const executor = job.kind === 'task' ? this.executors.resolve(context.request.executorRef ?? 'builtin:reasoning@1').execute : executeModel;
      const enriched = job.kind==='assessment' ? await prepareAssessment(this.database,job,attempt,context) : undefined;
      if (this.stopped) return;
      const result = await executor(this.database, this.root, job, enriched ?? context, started);
      if (!this.stopped) this.finish(job, attempt, result.output);
    } catch (error) {
      if (!this.stopped) this.fail(job, attempt, error);
    }
  }
  private finish(job: Job, attempt: string, output: unknown, recovery?: { mode: 'manual' | 'automatic'; exitCode: number }) {
    checkedJson(output);
    this.storage.withDatabase(database => transaction(database, () => {
      const current = database.prepare(`SELECT status FROM (SELECT id,job_id,status,model,thread_id,turn_id,request_json,result_json,reason,started_at AS created_at,finished_at FROM run_attempt WHERE channel='task') WHERE id=?`).get(attempt);
      if (!current || !['running','unknown'].includes(String(current.status))) return;
      if (job.kind === 'task') { const result = record(output); text(result.summary, '节点分析结果', 32000); }
      database.prepare("UPDATE run_job SET revision=revision+1,result_json=?,reason=NULL,lease_until=NULL WHERE id=?").run(JSON.stringify(output), job.id);
      if (job.kind === 'assessment') applyAssessment(database, job, output, this.database, attempt);
      if (job.kind === 'planning') adoptPlan(database, job, output);
      writeRows(database, database.prepare(`UPDATE run_job SET status='succeeded' WHERE id=? AND status IN ('running','unknown') RETURNING *`), [job.id], jobChanged);
      database.prepare("UPDATE run_attempt SET status='succeeded',result_json=?,finished_at=? WHERE channel='task' AND  id=?").run(JSON.stringify(output), Date.now(), attempt);
      event(database, job.input_id, 'attempt_succeeded', { jobId: job.id, attemptId: attempt });
      this.refreshRun(database, job);
      if (recovery) event(database, job.input_id, 'recovery_completed', { jobId: job.id, attemptId: attempt, ...recovery });
    }));
  }
  private refreshRun(database: DatabaseSync, job: Job) {
    if (!job.work_id) return;
    const tasks = database.prepare(`SELECT status FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE work_id=? AND kind='task'`).all(job.work_id);
    if (!tasks.length) return;
    const done = tasks.every(task => task.status === 'succeeded');
    const waiting = tasks.some(task => ['blocked','failed','unknown'].includes(String(task.status)));
    const state = done ? sealDelivery(database, job.work_id) : waiting ? 'waiting' : 'running';
    workItems(database).advance(job.work_id, state);
    writeRows(database, database.prepare(`UPDATE run_execution SET status=? WHERE work_id=? RETURNING *`), [state, job.work_id], checkChildren);
  }
  private fail(job: Job, attempt: string, error: unknown) {
    this.storage.withDatabase(database => transaction(database, () => {
      const row = database.prepare(`SELECT thread_id FROM (SELECT id,job_id,status,model,thread_id,turn_id,request_json,result_json,reason,started_at AS created_at,finished_at FROM run_attempt WHERE channel='task') WHERE id=?`).get(attempt);
      const status = row?.thread_id && !(error instanceof SignalError) ? 'unknown' : 'failed';
      const requiresGrant = error instanceof SignalError && error.code === 'WRITE_BASE_CHANGED' &&
        JSON.parse(job.request_json).executorRef === localWriteRef;
      const cause = error instanceof Error ? String(redact(error.message)).slice(0, 1000) : '未返回具体错误';
      const reason = JSON.parse(job.request_json).executorRef===evidenceExecutor.manifest.id
        ? '原始证据读取失败：'+cause : error instanceof SignalError ? error.message : `Codex调用未正常返回：${cause}。${status === 'unknown' ? '请先核对原轮次。' : '请检查默认模型及本机Codex连接后重试。'}`;
      database.prepare("UPDATE run_attempt SET status=?,reason=? WHERE channel='task' AND  id=?").run(status, reason, attempt);
      writeRows(database, database.prepare(`UPDATE run_job SET status=?,reason=?,revision=revision+1,lease_until=NULL WHERE id=? RETURNING *`), [requiresGrant ? 'blocked' : status, reason, job.id], jobChanged);
      event(database, job.input_id, 'attempt_' + status, { jobId: job.id, attemptId: attempt, reason }); this.refreshRun(database, job);
    }));
  }
  private testLifecycle(attemptId: string, onVerify?: () => void) {
    const setProcess = (pid: number) => this.storage.withDatabase(database => {
      database.prepare("UPDATE run_attempt SET request_json=json_set(request_json,'$.testProcess',?) WHERE channel='task' AND  id=?").run(pid, attemptId);
    });
    return { beforeStart: () => { onVerify?.(); setProcess(0); }, started: setProcess };
  }
  async inspect(jobId: string, mode: 'manual' | 'automatic' = 'manual') {
    const attempt = this.storage.withDatabase(database => database.prepare(`SELECT * FROM (SELECT id,job_id,status,model,thread_id,turn_id,request_json,result_json,reason,started_at AS created_at,finished_at FROM run_attempt WHERE channel='task') WHERE job_id=? AND status='unknown' ORDER BY created_at DESC LIMIT 1`).get(jobId));
    if (!attempt) throw new SignalError(409, 'TURN_UNKNOWN', '没有待核对的实际尝试，请刷新节点状态。');
    const context = JSON.parse(String(attempt.request_json));
    if (context.request.executorRef === localWriteRef) {
      if (this.inspections.has(jobId)) throw new SignalError(409, 'INSPECTION_RUNNING', '原工作树正在核对。');
      this.inspections.add(jobId);
      const job = this.storage.withDatabase(database => database.prepare(`SELECT * FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE id=?`).get(jobId)) as Job;
      const attemptId = String(attempt.id);
      const recoveryEvent = (kind: string, detail: object = {}) => this.storage.withDatabase(database =>
        event(database, job.input_id, `recovery_${kind}`, { jobId, attemptId, mode, ...detail }));
      try {
        recoveryEvent('checking', { threadId: attempt.thread_id, turnId: attempt.turn_id, workspace: context.localWrite?.workspace });
        if (!context.localWrite) throw new SignalError(409, 'WORKTREE_RECEIPT_MISSING', '没有原工作树回执。请检查原执行记录，确认未写入后再安排修复。');
        if (!attempt.thread_id || !attempt.turn_id) throw new SignalError(409, 'TURN_UNKNOWN', '缺少原轮次回执。请核对原执行记录及工作树，再重新核对。');
        const client = new CodexClient(() => {}, () => {});
        let output: unknown;
        try {
          await client.initialize();
          const { thread } = await client.request('thread/read', { threadId: attempt.thread_id, includeTurns: true });
          const turn = thread.turns?.find((item: { id: string }) => item.id === attempt.turn_id);
          if (thread.id !== attempt.thread_id || turn?.status !== 'completed') {
            throw new SignalError(409, 'TURN_UNKNOWN', '原 Codex 轮次尚未确认成功结束。请核对原轮次状态后重试核对。');
          }
          const message = turn.items?.filter((item: { type: string }) => item.type === 'agentMessage').at(-1);
          output = JSON.parse(message?.text ?? 'null');
        } finally { client.close(); }
        recoveryEvent('turn_confirmed', { turnId: attempt.turn_id });
        if (context.localWrite.expectedHash) {
          const replacement = record(output).replacement;
          if (typeof replacement !== 'string' || createHash('sha256').update(replacement).digest('hex') !== context.localWrite.expectedHash) {
            throw new SignalError(409, 'WRITE_RECEIPT_MISMATCH', '原轮次输出和已登记的文件摘要不一致。');
          }
        }
        if (context.testProcess !== undefined && processMayBeAlive(context.testProcess)) {
          throw new SignalError(409, 'TEST_PROCESS_UNCERTAIN', '无法确认原测试进程已退出。请确认该进程已结束，再点「核对原轮次」。');
        }
        const lifecycle = this.testLifecycle(attemptId, () => recoveryEvent('test_resumed', { workspace: context.localWrite.workspace, test: context.localWrite.test }));
        const result = context.localWrite.expectedHash
          ? await testLocalWrite(context.localWrite, lifecycle)
          : await applyLocalWrite(context.localWrite, attemptId, output, facts => {
            this.storage.withDatabase(database => database.prepare(`UPDATE run_attempt SET request_json=json_set(request_json,'$.localWrite',json(?)) WHERE channel='task' AND  id=?`)
              .run(JSON.stringify(facts), attemptId));
          }, lifecycle);
        if (this.stopped) return { state: 'unknown' };
        this.finish(job, attemptId, result, { mode, exitCode: result.receipt.exitCode });
        return { state: 'reconciled' };
      } catch (error) {
        const cause = String(redact(error instanceof Error ? error.message : '无法核对原工作树。')).slice(0, 2200);
        const reason = `${cause} 原工作树：${context.localWrite?.workspace ?? '未取得'}。请核对原文件与授权，处理后在「此刻」重新核对。`;
        if (this.stopped) return { state: 'unknown', reason };
        if (error instanceof SignalError && error.code === 'LOCAL_TEST_FAILED') this.fail(job, attemptId, error);
        else this.storage.withDatabase(database => transaction(database, () => {
          database.prepare("UPDATE run_job SET reason=?,revision=revision+1 WHERE id=? AND status='unknown'").run(reason, jobId);
          database.prepare("UPDATE run_attempt SET reason=? WHERE channel='task' AND  id=? AND status='unknown'").run(reason, attemptId);
        }));
        recoveryEvent('blocked', { reason });
        if (mode === 'manual') throw new SignalError(409, 'WRITE_INSPECTION_REQUIRED', reason);
        return { state: 'unknown', reason };
      } finally { this.inspections.delete(jobId); }
    }
    if (!attempt.thread_id || !attempt.turn_id) {
      const outstanding = this.database.prepare(`SELECT 1 FROM (SELECT scope,week_start,thread_id,cwd,model,sandbox,state,resume_failure_count,isolated_storage FROM run_runtime_binding WHERE binding_kind='weekly') WHERE scope='system' AND state<>'idle'`).get();
      if (outstanding) return { state: 'unknown', reason: '统一调度仍有未收束轮次，继续保留未知。' };
      const job = this.storage.withDatabase(database => database.prepare(`SELECT * FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE id=?`).get(jobId)) as Job;
      const reference = JSON.parse(job.request_json).executorRef;
      if (job.kind === 'task' && reference && reference !== 'builtin:reasoning@1') throw new SignalError(409, 'PROVIDER_INSPECTION_REQUIRED', '该执行插件需要自己的受理查询，不能自动重派。');
      this.fail(job, String(attempt.id), new SignalError(409, 'RECEIPT_MISSING', '轮次回执未保存；已核对统一调度没有未收束调用，此节点仅产生分析结果，可重试。'));
      return { state: 'reconciled' };
    }
    const client = new CodexClient(() => {}, () => {});
    try {
      await client.initialize();
      const { thread } = await client.request('thread/read', { threadId: attempt.thread_id, includeTurns: true });
      const turn = thread.turns?.find((turn: { id: string }) => turn.id === attempt.turn_id);
      if (!turn || !['completed','failed','interrupted'].includes(turn.status)) return { state: 'unknown', reason: '原轮次尚未确认结束。' };
      const job = this.storage.withDatabase(database => database.prepare(`SELECT * FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE id=?`).get(jobId)) as Job;
      if (turn.status === 'completed') {
        const message = turn.items?.filter((item: { type: string }) => item.type === 'agentMessage').at(-1);
        try { this.finish(job, String(attempt.id), JSON.parse(message?.text ?? 'null')); }
        catch (error) { this.fail(job, String(attempt.id), error instanceof SignalError ? error : new SignalError(422, 'INVALID_MODEL_RESULT', '原轮次已结束，但结构化输出不合法，可以重试。')); }
      } else this.fail(job, String(attempt.id), new SignalError(409, 'TURN_FAILED', '原轮次已结束但未成功，可以重试。'));
      return { state: 'reconciled' };
    } finally { client.close(); }
  }
}
