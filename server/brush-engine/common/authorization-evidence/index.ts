import type { DatabaseSync } from 'node:sqlite';
import {subjectOwner,loadEvidence} from '../../../brush-infrastructure/outadaptor/repository/authorization-evidence';
import {uniqueSubject,assertEvidence} from '../../../brush-domain/execution/valueobject/DeliverySnapshot';

// 只核对归属，业务用例仍需检查状态、实际选项和具体授权范围。
export function ownsSubject(db:DatabaseSync, actor:string, subject:{workItemId?:string;goalId?:string}) {
  return uniqueSubject(actor,subject) && subjectOwner(db,subject)===actor;
}

export function checkSnapshot(db:DatabaseSync,row:Record<string,unknown>) {
  const {snapshot,acceptance}=loadEvidence(db,String(row.delivery_snapshot_id),row.response_acceptance_id as string|null);
  assertEvidence(row,snapshot,acceptance);
}
