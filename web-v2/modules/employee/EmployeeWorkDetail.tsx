import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { CaseDetail } from '../../../shared/contracts';
import { api } from '../../infrastructure/http';
import { ExecutionContent } from '../execution/detail/ExecutionDetail';
import { runUrl } from '../work-item';

export function EmployeeWorkDetail({ caseId, title }: { caseId: string; title: string }) {
  const [detail, setDetail] = useState<CaseDetail>();
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<CaseDetail>('/api/cases/' + encodeURIComponent(caseId), { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setDetail(result); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [caseId, revision]);
  return <article aria-label="事项详情">
    <header className="studio-detail-head"><h2>{title}</h2><Link className="quiet" to={runUrl(caseId)}>在执行中心查看</Link></header>
    {detail ? <ExecutionContent detail={detail} deliveryFirst={detail.work_status === 'awaiting_acceptance'} />
      : error ? <p role="alert">读取事项详情失败。<button type="button" className="quiet" onClick={() => {
        setError(false);
        setRevision(value => value + 1);
      }}>重试</button></p> : <p role="status">正在读取事项详情…</p>}
  </article>;
}
