import { randomUUID } from 'node:crypto';
import { readyForDevelopment } from '../../execution/acceptance/stage-gate';
import type { DatabaseSync } from 'node:sqlite';
import { hashText } from '../../../brush-infrastructure/observability/events.js';
import { requirementDocumentWorkflow } from '../../execution/runtime/project-delegation.js';
import { createConfiguredWorkflowRun, workflowTransaction } from '../../execution/workflow/configuration';

export function queueRequirementDelivery(database: DatabaseSync) {
  return workflowTransaction(database, () => {
    const intake = database.prepare(`SELECT c.id,c.run_id,c.result_json,c.evidence_json,r.work_item_id,r.assignment_id,
      input.manifest_json
      FROM run_diagnosis c JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=c.run_id JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=r.work_item_id
      JOIN run_context_snapshot input ON input.id=r.context_snapshot_id
      JOIN biz_assignment a ON a.id=r.assignment_id JOIN cfg_digital_employee emp ON emp.id=a.employee_id
      JOIN (SELECT o.id AS employee_id,j.value AS workflow_id FROM cfg_digital_employee o,json_each(o.workflow_ids) j WHERE 1) binding ON binding.employee_id=emp.id AND binding.workflow_id='delivery'
      JOIN cfg_workflow flow ON flow.id=binding.workflow_id AND flow.enabled=1
      WHERE r.workflow_version_id=? AND r.status='succeeded' AND c.status='completed'
        AND c.queue_deleted_at IS NULL AND a.ended_at IS NULL AND emp.enabled=1 AND w.status='active'
        AND json_extract(c.result_json,'$.clarificationReady')=1
        AND json_type(c.result_json,'$.clarificationQuestions')='array'
        AND json_array_length(c.result_json,'$.clarificationQuestions')=0
        AND NOT EXISTS(SELECT 1 FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) next WHERE next.work_item_id=w.id AND next.id<>r.id
          AND next.status NOT IN ('succeeded','failed','cancelled'))
        AND NOT EXISTS(SELECT 1 FROM run_context_snapshot next WHERE next.scope_key='w06-delivery:'||r.id)
      ORDER BY c.finished_at,c.id`).all(requirementDocumentWorkflow)
      .find(row=>readyForDevelopment(JSON.parse(String(row.result_json)).stageHistory));
    if (!intake) return undefined;
    const contextId = randomUUID();
    const manifest = JSON.stringify({ ...JSON.parse(String(intake.manifest_json)),
      intakeCaseId: intake.id, intakeRunId: intake.run_id,
      requirement: JSON.parse(String(intake.result_json)),
      sources: JSON.parse(String(intake.evidence_json)).map(({ id, path, sha256 }: { id: string; path: string; sha256: string }) =>
        ({ id, path, sha256 })) });
    return createConfiguredWorkflowRun(database, {
      workflowId: 'delivery', workItemId: String(intake.work_item_id), assignmentId: String(intake.assignment_id),
      contextSnapshotId: contextId, start: true,
      prepare: () => {
        database.prepare(`INSERT INTO run_context_snapshot(id,work_item_id,scope_key,revision,manifest_json,content_hash,created_at)
          VALUES (?,?,?,1,?,?,?)`).run(contextId, intake.work_item_id, 'w06-delivery:' + intake.run_id, manifest, hashText(manifest), Date.now());
      },
    });
  });
}

export function queueRequirementRevision(database: DatabaseSync, decisionId: string) {
  const queue = () => {
    const existing = database.prepare(`SELECT r.id FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r JOIN run_context_snapshot c ON c.id=r.context_snapshot_id
      WHERE json_extract(c.manifest_json,'$.designRevision.decisionId')=? ORDER BY r.rowid LIMIT 1`).get(decisionId);
    if (existing) return String(existing.id);
    const previous = database.prepare(`SELECT r.id,r.work_item_id,r.assignment_id,c.scope_key,c.manifest_json,
      d.answer_json,d.request_json,design.result_json
      FROM biz_decision d
      JOIN run_workflow_step s ON s.id=coalesce(json_extract(d.request_json,'$.stepId'),d.id)
      JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r ON r.id=s.run_id AND r.work_item_id=d.work_item_id
      JOIN (SELECT id AS run_id,flow_workflow_key AS workflow_key,flow_source_kind AS source_kind,flow_snapshot_json AS snapshot_json,flow_captured_at AS captured_at FROM run_execution WHERE flow_workflow_key IS NOT NULL) f ON f.run_id=r.id AND f.source_kind='current_config' AND f.workflow_key='delivery'
      JOIN (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w ON w.id=r.work_item_id AND w.owner=d.decided_by AND w.status='active'
      JOIN run_context_snapshot c ON c.id=r.context_snapshot_id
      JOIN run_workflow_step ds ON ds.run_id=r.id AND ds.step_key='design'
      JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') design ON design.id=(SELECT id FROM (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') WHERE step_id=ds.id ORDER BY attempt_no DESC LIMIT 1)
      WHERE d.id=? AND d.status='resolved' AND json_extract(d.answer_json,'$.effect')='stop'
        AND length(trim(json_extract(d.answer_json,'$.reason')))>0 AND s.step_key IN ('design','verification')
        AND r.status='failed' AND c.scope_key LIKE 'w06-delivery:%'
        AND NOT EXISTS (SELECT 1 FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) later WHERE later.work_item_id=r.work_item_id AND later.rowid>r.rowid)`).get(decisionId);
    if (!previous) return undefined;
    const id = randomUUID();
    const decision = JSON.parse(String(previous.answer_json));
    const request = JSON.parse(String(previous.request_json));
    const manifest = JSON.stringify({ ...JSON.parse(String(previous.manifest_json)),
      designRevision: { decisionId, previousRunId: previous.id, reason: decision.reason,
        previousDesign: JSON.parse(String(previous.result_json)).output, previousBranch: request.integrationScope?.branch } });
    return createConfiguredWorkflowRun(database, {
      workflowId: 'delivery', workItemId: String(previous.work_item_id), assignmentId: String(previous.assignment_id),
      contextSnapshotId: id, start: true,
      prepare: () => database.prepare(`INSERT INTO run_context_snapshot
        (id,work_item_id,scope_key,revision,manifest_json,content_hash,created_at)
        VALUES (?,?,?,(SELECT max(revision)+1 FROM run_context_snapshot WHERE scope_key=?),?,?,?)`)
        .run(id, previous.work_item_id, previous.scope_key, previous.scope_key, manifest, hashText(manifest), Date.now()),
    });
  };
  return database.isTransaction ? queue() : workflowTransaction(database, queue);
}
