import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {signalRouted} from '../../../brush-infrastructure/events/record.js';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import { operations } from '../../../brush-infrastructure/persistence/operation';
import { localProfile } from '../../../../shared/navigation.js';
import { deliveryFromRow, processingEvent } from '../../../brush-infrastructure/outadaptor/repository/signal/repository';
import { SignalError, assertSignal, digest, record, text, transaction } from '../ingress/validation';

export function requestDeliveryRecovery(storage: V2Storage, value: unknown) {
  const input = record(value);
  const operationKey = text(input.operationKey, '操作标识');
  const id = text(input.deliveryId, '投递标识');
  assertSignal(input.action === 'retry' || input.action === 'inspect' || input.action === 'cancel', 'INVALID_RECOVERY', '只允许重试、核对或结束已确认未受理的投递。');
  const cancellationReason = input.action === 'cancel' ? text(input.reason, '结束原因', 500) : null;
  assertSignal(Number.isSafeInteger(input.expectedRevision) && Number(input.expectedRevision) > 0, 'INVALID_REVISION', '恢复必须携带当前状态修订号。');
  const hash = digest({ input, actor: localProfile.mis });
  return storage.withDatabase(database => transaction(database, () => {
    const previous = operations(database,'signal_delivery').get(operationKey);
    if (previous) {
      if (previous.request_hash !== hash) throw new SignalError(409, 'OPERATION_KEY_CONFLICT', '该操作标识已用于其他恢复请求。');
      return JSON.parse(previous.result_json as string);
    }
    const row = database.prepare("SELECT * FROM run_signal_delivery WHERE id=?").get(id);
    if (!row) throw new SignalError(404, 'DELIVERY_NOT_FOUND', '投递记录不存在。');
    if (row.revision !== input.expectedRevision) throw new SignalError(409, 'REVISION_CONFLICT', '投递状态已经变化，请重新读取。');
    if (row.lease_until && Number(row.lease_until) > Date.now()) throw new SignalError(409, 'DELIVERY_IN_FLIGHT', '原调用仍在处理，不能重复恢复。');
    if (input.action === 'retry' && row.status !== 'failed' || input.action === 'inspect' && !['unknown', 'delivering'].includes(row.status as string)
      || input.action === 'cancel' && !['pending', 'failed'].includes(row.status as string)) {
      throw new SignalError(409, 'RECOVERY_NOT_ALLOWED', '当前事实不允许此恢复动作；未知结果必须先查询，已受理输入不能重新投递。');
    }
    const status = input.action === 'cancel' ? 'cancelled' : input.action === 'retry' ? 'pending' : 'unknown';
    writeRows(database, database.prepare(`UPDATE run_signal_delivery SET status=?,status_reason=?,revision=revision+1,attempts=?,due_at=0,lease_until=NULL,lease_token=NULL WHERE id=? AND revision=? RETURNING *`), [status, cancellationReason ?? row.status_reason ?? '等待核对原输入受理结果。', input.action === 'retry' ? 0 : Number(row.attempts), id, Number(input.expectedRevision)], signalRouted);
    processingEvent(database, id, operationKey, `manual_${input.action}_requested`, { actor: localProfile.mis });
    const result = { operationKey, delivery: deliveryFromRow(database.prepare("SELECT * FROM run_signal_delivery WHERE id=?").get(id)!) };
    operations(database,'signal_delivery').save(operationKey,hash,result);
    return result;
  }));
}
