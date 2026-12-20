import { useEffect, useRef, useState } from 'react';
import { MarkdownContent } from './MarkdownContent';
import { FieldSelect } from '../ui/FieldSelect';

type DocumentLibrary = {
  documents: { id: string; name: string }[];
  selectedId: string;
  read: (id: string) => Promise<string>;
};

function DocumentReader({ content, name, library }: { content: string; name: string; library?: DocumentLibrary }) {
  const [selected, setSelected] = useState({ id: library?.selectedId ?? '', content });
  const [status, setStatus] = useState('');
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);

  async function selectDocument(id: string) {
    if (!library) return;
    const currentRequest = ++request.current;
    setStatus('正在读取文档…');
    try {
      const nextContent = await library.read(id);
      if (currentRequest !== request.current) return;
      setSelected({ id, content: id === library.selectedId ? content : nextContent });
      setStatus('');
    } catch {
      if (currentRequest === request.current) setStatus('无法读取文档，请重试。');
    }
  }

  return <section className="markdown-document" aria-label={name}>
    {library && <div className="markdown-document-picker">
      <FieldSelect label="文档" value={selected.id} onChange={id => void selectDocument(id)}
        options={library.documents.map(document => ({ value: document.id, label: document.name }))} />
    </div>}
    {status && <p role="status">{status}</p>}
    <MarkdownContent>{selected.content}</MarkdownContent>
  </section>;
}

export function MarkdownDocument({ children, name = '文档.md', library }: {
  children?: string; name?: string; library?: DocumentLibrary;
}) {
  return children?.trim() || library
    ? <DocumentReader key={JSON.stringify([name, library?.selectedId, children])} content={children ?? ''} name={name} library={library} />
    : null;
}
