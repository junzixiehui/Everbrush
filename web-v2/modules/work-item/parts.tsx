import { useEffect, useRef, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Link } from 'react-router';
import { Icon } from '../../components/icons/Icon';
import type { CaseSummary } from '../../../shared/contracts';
import type { WorkSignal } from '../../../shared/overview';

import { displayTime } from '../../shared/utils/displayTime';

const signalTitleLimit = 30;
const signalCharacters = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
export function signalRequest(signal: WorkSignal) {
  const content = signal.payload.content?.trim() ?? '';
  if (!content.startsWith('{')) return content;
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed && typeof parsed === 'object' && 'content' in parsed && typeof parsed.content === 'string') {
      return parsed.content.trim();
    }
  } catch {
    return content;
  }
  return content;
}
export function signalTitle(signal: WorkSignal, maxVisibleCharacters?: number) {
  const request = signal.title || signalRequest(signal).replace(/\s+/g, ' ') || signal.source_name;
  let title = '';
  let count = 0;
  let lastSegmentStart = 0;
  for (const { segment } of signalCharacters.segment(request)) {
    if (count === (maxVisibleCharacters ?? signalTitleLimit)) {
      return maxVisibleCharacters === undefined ? title + '…' : title.slice(0, lastSegmentStart) + '…';
    }
    lastSegmentStart = title.length;
    title += segment;
    count += 1;
  }
  return title;
}
export const runUrl = (id: string, tab = 'flow') => '/runs?' + new URLSearchParams({ case: id, tab });
export const signalUrl = (id: string) => '/signals?' + new URLSearchParams({ signal: id });
export const summary = (work?: CaseSummary) => work?.result_json ? JSON.parse(work.result_json).summary as string : work?.error || '';
export const workLabel = (work: CaseSummary) => ({
  awaiting_acceptance: '待验收', active: '进行中', pending: '待执行', completed: '已完成', cancelled: '已废弃'
}[work.work_status] || work.work_status);
export const receivedTime = (signal: WorkSignal) => displayTime(signal.received_at);

export function Unavailable({ children, className = 'quiet', title = '真实运行暂未接通', label }: {
  children: ReactNode; className?: string; title?: string; label?: string;
}) {
  return <button type="button" className={className} disabled title={title} aria-label={label}>{children}</button>;
}
export function InfoDialog({ trigger, title, children, className = 'quiet', wide = false }: {
  trigger: ReactNode; title: string; children: ReactNode; className?: string; wide?: boolean;
}) {
  return <Dialog.Root><Dialog.Trigger className={className}>{trigger}</Dialog.Trigger><Dialog.Portal>
    <Dialog.Overlay className="evidence-overlay" /><Dialog.Content className={wide ? "evidence-dialog" : "evidence-dialog info-dialog"} aria-describedby={undefined}>
      <Dialog.Title>{title}</Dialog.Title>{children}<Dialog.Close className="document-close" aria-label="关闭">×</Dialog.Close>
    </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
export function SearchHeader({ home = false, query, onQuery, actions }: { home?: boolean; query: string; onQuery?: (value: string) => void; actions?: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (home) return;
    const focus = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); input.current?.focus(); }
    };
    window.addEventListener('keydown', focus);
    return () => window.removeEventListener('keydown', focus);
  }, [home]);
  if (home) return <header className="page-header now-header"><h1>此刻</h1>{actions}</header>;
  return <header className={`page-header signal-header ${home ? 'now-header' : ''}`}><h1>{home ? '此刻' : '信号'}</h1>
    <div className="signal-header-tools"><form id="signal-search" onSubmit={event => {
      event.preventDefault();
    }}><Icon name="search" /><input ref={input} aria-label="搜索信号、工作或空间" placeholder="搜索信号、工作或空间…"
      value={query} onChange={event => onQuery?.(event.target.value)} /><kbd>⌘ K</kbd></form>
      <Link to="/panorama" aria-label="查看待处理信号" className="signal-bell"><Icon name="bell" /></Link>
      {actions}
    </div></header>;
}
