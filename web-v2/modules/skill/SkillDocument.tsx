import { useEffect, useState } from 'react';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { api } from '../../infrastructure/http';

export default function SkillDocument({ path }: { path: string }) {
  const [content, setContent] = useState<string>();
  const [error, setError] = useState('');
  const [source, setSource] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<{ content: string }>('/api/studio/skills/document?' + new URLSearchParams({ path }), { signal: controller.signal })
      .then(document => { if (!controller.signal.aborted) setContent(document.content); })
      .catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [path, revision]);

  if (error) return <p role="alert">{error} <button type="button" className="quiet" onClick={() => {
    setError(''); setRevision(value => value + 1);
  }}>重试</button></p>;
  if (content === undefined) return <p role="status">正在读取 SKILL.md…</p>;
  return <section className="studio-skill-document" aria-label="SKILL.md">
    <header><strong>SKILL.md</strong><div role="group" aria-label="文档显示方式">
      <button type="button" className="quiet" aria-pressed={!source} onClick={() => setSource(false)}>预览</button>
      <button type="button" className="quiet" aria-pressed={source} onClick={() => setSource(true)}>源码</button>
    </div></header>
    {source ? <pre className="studio-skill-source">{content}</pre>
      : <SkillMarkdown content={content} />}
  </section>;
}

export function SkillMarkdown({ content }: { content: string }) {
  return <div className="studio-skill-markdown"><MarkdownContent disallowedElements={['img']}
    components={{ a: ({ children }) => <span>{children}</span> }}>{content}</MarkdownContent></div>;
}
