import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../infrastructure/http';
import { MarkdownKnowledgeEntries } from './MarkdownKnowledgeEntries';
import { LearningCandidates } from './LearningCandidates';

type Entry = { id: string; title: string; content: string; version: string; external?: string };
export function KnowledgeLibrary({ projectId }: { projectId?: string }) {
  const [entries, setEntries] = useState<Entry[]>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const url = projectId ? `/api/projects/${encodeURIComponent(projectId)}/knowledge` : '/api/personal/knowledge';
    api<Entry[]>(url, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setEntries(result); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [projectId]);
  return <section className={projectId ? 'space-box' : 'panel'}>
    <h3>{projectId ? '项目知识库' : '个人知识库'}</h3>
    <MarkdownKnowledgeEntries key={projectId ?? 'personal'} projectId={projectId} />
    <LearningCandidates approved projectId={projectId} />
    {!projectId && <Link to="/settings/knowledge">个人知识库设置</Link>}
    {error ? <p role="alert">无法读取知识库。</p> : !entries ? <p role="status">正在读取知识库…</p> :
      entries.length ? entries.map(entry => <details key={entry.id}>
        <summary>{entry.title}</summary><p className="copy">{entry.content}</p>
        <p className="copy">内容版本 <code>{entry.external ? entry.version : entry.version.slice(0, 12)}</code> · {entry.external ??
          <Link to={'/memory?' + new URLSearchParams({ event: entry.id })}>查看沉淀记录</Link>}</p>
      </details>) : null}
  </section>;
}
