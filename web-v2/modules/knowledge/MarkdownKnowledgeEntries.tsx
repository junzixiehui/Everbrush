import { FieldSelect } from '../../components/ui/FieldSelect';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { useEffect, useState } from 'react';
import { api } from '../../infrastructure/http';

type Entry = {
  id: string;
  title: string;
  content: string;
  type: string;
  level: string;
  lifecycle: string;
  domain: string;
  source: string;
  sourceVersion: string;
  currentSourceVersion: string | null;
  version: string;
};

const filters = [
  { key: 'type', label: '知识性质', options: ['事实', '原理', '方法', '规范', '决策', '验收', '案例', '经验'] },
  { key: 'level', label: '作用范围', options: ['L1', 'L2', 'L3', 'L4'] },
  { key: 'lifecycle', label: '生命周期', options: ['素材', '候选', '已验证可复用', '被替代', '归档'] },
];

export function MarkdownKnowledgeEntries({ projectId }: { projectId?: string }) {
  const [selection, setSelection] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ url: string; entries: Entry[] | null }>();
  const base = projectId ? '/api/projects/' + encodeURIComponent(projectId) : '/api/personal';
  const url = base + '/knowledge-entries?' + new URLSearchParams(selection);
  useEffect(() => {
    const controller = new AbortController();
    api<Entry[]>(url, { signal: controller.signal }).then(entries => {
      if (!controller.signal.aborted) setResult({ url, entries });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ url, entries: null });
    });
    return () => controller.abort();
  }, [url]);
  const entries = result?.url === url ? result.entries : undefined;
  return <section>
    <h4>Markdown 知识条目</h4>
    <div className="knowledge-filters">{filters.map(({ key, label, options }) => <FieldSelect key={key} label={label} value={selection[key] ?? ''}
      onChange={value => setSelection({ ...selection, [key]: value })}
      options={[{ value: '', label: '全部' }, ...options.map(value => ({ value, label: value }))]} />)}</div>
    {entries === null ? <p role="alert">无法读取 Markdown 知识条目。</p> :
      entries === undefined ? <p role="status">正在读取条目…</p> :
        entries.map(entry => <details key={entry.id}>
          <summary>{entry.title}</summary>
          <p>{entry.domain} · {entry.type} · {entry.level} · {entry.lifecycle}</p>
          <MarkdownContent>{entry.content}</MarkdownContent>
          <p>条目版本 <code>{entry.version.slice(0, 12)}</code></p>
          <p>来源 <code>{entry.source}</code></p>
          <p>来源版本 <code>{entry.sourceVersion.slice(0, 12)}</code> · {
            entry.currentSourceVersion === entry.sourceVersion ? '与当前来源一致' :
              entry.currentSourceVersion ? '来源已更新，当前版本 ' + entry.currentSourceVersion.slice(0, 12) : '来源当前不可读'
          }</p>
        </details>)}
  </section>;
}
