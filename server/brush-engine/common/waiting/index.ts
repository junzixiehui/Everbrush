import type { DatabaseSync } from 'node:sqlite';
import { Waiting } from '../../../brush-domain/execution/entity/Waiting';
import { WaitCondition, type Wait, type WaitIdentity, type WakeRequest } from '../../../brush-domain/execution/valueobject/WaitCondition';
import { WaitingRepository } from '../../../brush-infrastructure/outadaptor/repository/waiting';
import { emit } from '../../../brush-infrastructure/events/record.js';
import type { DomainEvent, EventSubscriber } from '../../../brush-infrastructure/events/subscriber';
import { transaction } from '../../../brush-infrastructure/persistence/sqlite/transaction';

export { isDue, type Wait } from '../../../brush-domain/execution/valueobject/WaitCondition';

function register(db:DatabaseSync,wait:Wait,restore:boolean) {
  const repository=new WaitingRepository(db);
  repository.requireTransaction();
  const condition=new WaitCondition(wait);
  const position=repository.eventPosition();
  if (repository.insert(Waiting.register(condition,position))) return true;
  const existing=repository.find(wait.key);
  if (!existing) throw Error('找不到已登记的等待事项。');
  existing.assertSameCondition(condition);
  if (!restore) return false;
  const restored=existing.restore(condition,position);
  return !!restored && repository.save(existing,restored);
}

export function registerWait(db:DatabaseSync,wait:Wait) {
  return register(db,wait,false);
}

export function restoreWait(db:DatabaseSync,wait:Wait) {
  return register(db,wait,true);
}

export function cancelWait(db:DatabaseSync,wait:WaitIdentity) {
  const repository=new WaitingRepository(db);
  repository.requireTransaction();
  const existing=repository.find(wait.key);
  const cancelled=existing?.cancel(wait);
  return !!existing && !!cancelled && repository.save(existing,cancelled);
}

export function pendingDeadlines(db:DatabaseSync,now=Date.now(),limit=100):Wait[] {
  return new WaitingRepository(db).due(now,limit);
}

function resume(db:DatabaseSync,existing:Waiting,input:WakeRequest,now:number) {
  const resumed=existing.resume(input,now);
  if (!resumed || !new WaitingRepository(db).save(existing,resumed)) return false;
  emit(db,'waiting.resumed',input.key,input.subject,
    {revision:input.revision,receipt:input.receipt,trigger:input.event??'deadline'},now);
  return true;
}

export function wake(db:DatabaseSync,input:WakeRequest,now=Date.now()) {
  const repository=new WaitingRepository(db);
  repository.requireTransaction();
  const existing=repository.find(input.key);
  return !!existing && resume(db,existing,input,now);
}

export function consumeWake(db:DatabaseSync,event:DomainEvent) {
  const {waitKey,revision,receipt}=JSON.parse(event.payload_json);
  if (event.version!==1 || !Number.isSafeInteger(revision) || typeof receipt!=='string' || !receipt.trim()) return false;
  const repository=new WaitingRepository(db);
  const candidates=repository.eventCandidates(event.subject_id,event.type,revision,waitKey);
  let resumed=false;
  for (const candidate of candidates) {
    if (resume(db,candidate,{key:candidate.condition.value.key,subject:event.subject_id,revision,
      event:event.type,receipt,sequence:event.sequence},event.occurred_at)) resumed=true;
  }
  return resumed;
}

export const waitingSubscriber:EventSubscriber = {
  id:'waiting@1',
  types:['decision.resolved','review.resolved','context.acquired','skill.completed','goal.assessed','goal.assessment.answered'],
  consume:consumeWake
};

// 自有调度器负责的定时任务在投递事务内领取，其他到期等待通过事件唤醒。
export function tickDeadlines(db:DatabaseSync,now=Date.now(),externallyScheduled:readonly string[]=[]) {
  const due=new WaitingRepository(db).due(now,100,externallyScheduled);
  if (!due.length) return 0;
  return transaction(db,()=>{
    let count=0;
    for (const {key,subject,revision,dueAt} of due) {
      if (wake(db,{key,subject,revision,receipt:'deadline:'+dueAt},now)) count++;
    }
    return count;
  });
}
