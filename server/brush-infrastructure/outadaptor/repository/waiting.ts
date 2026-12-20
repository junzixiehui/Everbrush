import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { canonicalize } from 'json-canonicalize';
import { Waiting, type WaitStatus } from '../../../brush-domain/execution/entity/Waiting';
import { WaitCondition, type Wait } from '../../../brush-domain/execution/valueobject/WaitCondition';

function fingerprint(condition:WaitCondition) {
  return createHash('sha256').update(canonicalize(condition.value)).digest('hex');
}

function serialize(waiting:Waiting) {
  return JSON.stringify({...waiting.condition.value,afterSequence:waiting.afterSequence,
    receipt:waiting.receipt,resumedAt:waiting.resumedAt});
}

function decode(row:Record<string,unknown>) {
  const data=JSON.parse(String(row.result_json));
  const condition=new WaitCondition(data);
  if (condition.value.key!==row.operation_key || fingerprint(condition)!==row.request_hash)
    throw Error('等待条件与登记记录不一致。');
  return Waiting.rehydrate(condition,row.status as WaitStatus,data.afterSequence??0,data.receipt,data.resumedAt);
}

// 读写使用原事项的连接，禁止在仓储内部独立提交。
export class WaitingRepository {
  constructor(private readonly db:DatabaseSync) {}

  requireTransaction() {
    if (!this.db.isTransaction) throw Error('等待条件必须和原事项在同一事务中提交。');
  }

  eventPosition() {
    return Number(this.db.prepare('SELECT coalesce(max(sequence),0) AS position FROM log_timeline').get()!.position);
  }

  find(key:string) {
    const row=this.db.prepare(`SELECT operation_key,request_hash,status,result_json FROM run_operation
      WHERE domain='common.wait' AND operation_key=?`).get(key);
    return row && decode(row);
  }

  insert(waiting:Waiting) {
    this.requireTransaction();
    const result=this.db.prepare(`INSERT INTO run_operation(domain,operation_key,request_hash,result_json,created_at,status)
      VALUES('common.wait',?,?,?,?,?) ON CONFLICT(domain,operation_key) DO NOTHING`)
      .run(waiting.condition.value.key,fingerprint(waiting.condition),serialize(waiting),Date.now(),waiting.status);
    return result.changes===1;
  }

  save(previous:Waiting, next:Waiting) {
    this.requireTransaction();
    previous.assertSameCondition(next.condition);
    // receipt_id 由原始信号占用。多个等待在各自的 JSON 中引用同一回执。
    return this.db.prepare(`UPDATE run_operation SET status=?,result_json=? WHERE domain='common.wait'
      AND operation_key=? AND status=? AND request_hash=? AND coalesce(json_extract(result_json,'$.afterSequence'),0)=?`)
      .run(next.status,serialize(next),previous.condition.value.key,previous.status,
        fingerprint(previous.condition),previous.afterSequence).changes===1;
  }

  eventCandidates(subject:string,event:string,revision:number,key?:string):Waiting[] {
    return this.db.prepare(`SELECT operation_key,request_hash,status,result_json FROM run_operation
      WHERE domain='common.wait' AND status='waiting' AND (? IS NULL OR operation_key=?)
      AND json_extract(result_json,'$.subject')=? AND json_extract(result_json,'$.event')=?
      AND json_extract(result_json,'$.revision')=?`).all(key??null,key??null,subject,event,revision).map(decode);
  }

  due(now:number,limit:number,excludedPrefixes:readonly string[]=[]):Wait[] {
    if (!Number.isSafeInteger(limit) || limit<1 || limit>1000) throw Error('批量大小无效。');
    return this.db.prepare(`SELECT operation_key,request_hash,status,result_json FROM run_operation
      WHERE domain='common.wait' AND status='waiting' AND json_extract(result_json,'$.dueAt')<=?
      AND NOT EXISTS (SELECT 1 FROM json_each(?) prefix WHERE instr(operation_key,prefix.value)=1)
      ORDER BY json_extract(result_json,'$.dueAt'),id LIMIT ?`).all(now,JSON.stringify(excludedPrefixes),limit)
      .map(row=>({...decode(row).condition.value}));
  }
}
