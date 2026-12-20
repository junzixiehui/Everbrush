import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from '../../../components/icons/Icon';
import { MarkdownContent } from '../../../components/markdown/MarkdownContent';
import { api } from '../../../infrastructure/http';

type Entry = { name: string; kind: 'directory' | 'file' };
type Listing = { entries: Entry[]; materials?: { category: string; entries: Entry[] }[] };
type Preview = { kind: 'image'; src: string } | { kind: 'markdown' | 'text'; content: string };
const categories = [{ id: 'memory', label: '项目记忆' }, { id: 'knowledge', label: '项目知识库' }, { id: 'skills', label: '项目技能' }];
export type FileCategory = 'directory' | 'knowledge' | 'skills';

function useProjectFile<T>(url: string) {
  const [result, setResult] = useState<{ data?: T; error?: string }>({});
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<T>(url, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult({ data }); })
      .catch(error => { if (!controller.signal.aborted) setResult({ error: error.message }); });
    return () => controller.abort();
  }, [url, revision]);
  return { ...result, retry: () => { setResult({}); setRevision(value => value + 1); } };
}

function FileStatus({ error, retry }: { error?: string; retry: () => void }) {
  return error ? <div className="project-file-status" role="alert">{error} <button type="button" className="quiet" onClick={retry}>重试</button></div>
    : <p className="project-file-status" role="status">读取中…</p>;
}

function pathUrl(endpoint: string, path: string, preview = false) {
  return endpoint + '?' + new URLSearchParams({ path, ...(preview ? { preview: '1' } : {}) });
}

function FileRows({ entries, endpoint, parent = '', selected, onSelect, query = '' }: {
  entries: Entry[]; endpoint: string; parent?: string; selected: string; onSelect: (path: string) => void; query?: string;
}) {
  if (!entries.length) return null;
  const matching = entries.filter(entry => entry.kind === 'directory' || entry.name.toLocaleLowerCase().includes(query));
  if (!matching.length) return null;
  return <ul className="project-file-rows">{matching.map(entry => {
    const path = parent ? parent + '/' + entry.name : entry.name;
    const label = entry.name.split('/').at(-1);
    return <li key={path}>{entry.kind === 'directory'
      ? <Folder label={label} title={path}><Directory endpoint={endpoint} path={path} selected={selected} onSelect={onSelect} query={query} /></Folder>
      : <button className="project-file-row" type="button" title={path} aria-pressed={selected === path}
          onClick={() => onSelect(path)}><span className="project-file-indent" /><span className="project-entry-icon file" aria-hidden="true" /><span>{label}</span></button>}</li>;
  })}</ul>;
}

