import type { DatabaseSync } from 'node:sqlite';
import type {Decision,Review} from '../../../brush-domain/execution/entity/Decision';

export function attentionWorkContext(db: DatabaseSync, workId: string | null, runId?: string) {
  const work = db.prepare(`SELECT p.name AS projectName,
    (SELECT e.name FROM biz_assignment a JOIN cfg_digital_employee e ON e.id=a.employee_id
      WHERE a.work_item_id=w.id ORDER BY a.ended_at IS NULL DESC,a.assigned_at DESC LIMIT 1) AS employeeName,
    w.scope, w.external_issue_id
    FROM biz_work_item w LEFT JOIN biz_project p ON p.id=w.project_id WHERE w.id=?`).get(workId);
  const skills = db.prepare(`SELECT s.name FROM run_attempt a
    LEFT JOIN run_workflow_step step ON step.id=a.step_id
    LEFT JOIN run_job j ON j.id=a.job_id
    JOIN cfg_skill s ON s.id=coalesce(a.executor_ref,json_extract(j.request_json,'$.executorRef'))
    WHERE step.run_id=? OR j.work_id=?
    UNION
    SELECT skill.name FROM run_skill_use skill JOIN run_agent_invocation invocation ON invocation.id=skill.id
    JOIN run_session session ON session.id=invocation.session_id AND session.channel='agent'
    JOIN run_workflow_step step ON step.id=session.step_id
    WHERE skill.phase='loaded' AND step.run_id=? AND invocation.codex_turn_id IS NOT NULL
    ORDER BY name`)
    .all(runId ?? null, workId, runId ?? null).map(row => String(row.name));
  return {
    projectName: work?.projectName as string | null | undefined,
    employeeName: work?.employeeName as string | null | undefined,
    goal: work?.scope === 'goal-execution',
    requirement: work?.external_issue_id != null,
    skills,
  };
}

export function insertDecision(db:DatabaseSync,input:Decision,body:string) {
  return db.prepare(`INSERT INTO biz_decision(id,work_item_id,goal_id,kind,request_json,status)
    VALUES(?,?,?,?,?,'pending') ON CONFLICT(id) DO NOTHING`)
    .run(input.id,input.workItemId ?? null,input.goalId ?? null,input.kind,body);
}

export function priorDecision(db:DatabaseSync,input:Decision) {
  return db.prepare('SELECT request_json FROM biz_decision WHERE id=? AND work_item_id IS ? AND goal_id IS ? AND kind=?')
      .get(input.id,input.workItemId ?? null,input.goalId ?? null,input.kind);
}

export function decision(db:DatabaseSync,id:string) {
  return db.prepare('SELECT work_item_id,goal_id,status,version FROM biz_decision WHERE id=?').get(id);
}

export function answerDecision(db:DatabaseSync,id:string,version:number,actor:string,answer:string,now:number) {
  return db.prepare(`UPDATE biz_decision SET status='resolved',answer_json=?,decided_by=?,decided_at=?,version=version+1
    WHERE id=? AND status='pending' AND version=? RETURNING coalesce(work_item_id,goal_id) AS subject`)
    .get(answer,actor,now,id,version);
}

export function insertReview(db:DatabaseSync,input:Review) {
  const {id,goalId,workItemId,caseId,version,assignee,now,snapshotId}=input;
  return db.prepare(`INSERT INTO biz_attention(id,type,decision_kind,goal_id,work_item_id,case_id,subject_version,assignee_id,status,created_at,delivery_snapshot_id)
    VALUES (?,'DECISION_REQUIRED','RESULT_CONFIRMATION',?,?,?,?,?,'Pending',?,?) ON CONFLICT DO NOTHING RETURNING *`)
    .get(id,goalId ?? null,workItemId ?? null,caseId ?? null,version,assignee,now,snapshotId);
}

export function findReview(db:DatabaseSync,input:Review) {
  const {id,goalId,workItemId,caseId,version,assignee,now,snapshotId}=input;
  return db.prepare(`SELECT * FROM biz_attention WHERE goal_id IS ? AND work_item_id IS ? AND case_id IS ?
    AND subject_version=? AND assignee_id=? AND delivery_snapshot_id=? AND superseded_at IS NULL`)
    .get(goalId ?? null,workItemId ?? null,caseId ?? null,version,assignee,snapshotId);
}

export function supersede(db:DatabaseSync,subject:{goalId:string}|{caseId:string}|{id:string},now:number) {
  return db.prepare(`UPDATE biz_attention SET superseded_at=?
    WHERE (goal_id=? OR case_id=? OR id=?) AND status='Pending' AND superseded_at IS NULL RETURNING *`)
    .all(now,'goalId' in subject ? subject.goalId : null,'caseId' in subject ? subject.caseId : null,'id' in subject ? subject.id : null);
}

export function pending(db:DatabaseSync,actor:string) {
  return db.prepare(`SELECT a.id,a.goal_id,a.case_id,a.work_item_id,a.subject_version,a.created_at,coalesce(g.title,w.title) title
    FROM biz_attention a LEFT JOIN biz_goal g ON g.id=a.goal_id LEFT JOIN biz_work_item w ON w.id=a.work_item_id
    WHERE a.assignee_id=? AND a.status='Pending' AND a.superseded_at IS NULL AND a.delivery_snapshot_id IS NOT NULL
    AND coalesce(g.owner,w.owner)=a.assignee_id AND coalesce(g.version,w.version)=a.subject_version
    AND coalesce(g.status,w.status)='awaiting_acceptance' ORDER BY a.created_at,a.id`).all(actor);
}

export function resolve(db:DatabaseSync,id:string,acceptanceId:string,now:number) {
  return db.prepare(`UPDATE biz_attention SET status='Resolved',response_acceptance_id=?,resolved_at=?
    WHERE id=? AND status='Pending' AND superseded_at IS NULL
      AND EXISTS (SELECT 1 FROM biz_acceptance a WHERE a.id=? AND a.decided_by=biz_attention.assignee_id
        AND a.delivery_snapshot_id=biz_attention.delivery_snapshot_id AND a.subject_version=biz_attention.subject_version)
      RETURNING *`).get(acceptanceId,now,id,acceptanceId);
}

export function verdict(db:DatabaseSync,acceptanceId:string) {
  return db.prepare('SELECT verdict FROM biz_acceptance WHERE id=?').get(acceptanceId)!.verdict;
}
