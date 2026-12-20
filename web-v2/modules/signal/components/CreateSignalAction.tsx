import { useRef, useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type { SignalSource } from '../../../../shared/signal-configuration';
import { FieldSelect } from '../../../components/ui/FieldSelect';
import { receiveSignal, SignalRequestError, type ManualInput } from '../api/api';
import { Link } from 'react-router';
import { OrcaComposer } from '../../../components/ui/OrcaComposer';

type RecentSignal = { id: string; title: string; content: string };
const recentSignalsKey = 'ai-work-os.manual-signals.recent';
const recentLimit = 3;

function readRecentSignals(): RecentSignal[] | undefined {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(recentSignalsKey) ?? '[]');
    return Array.isArray(stored)
      ? stored.filter(item => item && typeof item.id === 'string' && typeof item.title === 'string'
        && typeof item.content === 'string' && item.content.trim()).slice(0, recentLimit)
      : [];
  } catch { return undefined; }
}

export function CreateSignalAction({ sources, onCreated }: { sources: SignalSource[]; onCreated: (id: string, trigger: HTMLButtonElement) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const requestId = useRef('');
  const submitting = useRef(false);
  const pending = useRef<ManualInput | null>(null);
  const available = sources.filter(source => source.status === 'enabled' && source.receiveMode === 'manual');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [recent, setRecent] = useState<RecentSignal[]>(() => readRecentSignals() ?? []);

  const links = Array.from(new Set((title+'\n'+content).match(/https:\/\/[^\s<>【】（），。！？；、」』"']+/g) ?? []));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const trimmedTitle = title.trim(), trimmedContent = content.trim();
    if (!trimmedContent) { setError('请填写信号内容。'); return; }
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const fields = new FormData(event.currentTarget);
      const mode=String(fields.get('mode') || 'save');
      pending.current ??= { sourceId: String(fields.get('sourceId') ?? ''), submissionKey: requestId.current,
        ...(mode==='save'?{}:{autoAssess:true}), ...(links.includes(mode)?{evidenceUrl:mode}:{}),
        text: trimmedTitle ? trimmedTitle + '\n\n' + trimmedContent : trimmedContent };
      const result = await receiveSignal(pending.current);
      pending.current = null;
      const history = [{ id: result.signalId, title: trimmedTitle, content: trimmedContent },
        ...(readRecentSignals() ?? recent).filter(item => item.id !== result.signalId)].slice(0, recentLimit);
      setRecent(history);
      try { localStorage.setItem(recentSignalsKey, JSON.stringify(history)); } catch { /* 当前页面仍可复用本次输入。 */ }
      setOpen(false);
      if (trigger.current) onCreated(result.signalId, trigger.current);
    } catch (failure) {
      const known = failure instanceof SignalRequestError && failure.status < 500 && failure.code !== 'SUBMISSION_CONFLICT';
      if (known) pending.current = null;
      setError((failure instanceof Error ? failure.message : '接收结果暂未确认。') + (known ? '' : ' 原输入和提交标识已保留，请用原提交重试。'));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <Dialog.Root open={open} onOpenChange={value => {
    if (submitting.current) return;
    if (value && !pending.current) { requestId.current = crypto.randomUUID(); setError(''); setTitle(''); setContent(''); }
    setOpen(value);
  }}>
    <Dialog.Trigger ref={trigger} className="ui-icon-action add-signal" title="新增信号" aria-label="新增信号">＋</Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className="evidence-overlay" />
      <Dialog.Content className="command-dialog create-signal-dialog" onOpenAutoFocus={event=>{
        const input=form.current?.querySelector('textarea');
        if(input&&!input.disabled){event.preventDefault();input.focus()}
      }}>
        <Dialog.Title>新增信号</Dialog.Title>
        <Dialog.Description>先保存信号和接收回执，是否形成工作由后续研判决定。</Dialog.Description>
        {!available.length && !pending.current ? <><p>尚无已启用的人工来源。请先在信号接入中配置。</p><Link to="/settings/signal-ingestion">配置信号接入</Link><Dialog.Close className="quiet">关闭</Dialog.Close></> : <form ref={form} onSubmit={submit}>
          <FieldSelect name="sourceId" label="信号来源" required disabled={busy || !!pending.current}
            defaultValue={pending.current?.sourceId} options={available.map(source => ({ value: source.id, label: source.name }))} />
          <details open={!!title||undefined}><summary>标题（选填）</summary><input name="title" aria-label="信号标题" maxLength={120} value={title} onChange={event => setTitle(event.target.value)} disabled={busy || !!pending.current} /></details>
          <FieldSelect name="mode" label="处理方式" key={JSON.stringify(links)}
            disabled={busy || !!pending.current} defaultValue={pending.current?.evidenceUrl ?? (pending.current?.autoAssess?'text':'save')}
            options={[{value:'save',label:'仅保存信号'},{value:'text',label:'只研判正文并分流'},
              ...links.map(value=>({value,label:'只读原件并研判 · '+value}))]} />
          {recent.length > 0 && <details className="create-signal-recent" aria-label="最近发送">
            <summary>最近发送</summary>
            <ul>{recent.map(item => <li key={item.id}><button type="button" className="quiet" disabled={busy || !!pending.current}
              title={item.title || item.content.slice(0, 120)} onClick={() => {
                setTitle(item.title);
                setContent(item.content);
                setError('');
              }}>{item.title || item.content.slice(0, 120)}</button></li>)}</ul>
          </details>}
          {error && <p role="alert">{error}</p>}
          <OrcaComposer label="信号内容" value={content} change={setContent} max={10000} disabled={busy||!!pending.current}
            placeholder="写下需要处理的事项、上下文或相关链接" action="提交信号" context="发送信号" send={()=>form.current?.requestSubmit()}/>
          <div className="actions">
            <Dialog.Close type="button" className="quiet" disabled={busy}>取消</Dialog.Close>
            {pending.current&&<button type="submit" className="button" disabled={busy}>{busy ? '正在提交…' : '用原提交重试'}</button>}
          </div>
        </form>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
