import {resumeAuthorizedReads} from '../execution/runtime/evidence';
import type { V2Storage } from '../../brush-infrastructure/persistence/sqlite/storage';
import type { ExecutionEngine } from '../execution/runtime/engine';
import { transaction } from '../signal/ingress/validation';

export async function advanceRecovery(storage: V2Storage, engine: ExecutionEngine) {
  const request = storage.withDatabase(database => transaction(database, () => {
    const next = database.prepare(`SELECT a.recovery_event_sequence AS event_sequence,a.job_id,
      j.status AS job_status,a.status AS attempt_status FROM run_attempt a
      JOIN run_job j ON j.id=a.job_id AND j.input_id IS NOT NULL
      WHERE a.channel='task' AND a.recovery_status='pending' AND a.recovery_event_sequence IS NOT NULL
      ORDER BY a.recovery_event_sequence LIMIT 1`).get();
    if (!next) return;
    if (next.job_status !== 'unknown' || next.attempt_status !== 'unknown') {
      database.prepare("UPDATE run_attempt SET recovery_status='done' WHERE recovery_event_sequence=?").run(next.event_sequence!);
      return;
    }
    database.prepare("UPDATE run_attempt SET recovery_status='running' WHERE recovery_event_sequence=?").run(next.event_sequence!);
    return next;
  }));
  if (!request) return;
  try {
    await engine.inspect(String(request.job_id), 'automatic');
  } finally {
    storage.withDatabase(database => transaction(database, () => {
      const job = database.prepare('SELECT status FROM run_job WHERE id=? AND input_id IS NOT NULL').get(request.job_id!);
      database.prepare('UPDATE run_attempt SET recovery_status=? WHERE recovery_event_sequence=?')
        .run(job?.status === 'unknown' ? 'blocked' : 'done', request.event_sequence!);
    }));
  }
}

export function startRecovery(storage: V2Storage, engine: ExecutionEngine) {
  storage.withDatabase(database => transaction(database, () => {
    database.prepare("UPDATE run_attempt SET recovery_status='pending' WHERE channel='task' AND recovery_status='running' AND recovery_event_sequence IS NOT NULL").run();
  }));
  const accessInterval=60_000;
  let lastCheck=0,checking=false;
  let active = false;
  const timer = setInterval(() => {
    if (!checking && Date.now()-lastCheck>=accessInterval) {
      lastCheck=Date.now();
      checking=true;
      void resumeAuthorizedReads(storage).catch(()=>{
        process.stderr.write(JSON.stringify({event:'v2.reference.access_check_failed'})+'\n');
      }).finally(()=>{checking=false;});
    }
    if (active) return;
    active = true;
    void advanceRecovery(storage, engine).catch(() => {
      process.stderr.write(JSON.stringify({ event: 'v2.recovery.worker.failed' }) + '\n');
    }).finally(() => { active = false; });
  }, 500);
  timer.unref();
  return () => clearInterval(timer);
}
