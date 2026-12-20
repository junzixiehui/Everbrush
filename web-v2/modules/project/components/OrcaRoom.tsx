import { useEffect, useState } from 'react';
import type { WorkspaceOverview } from '../../../../shared/overview';
import { api } from '../../../infrastructure/http';
import { ProjectChat } from './ProjectChat';

export function OrcaRoom({
  employee,
  projectId,
  topic,
  allowed,
}: {
  employee?: string;
  projectId?: string;
  topic?: string;
  allowed?: string[];
}) {
  const [projects, set] = useState<WorkspaceOverview['projects']>();
  const [id, select] = useState(projectId || '');
  const [visited, remember] = useState<string[]>([]);
  const [dock, mount] = useState<HTMLDivElement | null>(null);
  const [error, fail] = useState('');
  const [locked, lock] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fail('');
    api<WorkspaceOverview>('/api/overview', { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) set(data.projects);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message);
      });
    return () => controller.abort();
  }, [attempt]);
  const list = projects?.filter((p) => (!allowed || allowed.includes(p.id)) && p.path);
  const project = id
    ? list?.find((p) => p.id === id)
    : (list?.find((p) => p.name === topic || p.id === topic) ??
      list?.find((p) => p.id === 'ai-work-os') ??
      list?.[0]);
  if (error)
    return (
      <p role="alert">
        {error} <button onClick={() => retry(attempt + 1)}>重试</button>
      </p>
    );
  if (!projects) return <p role="status">读取项目中…</p>;
  if (!project)
    return (
      <p role="status">
        请先关联有本地目录的项目。<a href="/spaces">查看项目</a>
      </p>
    );
  return (
    <div className="orca-room">
      <div className="project-center-content">
        {list
          ?.filter((p) => p.id === project.id || visited.includes(p.id))
          .map((current) => (
            <ProjectChat
              key={JSON.stringify([current.id, employee, topic])}
              project={current}
              employee={employee}
              topic={topic}
              visible={current.id === project.id}
              showTranscript
              composer={dock}
              onOpen={() => {}}
              onLock={current.id === project.id ? lock : undefined}
              projectPicker={
                <select
                  disabled={locked}
                  aria-label="选择项目"
                  title="选择会话项目"
                  value={project.id}
                  onChange={(e) => {
                    remember((ids) => (ids.includes(project.id) ? ids : [...ids, project.id]));
                    select(e.target.value);
                  }}
                >
                  {list.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              }
            />
          ))}
      </div>
      <div className="project-chat-dock" ref={mount} />
    </div>
  );
}
