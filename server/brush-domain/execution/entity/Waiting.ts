import { WaitCondition, type WaitIdentity, type WakeRequest } from '../valueobject/WaitCondition.js';

export type WaitStatus='waiting'|'cancelled'|'resumed';

// 等待键是身份。恢复取消的等待时重新划定事件起点，已唤醒的等待不可再开。
export class Waiting {
  private constructor(
    readonly condition:WaitCondition,
    readonly status:WaitStatus,
    readonly afterSequence:number,
    readonly receipt?:string,
    readonly resumedAt?:number
  ) {
    if (!Number.isSafeInteger(afterSequence) || afterSequence<0) throw Error('等待事件起点无效。');
    if (status==='resumed' && (!receipt?.trim() || !Number.isSafeInteger(resumedAt))) throw Error('需要唤醒回执。');
  }

  static register(condition:WaitCondition, afterSequence:number) {
    return new Waiting(condition,'waiting',afterSequence);
  }

  static rehydrate(condition:WaitCondition,status:WaitStatus,afterSequence:number,receipt?:string,resumedAt?:number) {
    if (!['waiting','cancelled','resumed'].includes(status)) throw Error('等待状态无效。');
    return new Waiting(condition,status,afterSequence,receipt,resumedAt);
  }

  assertSameCondition(condition:WaitCondition) {
    if (!this.condition.equals(condition)) throw Error('等待标识已用于其他条件。');
  }

  cancel(target:WaitIdentity) {
    if (this.status!=='waiting' || !this.condition.identifies(target)) return;
    return new Waiting(this.condition,'cancelled',this.afterSequence);
  }

  restore(condition:WaitCondition,afterSequence:number) {
    this.assertSameCondition(condition);
    if (this.status!=='cancelled') return;
    return Waiting.register(this.condition,afterSequence);
  }

  resume(request:WakeRequest, now:number) {
    if (!request.receipt.trim()) throw Error('需要唤醒回执。');
    if (this.status!=='waiting' || !this.condition.matches(request,now)) return;
    if (request.sequence!==undefined && (!Number.isSafeInteger(request.sequence) || request.sequence<=this.afterSequence)) return;
    return new Waiting(this.condition,'resumed',this.afterSequence,request.receipt,now);
  }
}
