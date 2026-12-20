import * as store from '../../../brush-infrastructure/outadaptor/repository/attention';
import {type Decision,type Review,assertReplay,decisionSubject,waitFor,reviewWait} from '../../../brush-domain/execution/entity/Decision';
import { emit } from '../../../brush-infrastructure/events/record.js';
import type { DatabaseSync } from 'node:sqlite';
import { canonicalize } from 'json-canonicalize';
import { checkSnapshot, ownsSubject } from '../authorization-evidence/index';
import { registerWait, consumeWake, cancelWait } from '../waiting/index';

function requireTransaction(db: DatabaseSync) {
  if (!db.isTransaction) throw Error('关注项必须和原事项一起提交。');
}

export function requestDecision(db:DatabaseSync, input:Decision) {
  requireTransaction(db);
  const body = canonicalize(input.request);
  const result = store.insertDecision(db,input,body);
  if (!result.changes) {
    const prior = store.priorDecision(db,input);
    assertReplay(prior?.request_json,body);
    return false;
  }
  const wait=waitFor(input.id,input.workItemId ?? input.goalId,1);
  registerWait(db,wait);
  emit(db,'decision.requested',wait.subject,input.id,{kind:input.kind,revision:1});
  return true;
}

// 调用方在当前事务校验原事项权限、有效选项和状态，并按决定续办。
export function resolveDecision(db:DatabaseSync, id:string, version:number, actor:string, answer:object, now=Date.now()) {
  requireTransaction(db);
  const current = store.decision(db,id);
  if (!current || !ownsSubject(db,actor,decisionSubject(current,version)))
    throw Error('该决定不属于当前处理人。');
  const row = store.answerDecision(db,id,version,actor,canonicalize(answer),now);
  if (!row) throw Error('决定已处理或版本已变化。');
  const wait = waitFor(id,String(row.subject),version);
  // 旧审批没有登记等待，首次处理时在同一事务内补齐。
  registerWait(db,wait);
  const event=emit(db,wait.event,wait.subject,id,{waitKey:wait.key,revision:version,receipt:id},now);
  if (!consumeWake(db,event)) throw Error('原事项已经续办。');
}

export function requestReview(db:DatabaseSync, input:Review) {
  requireTransaction(db);
  const {id,goalId,workItemId,version,assignee,now,snapshotId} = input;
  if (!ownsSubject(db,assignee,input)) throw Error('验收人不属于当前事项。');
  const row = store.insertReview(db,input);
  const saved = row ?? store.findReview(db,input);
  if (!saved) throw Error('验收对象或交付版本已变化。');
  checkSnapshot(db,saved);
  if (saved.status === 'Pending') registerWait(db,reviewWait(saved));
  if (row) emit(db,'review.requested',snapshotId,id,{revision:version,workItemId,goalId},now);
  return String(saved.id);
}

export function supersedeReviews(db:DatabaseSync, subject:{goalId:string}|{caseId:string}|{id:string}, now=Date.now()) {
  requireTransaction(db);
  const rows = store.supersede(db,subject,now);
  for (const row of rows) {
    cancelWait(db,reviewWait(row));
    emit(db,'review.superseded',row.delivery_snapshot_id,row.id,{revision:row.subject_version},now);
  }
  return rows.length;
}

export function pendingReviews(db:DatabaseSync, actor:string) {
  return store.pending(db,actor);
}

export function resolveReview(db:DatabaseSync, id:string, acceptanceId:string, now:number) {
  requireTransaction(db);
  const row = store.resolve(db,id,acceptanceId,now);
  if (!row) throw Error('该验收已处理或已被新版本替代。');
  checkSnapshot(db,row);
  const wait = reviewWait(row);
  registerWait(db,wait);
  const verdict=store.verdict(db,acceptanceId);
  const event=emit(db,wait.event,wait.subject,id,{waitKey:wait.key,revision:wait.revision,
    receipt:acceptanceId,verdict,workItemId:row.work_item_id,goalId:row.goal_id},now);
  if (!consumeWake(db,event)) throw Error('该验收已处理。');
}
