import {writeRows} from './changes.js';
import {jobChanged} from '../../events/record.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { digest } from '../../../brush-engine/signal/ingress/validation';

export type Job = Record<string, SQLOutputValue> & { id: string; input_id: string; work_id: string | null; kind: string; task_key: string | null; status: string; revision: number; request_json: string };
export function event(database: DatabaseSync, inputId: string, kind: string, detail: unknown) {
  database.prepare(`INSERT INTO log_timeline(stream,legacy_sequence,input_id,type,payload_json,occurred_at) VALUES('execution',NULL,?,?,?,?)`).run(inputId, kind, JSON.stringify(detail), Date.now());
}

export function activeAssessment(db:DatabaseSync,job:Job,attempt:string) {
  return db.prepare(`SELECT i.signal_id FROM run_execution_input i JOIN run_job j ON j.input_id=i.id
    JOIN run_attempt a ON a.job_id=j.id WHERE j.id=? AND i.id=? AND i.origin='module'
    AND j.kind='assessment' AND j.status='running' AND j.revision=? AND j.lease_until>?
    AND j.request_json=? AND a.id=? AND a.status='running' AND a.channel='task'`)
    .get(job.id,job.input_id,Number(job.revision)+1,Date.now(),job.request_json,attempt);
}

export function saveAssessmentMaterial(db:DatabaseSync,attempt:string,material:unknown) {
  const result=db.prepare(`UPDATE run_attempt SET request_json=json_set(request_json,'$.material',json(?))
    WHERE channel='task' AND id=? AND status='running'`).run(JSON.stringify(material),attempt);
  if (!result.changes) throw Error('研判轮次已失效。');
}

export function assessmentMaterial(db:DatabaseSync,attempt:string,jobId:string) {
  const value=db.prepare(`SELECT json_extract(request_json,'$.material') AS data,json_extract(request_json,'$.knownWorks') AS known FROM run_attempt
    WHERE channel='task' AND id=? AND job_id=?`).get(attempt,jobId);
  return value?.data ? {...JSON.parse(String(value.data)),known:JSON.parse(String(value.known))} : null;
}

export function signalForInput(db:DatabaseSync,inputId:string) {
  return db.prepare('SELECT signal_id FROM run_execution_input WHERE id=?').get(inputId)?.signal_id;
}

export function routeChild(db:DatabaseSync,parent:Job,snapshot:object,decision:object,key:string) {
  const branch='matter:'+digest({input:parent.input_id,key});
  const id=receiveInput(db,'module',branch,snapshot);
  const status='outcome' in decision && decision.outcome==='clarify'?'waiting':'succeeded';
  const rows=db.prepare(`UPDATE run_job SET status=?,revision=revision+1,result_json=?
    WHERE input_id=? AND kind='assessment' AND status='queued' RETURNING *`).all(status,JSON.stringify(decision),id);
  if (rows.length!==1) throw Error('事项已经受理。');
  if (status==='succeeded') jobChanged(db,rows[0]);
  return rows[0] as Job;
}

export function saveRoutes(db:DatabaseSync,job:Job,result:object) {
  db.prepare("UPDATE run_job SET result_json=? WHERE id=? AND kind='assessment'").run(JSON.stringify(result),job.id);
}

export function reopenAssessment(db:DatabaseSync,job:Job,request:object) {
  return writeRows(db,db.prepare(`UPDATE run_job SET status='queued',revision=revision+1,request_json=?,
    result_json=NULL,reason=NULL WHERE id=? AND revision=? AND status='waiting' AND kind='assessment'
    AND NOT EXISTS(SELECT 1 FROM biz_work_item WHERE input_id=run_job.input_id) RETURNING *`),
    [JSON.stringify(request),job.id,job.revision],jobChanged).changes===1;
}

export function interruptedReads(db:DatabaseSync,executor:string,since:number) {
  return db.prepare(`SELECT j.id,j.revision,j.input_id,j.reason,i.snapshot_json FROM run_job j
    JOIN run_execution_input i ON i.id=j.input_id JOIN biz_work_item w ON w.id=j.work_id AND w.input_id=i.id
    WHERE j.kind='task' AND j.status='failed' AND w.status='waiting' AND i.origin='module'
      AND i.created_at>=? AND json_extract(j.request_json,'$.executorRef')=?
      AND NOT EXISTS (SELECT 1 FROM log_timeline e WHERE e.stream='execution' AND e.input_id=j.input_id
        AND e.type='reference_access_restored' AND json_extract(e.payload_json,'$.jobId')=j.id)
    ORDER BY i.created_at DESC`).all(since,executor);
}

