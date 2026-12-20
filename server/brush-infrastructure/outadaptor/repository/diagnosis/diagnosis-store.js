import {writeRows} from '../changes.js';
import {freezeWorkflow} from '../../../../brush-engine/execution/workflow/freeze.js';
import { randomUUID } from 'node:crypto';
import { hashText } from '../../../observability/events.js';

export function createCase(database, signalId, evidence, buildId) {
  const prior = database.prepare("SELECT * FROM run_diagnosis WHERE signal_id=?").get(signalId);
  if (prior) return prior;
  const binding = database.prepare(`SELECT b.* FROM (SELECT sequence AS rowid,id,routed_source AS source_id,external_event_id,content_hash,payload_ref,received_at,status FROM run_signal WHERE external_event_id IS NOT NULL) s JOIN (SELECT o.id AS source_id,json_extract(j.value,'$.project_id') AS project_id,json_extract(j.value,'$.credential_hash') AS credential_hash,json_extract(j.value,'$.mode') AS mode FROM cfg_signal_source o,json_each(o.bindings_json) j WHERE 1) b ON b.source_id=s.source_id WHERE s.id=?`).get(signalId);
  if (!binding) return null;
  if (!binding.project_id || (binding.mode !== 'historical_replay' && !buildId)) throw new Error('Project diagnosis source is not registered');
  const available = database.prepare(`SELECT 1 FROM cfg_digital_employee e JOIN (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) f ON f.employee_id=e.id
    JOIN (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) p ON p.employee_id=e.id AND p.project_id=?
    WHERE e.id='followup' AND e.enabled=1 AND f.workflow_version_id='diagnosis-v1'
      AND (SELECT count(*) FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') WHERE id IN ('controller-v1','coordinator-v1','specialist-v1'))=3`).get(binding.project_id);
  if (!available) {
    database.prepare("UPDATE run_signal SET status='needs_input' WHERE id=?").run(signalId);
    return null;
  }
  const workTitle = '单测失败诊断 · ' + (buildId ?? '历史回放');
  const scope = buildId ? '只读诊断已完成的 CI 构建' : '历史证据只读诊断';
  const id = randomUUID(), workId = randomUUID(), runId = randomUUID(), assignmentId = randomUUID(), contextId = randomUUID();
  database.exec('BEGIN IMMEDIATE');
  try {
    database.prepare("INSERT INTO biz_work_item(id,project_id,title,purpose,scope,owner,status,created_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(workId, binding.project_id, workTitle, '形成有证据的诊断供验收', scope, 'local-user', 'pending', Date.now());
    database.prepare("INSERT INTO biz_assignment (id,work_item_id,employee_id,assigned_at) VALUES (?,?,?,?)").run(assignmentId, workId, 'followup', Date.now());
    const manifest = JSON.stringify(evidence);
    database.prepare("INSERT INTO run_context_snapshot VALUES (?,?,?,?,?,?,?)").run(contextId, workId, id, 1, manifest, hashText(manifest), Date.now());
    writeRows(database, database.prepare(`INSERT INTO run_execution(id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,status,created_at) VALUES (?,?,?,?,?,?,?) RETURNING *`), [runId, workId, 'diagnosis-v1', contextId, assignmentId, 'queued', Date.now()], freezeWorkflow);
    for (const role of ['controller', 'coordinator', 'specialist']) database.prepare(`INSERT INTO run_workflow_step(id,run_id,step_key,agent_version_id,status,executor_kind) VALUES (?,?,?,?,?,'agent')`)
      .run(`${id}:${role}`, runId, role, `${role}-v1`, 'pending');
    database.prepare(`WITH input_row(signal_id,work_item_id,reason,linked_by) AS (VALUES (?,?,?,?))
UPDATE biz_work_item SET signal_links_json=json_insert(signal_links_json,'$[#]',json_object('signal_id',(SELECT signal_id FROM input_row),'reason',(SELECT reason FROM input_row),'linked_by',(SELECT linked_by FROM input_row))) WHERE id=(SELECT work_item_id FROM input_row) AND NOT EXISTS(SELECT 1 FROM (SELECT json_extract(j.value,'$.signal_id') AS signal_id,o.id AS work_item_id,json_extract(j.value,'$.reason') AS reason,json_extract(j.value,'$.linked_by') AS linked_by FROM biz_work_item o,json_each(o.signal_links_json) j WHERE 1) WHERE signal_id IS (SELECT signal_id FROM input_row) AND work_item_id IS (SELECT work_item_id FROM input_row))`).run(signalId, workId, scope + '，等待总控核对', 'application');
    database.prepare(`INSERT INTO run_diagnosis (id,signal_id,work_item_id,run_id,evidence_json,status,result_json,error,created_at,finished_at) VALUES (?,?,?,?,?,?,NULL,NULL,?,NULL)`)
      .run(id, signalId, workId, runId, manifest, 'queued', Date.now());
    database.prepare("UPDATE run_signal SET status=? WHERE id=?").run('linked', signalId);
    database.prepare("INSERT INTO biz_criterion VALUES (?,NULL,?,?,?,?,?,?)")
      .run(`${id}:criterion`, workId, 'diagnostic-evidence', 1,
        evidence.some(item => item.id === 'coverage-gate') ? '诊断引用构建、提交和覆盖率门禁结果' : '诊断引用真实版本、失败日志与源码，并区分历史复现和本次分析',
        '核对引用和范围后人工验收', 1);
    database.exec('COMMIT');
  } catch (error) { database.exec('ROLLBACK'); throw error; }
  return database.prepare("SELECT * FROM run_diagnosis WHERE id=?").get(id);
}

export function prepareInvocation(database, diagnosis, role, connectionId, prompt, stepKey = role) {
  const id = randomUUID(), sessionId = randomUUID(), contextId = randomUUID();
  database.exec('BEGIN IMMEDIATE');
  try {
    database.prepare("INSERT INTO run_context_snapshot VALUES (?,?,?,?,?,?,?)")
      .run(contextId, diagnosis.work_item_id, id, 1, JSON.stringify({ prompt }), hashText(prompt), Date.now());
    const step = database.prepare("SELECT id,agent_version_id FROM run_workflow_step WHERE run_id=? AND step_key=?").get(diagnosis.run_id, stepKey);
    const stepId = step.id;
    database.prepare(`INSERT INTO run_session(channel,id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at) VALUES('agent',?,?,?,?,?,?,NULL,NULL,?)`)
      .run(sessionId, step.agent_version_id, role, stepId, diagnosis.work_item_id, stepId, Date.now());
    database.prepare("INSERT INTO run_agent_invocation VALUES (?,?,?,?,NULL,?,?,?,NULL)")
      .run(id, sessionId, contextId, connectionId, 'prepared', '{"mode":"provided-evidence-only","externalActions":false}', Date.now());
    const attempt = database.prepare(`SELECT coalesce(max(attempt_no),0)+1 AS next FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') WHERE step_id=?`).get(stepId).next;
    database.prepare(`INSERT INTO run_attempt(channel,id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at) VALUES('step',?,?,?,?,NULL,'agent',NULL,NULL,NULL)`)
      .run(randomUUID(), stepId, attempt, id);
    database.prepare(`INSERT INTO run_job(id,invocation_id,status,available_at,lease_owner,lease_until,fencing_token) VALUES (?,?,?,?,?,?,1)`).run(randomUUID(), id, 'leased', Date.now(), String(process.pid), Date.now() + 360000);
    database.prepare("UPDATE run_workflow_step SET status=? WHERE id=?").run('running', stepId);
    database.exec('COMMIT');
  } catch (error) { database.exec('ROLLBACK'); throw error; }
  return { id, sessionId };
}

export function finishInvocation(database, id, result) {
  database.exec('BEGIN IMMEDIATE');
  try {
    database.prepare("UPDATE run_agent_invocation SET status=?,finished_at=? WHERE id=?").run('completed', Date.now(), id);
    database.prepare("UPDATE run_job SET status=? WHERE invocation_id=?").run('finished', id);
    database.prepare("UPDATE run_attempt SET result_json=? WHERE channel='step' AND  invocation_id=?").run(JSON.stringify(result), id);
    database.prepare(`UPDATE run_workflow_step SET status=? WHERE id=(SELECT step_id FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') WHERE invocation_id=?)`).run('succeeded', id);
    database.exec('COMMIT');
  } catch (error) { database.exec('ROLLBACK'); throw error; }
}
