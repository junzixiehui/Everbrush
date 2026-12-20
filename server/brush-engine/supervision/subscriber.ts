import type { EventSubscriber } from '../../brush-infrastructure/events/subscriber';
import { localWriteRef } from '../execution/runtime/local-write';

const attentionStatuses = new Set(['waiting', 'blocked', 'failed', 'unknown']);
const jobTypes = ['assessment', 'planning', 'task'];
const observedStatuses = ['waiting', 'blocked', 'failed', 'unknown', 'queued', 'running', 'succeeded'];

export const supervisionSubscriber: EventSubscriber = {
  id: 'supervision@1',
  types: jobTypes.flatMap(kind => observedStatuses.map(status => `${kind}.${status}`)),
  consume(database, event) {
    const job = database.prepare('SELECT status,request_json,revision FROM run_job WHERE id=? AND input_id IS NOT NULL').get(event.subject_id);
    if (!job) return;
    if (event.type === 'task.unknown' && job?.status === 'unknown' &&
      job.revision === JSON.parse(event.payload_json).revision &&
      JSON.parse(String(job.request_json)).executorRef === localWriteRef) {
      database.prepare(`UPDATE run_attempt SET recovery_status='pending',recovery_event_sequence=?
        WHERE channel='task' AND recovery_event_sequence IS NULL AND id=(
          SELECT id FROM run_attempt WHERE job_id=? AND channel='task' AND status='unknown'
          ORDER BY started_at DESC,id DESC LIMIT 1)`).run(event.sequence,event.subject_id);
    }
    const observed = attentionStatuses.has(String(job.status));
    database.prepare('UPDATE run_job SET observed_event=?,observed_status=? WHERE id=?')
      .run(observed ? event.sequence : null,observed ? job.status! : null,event.subject_id);
  },
};
