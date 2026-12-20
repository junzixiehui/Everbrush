import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {deliveryChanged} from '../../../brush-infrastructure/events/record.js';
import {jobChanged} from '../../../brush-infrastructure/events/record.js';
import type { DatabaseSync } from 'node:sqlite';
import { assertSignal } from '../../signal/ingress/validation';
import { event } from '../../../brush-infrastructure/outadaptor/repository/execution';
import { localWriteRef } from './local-write';

import { workItems } from '../../../brush-infrastructure/outadaptor/repository/workitem';
import { evaluateDelivery } from '../../evaluation/delivery';
type EvidenceTask = { id: string; title: string; effect: string; attemptId: string | null; result: { receipt?: {
  workspace: string; base: string; file: string; test: string; exitCode: number; expectedHash?: string;
}; evidence?: string[] } | null; verified: boolean; auto: boolean };

export function currentDelivery(database: DatabaseSync, workId: string) {
  return database.prepare(`SELECT * FROM (SELECT work_item_id AS work_id,subject_version AS version,manifest_json AS evidence_json,status,actor,reason,decided_at,created_at FROM biz_submission WHERE channel='plan') WHERE work_id=? ORDER BY version DESC LIMIT 1`).get(workId);
}

export function sealDelivery(database: DatabaseSync, workId: string): 'completed' | 'awaiting_acceptance' {
  const work = database.prepare(`SELECT input_id,criteria_json FROM (SELECT id,input_id,title,criteria_json,status,revision,accepted_at,created_at FROM biz_work_item WHERE input_id IS NOT NULL) WHERE id=?`).get(workId)!;
  const tasks: EvidenceTask[] = database.prepare(`SELECT id,request_json,result_json FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE work_id=? AND kind='task' ORDER BY created_at,id`).all(workId).map(job => {
    const request = JSON.parse(String(job.request_json)), result = JSON.parse(String(job.result_json ?? 'null'));
    const attempt = database.prepare(`SELECT id,result_json FROM (SELECT id,job_id,status,model,thread_id,turn_id,request_json,result_json,reason,started_at AS created_at,finished_at FROM run_attempt WHERE channel='task') WHERE job_id=? AND status='succeeded' ORDER BY finished_at DESC,id DESC LIMIT 1`).get(job.id!);
    const receipt = result?.receipt;
    return { id: String(job.id), title: request.title, effect: request.effect, attemptId: attempt ? String(attempt.id) : null, result,
      verified: request.executorRef === localWriteRef && !!attempt && attempt.result_json === job.result_json &&
        receipt?.exitCode === 0 && !!receipt.expectedHash && receipt.base === request.grant.base &&
        receipt.file === request.grant.file && receipt.test === request.grant.test,
      auto: request.grant?.autoAccept === true };
  });
  const criteria: string[] = JSON.parse(String(work.criteria_json));
  const { checks, auto } = evaluateDelivery(criteria, tasks);
  const evidence = JSON.stringify({ tasks, checks });
  const previous = currentDelivery(database, workId);
  if (previous && previous.status !== 'returned') {
    const prior = JSON.parse(String(previous.evidence_json)) as { tasks: EvidenceTask[] };
    const sameAttempts = prior.tasks.length === tasks.length && prior.tasks.every((task, index) =>
      task.id === tasks[index].id && task.attemptId === tasks[index].attemptId &&
      task.result?.receipt?.expectedHash === tasks[index].result?.receipt?.expectedHash);
    if (sameAttempts) return previous.status === 'accepted' ? 'completed' : 'awaiting_acceptance';
  }
  const version = Number(previous?.version ?? 0) + 1, now = Date.now();
  writeRows(database, database.prepare(`INSERT INTO biz_submission(channel,work_item_id,subject_version,manifest_json,status,actor,reason,decided_at,created_at) VALUES('plan',?,?,?,?,?,?,?,?) RETURNING *`), [workId, version, evidence, auto ? 'accepted' : 'pending', auto ? 'system' : null, auto ? '授权文件及指定测试均通过核验。' : null, auto ? now : null, now], deliveryChanged);
  if (auto) workItems(database).recordAcceptance(workId, now);
  event(database, String(work.input_id), auto ? 'delivery_auto_accepted' : 'delivery_ready', { workId, version });
  return auto ? 'completed' : 'awaiting_acceptance';
}

export function returnDelivery(database: DatabaseSync, workId: string, jobId: string, reason: string) {
  const delivery = currentDelivery(database, workId);
  assertSignal(delivery?.status === 'pending', 'DELIVERY_NOT_PENDING', '当前交付版本不能退回。');
  const evidence = JSON.parse(String(delivery.evidence_json)) as { tasks: EvidenceTask[] };
  const task = evidence.tasks.find(item => item.id === jobId);
  const jobs = database.prepare(`SELECT id,task_key,request_json FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE work_id=? AND kind='task'`).all(workId);
  const root = jobs.find(job => job.id === jobId);
  const isAnalysis = root && JSON.parse(String(root.request_json)).effect === 'analysis';
  assertSignal(root && task?.attemptId && (isAnalysis || (task.verified && task.result?.receipt)), 'REPAIR_NOT_AVAILABLE', '请选择已交付的分析节点或有可核对本地改动的执行节点。');
  const affected = new Set([root.task_key]);
  for (let pass = 0; pass < jobs.length; pass++) {
    for (const job of jobs) if (JSON.parse(String(job.request_json)).dependsOn.some((key: string) => affected.has(key))) affected.add(job.task_key);
  }
  for (const job of jobs.filter(job => affected.has(job.task_key))) {
    const request = JSON.parse(String(job.request_json));
    if (job.id === jobId) {
      if (isAnalysis) {
        request.reviewFeedback = { reason, deliveryVersion: delivery.version };
      } else {
        request.repair = { reason, prior: task.result?.receipt, deliveryVersion: delivery.version };
        request.grant.autoAccept = false;
      }
    }
    const status = job.id === jobId || request.effect === 'analysis' ? 'queued' : 'blocked';
    writeRows(database, database.prepare(`UPDATE run_job SET status=?,revision=revision+1,request_json=?,result_json=NULL,reason=?,lease_until=NULL WHERE id=? RETURNING *`), [status, JSON.stringify(request), status === 'blocked' ? '前置结果已退回，请重新确认此节点授权。' : '根据退回意见重新执行。', job.id!], jobChanged);
  }
}
