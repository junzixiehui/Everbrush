import type { DatabaseSync } from 'node:sqlite';

export function subjectOwner(db:DatabaseSync,subject:{workItemId?:string;goalId?:string}) {
  return (subject.workItemId
    ? db.prepare('SELECT owner FROM biz_work_item WHERE id=?').get(subject.workItemId)
    : db.prepare('SELECT owner FROM biz_goal WHERE id=?').get(subject.goalId!))?.owner;
}

export function loadEvidence(db:DatabaseSync,id:string,response?:string|null) {
  const snapshot=db.prepare("SELECT work_item_id,goal_id,subject_version FROM biz_submission WHERE channel='snapshot' AND id=?").get(id);
  const acceptance=response==null ? null : db.prepare('SELECT delivery_snapshot_id FROM biz_acceptance WHERE id=?').get(response);
  return {snapshot,acceptance};
}