export function failedRead(db:DatabaseSync,id:string,revision:number,executor:string) {
  return db.prepare(`SELECT j.input_id,i.snapshot_json,
    (SELECT e.payload_json FROM log_timeline e
       WHERE e.stream='domain' AND e.correlation_id=j.input_id AND e.type='skill.failed'
       ORDER BY e.sequence DESC LIMIT 1) AS failureReceipt,
    (SELECT count(*) FROM run_attempt a WHERE a.channel='task' AND a.job_id=j.id) AS attempts,
    (SELECT json_extract(e.payload_json,'$.skill.id') FROM log_timeline e
       WHERE e.stream='domain' AND e.correlation_id=j.input_id AND e.type='skill.failed'
       ORDER BY e.sequence DESC LIMIT 1) AS priorSkill
    FROM run_job j JOIN run_execution_input i ON i.id=j.input_id
    JOIN biz_work_item w ON w.id=j.work_id AND w.input_id=i.id
    WHERE j.id=? AND j.revision=? AND j.status='failed' AND j.kind='task' AND i.origin='module'
    AND w.status='waiting' AND json_extract(j.request_json,'$.executorRef')=?`).get(id,revision,executor);
}

export function retryRead(db:DatabaseSync,id:string,revision:number) {
  return writeRows(db,db.prepare(`UPDATE run_job SET status='queued',revision=revision+1,reason=NULL
    WHERE id=? AND revision=? AND status='failed' RETURNING *`),[id,revision],jobChanged).changes===1;
}

export function currentReference(db:DatabaseSync,job:Job) {
  const row=db.prepare(`SELECT i.snapshot_json FROM run_job j JOIN run_execution_input i ON i.id=j.input_id
    JOIN biz_work_item w ON w.id=j.work_id AND w.input_id=i.id
    WHERE j.id=? AND j.input_id=? AND j.status='running' AND j.revision=? AND j.lease_until>?
      AND i.origin='module' AND w.status='running'`).get(job.id,job.input_id,Number(job.revision)+1,Date.now());
  if (!row) throw Error('取证任务已失效，停止读取或回写。');
  return JSON.parse(String(row.snapshot_json));
}

export function waitForAssessment(db:DatabaseSync,job:Job,reason:string,selection?:object) {
  writeRows(db,db.prepare(`UPDATE run_job SET status='waiting',reason=?,result_json=coalesce(?,result_json)
    WHERE id=? RETURNING *`),[reason,selection?JSON.stringify(selection):null,job.id],jobChanged);
}

export function isExecutionWork(db:DatabaseSync,id:string) {
  return !!db.prepare('SELECT 1 FROM biz_work_item WHERE id=? AND input_id IS NOT NULL').get(id);
}
export function enqueue(database: DatabaseSync, inputId: string, kind: string, request: unknown, workId: string | null = null, taskKey: string | null = null, blocked = false) {
  const id = digest({ inputId, kind, workId, taskKey });
  writeRows(database, database.prepare(`INSERT OR IGNORE INTO run_job(id,input_id,work_id,kind,task_key,status,request_json,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?) RETURNING *`), [id, inputId, workId, kind, taskKey, blocked ? 'blocked' : 'queued', JSON.stringify(request), blocked ? '此步骤涉及业务写入，需要接入具备明确授权的执行能力。' : null, Date.now()], jobChanged);
  return id;
}
export function receiveInput(database: DatabaseSync, origin: 'module' | 'connected', signalId: string, snapshot: unknown) {
  const previous = database.prepare("SELECT id FROM run_execution_input WHERE origin=? AND signal_id=?").get(origin, signalId);
  if (previous) return previous.id as string;
  const id = randomUUID();
  database.prepare("INSERT INTO run_execution_input(id,origin,signal_id,snapshot_json,created_at) VALUES (?,?,?,?,?)").run(id, origin, signalId, JSON.stringify(snapshot), Date.now());
  enqueue(database, id, 'assessment', snapshot);
  event(database, id, 'input_received', { origin, signalId });
  return id;
}
