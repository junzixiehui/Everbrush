import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../../infrastructure/http';
import { problemCategoryLabels } from '../../../../shared/contracts';
import { runUrl } from '../../work-item';
import { statusLabels } from '../../execution/detail/ExecutionDetail';
import { displayTime } from '../../../shared/utils/displayTime';

interface SessionHistory {
  id: string;
  problem_category: keyof typeof problemCategoryLabels;
  execution_count: number;
  executions: { id: string; title: string; status: string; created_at: number }[];
}

export function ProjectSessions({ projectId, selectedId }: { projectId: string; selectedId: string | null }) {
  const [sessions, setSessions] = useState<SessionHistory[]>();
  const [error, setError] = useState('');
  const selectedSession = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    let active = true;
    api<SessionHistory[]>('/api/projects/' + encodeURIComponent(projectId) + '/sessions')
      .then(result => { if (active) setSessions(result); })
      .catch(failure => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [projectId]);
  useEffect(() => { selectedSession.current?.scrollIntoView({ block: 'nearest' }); }, [sessions, selectedId]);
  return <section className="space-box"><h3>会话</h3>
    {error ? <p role="alert">{error}</p> : !sessions ? <p className="copy muted">正在读取会话…</p>
      : sessions.length === 0 ? null
      : sessions.map(session => <details key={session.id} ref={session.id === selectedId ? selectedSession : undefined} open={session.id === selectedId || undefined}>
        <summary>{problemCategoryLabels[session.problem_category]} · {session.execution_count} 次执行</summary>
        {session.execution_count > session.executions.length && <p className="copy muted">显示最近 {session.executions.length} 次执行</p>}
        {session.executions.map(execution => <Link className="space-row space-session-run" key={execution.id} to={runUrl(execution.id)}>
          <strong>{execution.title}</strong><small>{statusLabels[execution.status] || execution.status} · {displayTime(execution.created_at, true)}</small>
        </Link>)}
      </details>)}
  </section>;
}
