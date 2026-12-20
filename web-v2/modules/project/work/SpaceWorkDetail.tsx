import { FieldSelect } from '../../../components/ui/FieldSelect';
import { useEffect, useState } from 'react';
import type { CaseDetail, CaseSummary } from '../../../../shared/contracts';
import { api } from '../../../infrastructure/http';
import { ExecutionContent, statusLabels } from '../../execution/detail/ExecutionDetail';
import { displayTime } from '../../../shared/utils/displayTime';

export function SpaceWorkDetail({ work, runs }: { work: CaseSummary; runs: CaseSummary[] }) {
  const [requestedRun, setRequestedRun] = useState('');
  const selected = runs.find(run => run.id === requestedRun) ?? work;
  const [detail, setDetail] = useState<CaseDetail>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api<CaseDetail>('/api/cases/' + encodeURIComponent(selected.id), { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setDetail(result); })
      .catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [selected.id, selected.updated_at, selected.status, selected.work_status, selected.run_id, selected.delivery_snapshot_id, attempt]);
  if (error) return <p role="alert">读取事项详情失败。<button className="quiet" onClick={() => setAttempt(value => value + 1)}>重试读取</button></p>;
  if (!detail) return <p role="status">正在读取事项详情…</p>;
  const history = runs.length > 1 && <label className="space-run-selector">查看运行
    <FieldSelect compact label="选择执行记录" value={selected.id} onChange={setRequestedRun}
      options={runs.map(run => ({ value: run.id, label: [run.workflow_name, displayTime(run.started_at ?? run.created_at, true),
        run.status === 'completed' ? '本轮已完成' : statusLabels[run.status] || run.status].filter(Boolean).join(' · ') }))} />
    {detail.id !== selected.id && <span role="status">正在切换运行…</span>}
  </label>;
  return <ExecutionContent detail={detail} history={history} deliveryFirst={work.work_status === 'awaiting_acceptance'} />;
}
