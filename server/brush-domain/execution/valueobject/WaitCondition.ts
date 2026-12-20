export interface Wait {
  key: string;
  subject: string;
  revision: number;
  event?: string;
  dueAt?: number;
}

export type WaitIdentity = Pick<Wait,'key'|'subject'|'revision'>;
export type WakeRequest = WaitIdentity & { event?:string; receipt:string; sequence?:number };

export function isDue(deadline: number, now: number) {
  return Number.isSafeInteger(deadline) && deadline >= 0 && Number.isSafeInteger(now) && now >= deadline;
}

export class WaitCondition {
  readonly value: Readonly<Wait>;

  constructor({key,subject,revision,event,dueAt}:Wait) {
    if (!key.trim() || !subject.trim() || !Number.isSafeInteger(revision) || revision<1 ||
        (event===undefined && dueAt===undefined) || (event!==undefined && !event.trim()) ||
        (dueAt!==undefined && !isDue(dueAt,dueAt))) throw Error('等待条件不完整。');
    this.value=Object.freeze({key,subject,revision,...(event===undefined?{}:{event}),...(dueAt===undefined?{}:{dueAt})});
  }

  identifies(target:WaitIdentity) {
    const {key,subject,revision}=this.value;
    return target.key===key && target.subject===subject && target.revision===revision;
  }

  equals(other:WaitCondition) {
    return this.identifies(other.value) && this.value.event===other.value.event && this.value.dueAt===other.value.dueAt;
  }

  matches(request:WakeRequest,now:number) {
    if (!this.identifies(request)) return false;
    if (request.event!==undefined) return request.event===this.value.event;
    return this.value.dueAt!==undefined && isDue(this.value.dueAt,now);
  }
}