function Folder({ label, title, children }: {
  label?: string; title?: string; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="project-file-row" title={title}>
      <span className="project-file-chevron" aria-hidden="true" /><span className="project-entry-icon folder" aria-hidden="true" /><span>{label}</span>
    </summary>
    {open && <div className="project-file-branch">{children}</div>}
  </details>;
}

function Directory({ endpoint, path, selected, onSelect, query }: { endpoint: string; path: string; selected: string; onSelect: (path: string) => void; query: string }) {
  const listing = useProjectFile<Listing>(pathUrl(endpoint, path));
  return listing.data ? <FileRows entries={listing.data.entries} endpoint={endpoint} parent={path} selected={selected} onSelect={onSelect} query={query} />
    : <FileStatus error={listing.error} retry={listing.retry} />;
}

export function ProjectFilePreview({ projectId, path }: { projectId: string; path: string }) {
  const endpoint = '/api/projects/' + encodeURIComponent(projectId) + '/files';
  const [mode, setMode] = useState<'source' | 'rich' | 'changes'>('rich');
  const preview = useProjectFile<Preview>(pathUrl(endpoint, path, true));
  if (!preview.data) return <FileStatus error={preview.error} retry={preview.retry} />;
  const file = preview.data;
  if (file.kind === 'image') return <img className="project-preview-image" alt={path.split('/').at(-1)} src={file.src} />;
  return <section aria-label="文件预览">
    <div className="project-file-view-bar"><span title={path}>{path}</span><div role="group" aria-label="文件视图">
      <button type="button" aria-pressed={mode === 'source'} onClick={() => setMode('source')}>源码</button>
      {file.kind === 'markdown' && <button type="button" aria-pressed={mode === 'rich'} onClick={() => setMode('rich')}>富文本</button>}
      <button type="button" aria-pressed={mode === 'changes'} onClick={() => setMode('changes')}>变更</button>
    </div></div>
    {mode === 'changes' ? <ProjectFileChanges endpoint={endpoint} path={path} content={file.content} />
      : mode === 'rich' && file.kind === 'markdown' ? <RichMarkdown content={file.content} />
      : <pre className="project-preview-text">{file.content}</pre>}
  </section>;
}

function ProjectFileChanges({ endpoint, path, content }: { endpoint: string; path: string; content: string }) {
  const result = useProjectFile<{ before?: string; message?: string }>(endpoint + '?' + new URLSearchParams({ path, diff: '1' }));
  if (!result.data) return <FileStatus error={result.error} retry={result.retry} />;
  return result.data.before === undefined ? <p className="project-file-status" role="status">{result.data.message}</p>
    : <div className="project-change-view" aria-label="Git 变更">
      <section><h3>Git HEAD</h3><pre className="project-preview-text">{result.data.before}</pre></section>
      <section><h3>当前文件</h3><pre className="project-preview-text">{content}</pre></section>
    </div>;
}

function RichMarkdown({ content }: { content: string }) {
    const frontMatter = content.match(/^\uFEFF?---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m);
    const metadata = frontMatter?.index === 0 ? frontMatter : null;
    return <div className="project-preview-markdown">
    <MarkdownContent components={{
      img: ({ alt }) => <span>{alt}</span>,
      a: ({ children }) => <span>{children}</span>,
    }}>{metadata ? content.slice(metadata[0].length) : content}</MarkdownContent>
    {metadata && <details className="project-preview-metadata"><summary>文档元数据</summary><pre>{metadata[1]}</pre></details>}
    </div>;
}

function moveFileFocus(event: KeyboardEvent<HTMLElement>) {
  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('.project-file-row')].filter(row => row.getClientRects().length);
  const active = document.activeElement;
  const index = rows.findIndex(row => row === active);
  if (index < 0) return;
  const row = rows[index];
  const folder = row.tagName === 'SUMMARY' ? row.closest('details') : null;
  event.preventDefault();
  if (event.key === 'Home') rows[0]?.focus();
  if (event.key === 'End') rows.at(-1)?.focus();
  if (event.key === 'ArrowUp') rows[index - 1]?.focus();
  if (event.key === 'ArrowDown') rows[index + 1]?.focus();
  if (event.key === 'ArrowRight' && folder) {
    if (!folder.open) folder.open = true;
    else folder.querySelector<HTMLElement>('div .project-file-row')?.focus();
  }
  if (event.key === 'ArrowLeft') {
    if (folder?.open) folder.open = false;
    else (folder?.parentElement ?? row.parentElement)?.closest('details')?.querySelector<HTMLElement>('summary')?.focus();
  }
}

export function ProjectFiles({ projectId, path, tab, selected, onSelect }: {
  projectId: string; path?: string | null; tab: FileCategory; selected: string; onSelect: (path: string) => void;
}) {
  const endpoint = '/api/projects/' + encodeURIComponent(projectId) + '/files';
  const listing = useProjectFile<Listing>(endpoint);
  const [search, setSearch] = useState('');
  const query = search.trim().toLocaleLowerCase();
  if (!path) return <p className="project-file-status">此项目尚未登记本地目录。</p>;
  if (!listing.data) return <FileStatus error={listing.error} retry={listing.retry} />;
  return <div onKeyDown={moveFileFocus}>
    <div className="project-file-location"><span title={path}>{path}</span>
      <button className="ui-icon-action" type="button" aria-label="刷新项目文件" title="刷新项目文件" onClick={listing.retry}><Icon name="refresh" /></button>
    </div>
    <input className="project-file-search" type="search" aria-label="筛选已展开目录的文件" placeholder="搜索当前目录" value={search}
      onChange={event => setSearch(event.target.value)} />
    {tab === 'directory' ? <FileRows entries={listing.data.entries} endpoint={endpoint} selected={selected} onSelect={onSelect} query={query} />
      : categories.filter(category => tab === 'skills' ? category.id === 'skills' : category.id !== 'skills').map(category => {
        const entries = listing.data?.materials?.find(material => material.category === category.id)?.entries ?? [];
        return <div key={category.id} className="project-file-category">
          {tab === 'knowledge' && <h4>{category.label}</h4>}
          {entries.length ? <FileRows entries={entries} endpoint={endpoint} selected={selected} onSelect={onSelect} query={query} />
            : null}
        </div>;
      })}
  </div>;
}
