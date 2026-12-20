import {assertSignal} from '../../signal/ingress/validation';
import {EvidenceRequest} from '../../../brush-domain/execution/valueobject/EvidenceRequest';
import {evidenceExecutor} from '../runtime/evidence';
import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {checkChildren} from '../workflow/freeze.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { validatePlan } from '../runtime/contracts';
import { workItems } from '../../../brush-infrastructure/outadaptor/repository/workitem';
import { enqueue, event, type Job } from '../../../brush-infrastructure/outadaptor/repository/execution';
import { localWriteRef } from '../runtime/local-write';

export function adoptPlan(database: DatabaseSync, job: Job, value: unknown) {
  const work=JSON.parse(job.request_json);
  const request=EvidenceRequest.from(work.input?.data);
  const proposal=validatePlan(value);
  if (work.sourceHash) assertSignal(proposal.tasks.every(task=>task.effect==='analysis'),
    'ANALYSIS_ONLY','本次研判只允许只读分析。');
  const plan=request ? {...proposal,tasks:request.addStep(proposal.tasks)} : proposal;
  const id=randomUUID();
  database.prepare("INSERT INTO run_plan VALUES (?,?,1,?,?)").run(id, job.work_id, JSON.stringify(plan), Date.now());
  database.prepare("INSERT INTO run_execution(id,work_id,plan_id,status,created_at) VALUES (?,?,?,'running',?)").run(randomUUID(), job.work_id, id, Date.now());
  for (const task of plan.tasks) {
    const executorRef = request && task.key==='source_evidence' ? evidenceExecutor.manifest.id : task.effect === 'analysis' ? 'builtin:reasoning@1'
      : task.effect === 'write' && work.target?.repository ? localWriteRef : null;
    const taskId = enqueue(database, job.input_id, 'task', { ...task, executorRef, work, planId: id },
      job.work_id, task.key, task.effect !== 'analysis');
    if (executorRef === localWriteRef) {
      database.prepare("UPDATE run_job SET reason=? WHERE id=?").run('请在「此刻」授权修改文件与测试文件。', taskId);
    }
  }
  if (plan.tasks.some(task => task.effect !== 'analysis')) {
    workItems(database).advance(job.work_id!, 'waiting');
    writeRows(database, database.prepare(`UPDATE run_execution SET status='waiting' WHERE plan_id=? RETURNING *`), [id], checkChildren);
  } else workItems(database).advance(job.work_id!, 'running');
  event(database, job.input_id, 'plan_adopted', { planId: id, version: 1, tasks: plan.tasks });
}
