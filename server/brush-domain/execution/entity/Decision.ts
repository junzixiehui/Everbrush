import {canonicalize} from 'json-canonicalize';

export type Decision = { id:string; kind:'input'|'scope'|'authorization'|'acceptance'|'routing'; request:object } &
  ({workItemId:string; goalId?:never} | {goalId:string; workItemId?:never});

export type Review = {id:string; version:number; assignee:string; now:number; snapshotId:string} &
  ({goalId:string; caseId?:never; workItemId?:never} | {goalId?:never; caseId:string; workItemId:string});

export function assertReplay(request:unknown,body:string) {
  if (typeof request!=='string' || canonicalize(JSON.parse(request))!==body) throw Error('决定标识已用于其他事项。');
}

export function decisionSubject(row:Record<string,unknown>,version:number) {
  if (row.status!=='pending'||row.version!==version) throw Error('决定已处理或版本已变化。');
  return row.work_item_id!=null ? {workItemId:String(row.work_item_id)} : {goalId:String(row.goal_id)};
}

export function waitFor(id:string, subject:string, revision:number) {
  return {key:'decision:'+id,subject,revision,event:'decision.resolved'};
}

export function reviewWait(row:Record<string,unknown>) {
  return {key:'review:'+row.id,subject:String(row.delivery_snapshot_id),revision:Number(row.subject_version),event:'review.resolved'};
}
