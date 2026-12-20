export function uniqueSubject(actor:string,subject:{workItemId?:string;goalId?:string}) {
  return !!actor.trim() && Boolean(subject.workItemId)!==Boolean(subject.goalId);
}

type Fields=Record<string,unknown>;
export function assertEvidence(row:Fields,snapshot?:Fields,acceptance?:Fields|null) {
  if (!snapshot || snapshot.work_item_id!==row.work_item_id || snapshot.goal_id!==row.goal_id ||
      snapshot.subject_version!==row.subject_version) throw Error('Acceptance requires a matching delivery snapshot');
  if (row.response_acceptance_id!=null && acceptance?.delivery_snapshot_id!==row.delivery_snapshot_id)
    throw Error('Attention and acceptance must reference the same delivery snapshot');
}
