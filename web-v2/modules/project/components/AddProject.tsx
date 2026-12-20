import { useContext, useRef, useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { api } from '../../../infrastructure/http';
import { RefreshWorkspace } from '../../work-item/Commands';

export function AddProject({ onAdded }: { onAdded: (id: string, trigger: HTMLButtonElement) => void }) {
  const refresh = useContext(RefreshWorkspace);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'existing' | 'new'>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pathInput = useRef<HTMLInputElement>(null);
  const firstAction = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  async function pickFolder() {
    setBusy(true);
    setError('');
    try {
      const { location } = await api<{ location: string }>('/api/commands/choose-project-directory', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      const input = pathInput.current;
      if (!location || !input) return;
      const path = location.replace(/\/$/, '') || '/';
      const name = input.form?.elements.namedItem('name');
      if (name instanceof HTMLInputElement && (!name.value || name.value === input.value.split('/').pop())) {
        name.value = path.split('/').pop() || '';
      }
      input.value = path;
    } catch (failure) {
      setError((failure as Error).message || '请手动输入目录路径。');
    } finally { setBusy(false); }
  }

  function choose(next: typeof mode) {
    setMode(next);
    setError('');
    requestAnimationFrame(() => (next ? pathInput.current : firstAction.current)?.focus());
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const result = await api<{ id: string }>('/api/commands/add-project-folder', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: fields.get('path'), name: fields.get('name'), purpose: fields.get('purpose'), createFolder: mode === 'new' }),
      });
      setOpen(false);
      refresh();
      if (trigger.current) onAdded(result.id, trigger.current);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <Dialog.Root open={open} onOpenChange={next => { if (!busy) { setOpen(next); setMode(undefined); setError(''); } }}>
    <Dialog.Trigger ref={trigger} className="project-icon-button project-row-action" aria-label="新增项目" title="新增项目">＋</Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className="evidence-overlay" /><Dialog.Content className="command-dialog add-project-dialog">
      <Dialog.Title>{mode === 'existing' ? '打开本地文件夹' : mode === 'new' ? '创建新项目' : '新增项目'}</Dialog.Title>
      <Dialog.Description>{mode === 'existing' ? '将已有文件夹登记为项目。' : mode === 'new'
        ? '指定一个新文件夹作为项目目录。' : '选择项目的本地来源。'}</Dialog.Description>
      {mode ? <form onSubmit={submit}>
        {mode === 'existing' && <button type="button" className="quiet" disabled={busy} onClick={pickFolder}>选择本地文件夹…</button>}
        <label>{mode === 'new' ? '新文件夹的绝对路径' : '本地文件夹的绝对路径'}
          <input ref={pathInput} name="path" placeholder={mode === 'new' ? '项目目录的绝对路径' : '父目录的绝对路径/existing-project'}
            spellCheck={false} autoComplete="off" required maxLength={4096} disabled={busy} /></label>
        <label>项目名称<input name="name" required maxLength={80} disabled={busy} /></label>
        <label>项目描述 <small>选填</small><textarea name="purpose" rows={2} maxLength={1000} disabled={busy} /></label>
        {error && <p className="add-project-error" role="alert">{error}</p>}
        <footer className="add-project-footer"><button type="button" className="quiet" disabled={busy} onClick={() => choose(undefined)}>返回</button>
          <button className="button" disabled={busy}>{busy ? '正在添加…' : mode === 'new' ? '创建项目' : '添加项目'}</button></footer>
      </form> : <div className="add-project-options" onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        [...event.currentTarget.querySelectorAll('button')].find(button => button !== document.activeElement)?.focus();
      }}>
        <button type="button" ref={firstAction} onClick={() => choose('existing')}>
          <span className="project-entry-icon folder" aria-hidden="true" /><span><strong>打开本地文件夹</strong><small>添加已有项目，直接浏览文件</small></span><span aria-hidden="true">›</span>
        </button>
        <button type="button" onClick={() => choose('new')}>
          <span className="add-project-plus" aria-hidden="true">+</span><span><strong>创建新项目</strong><small>新建文件夹并登记为项目</small></span><span aria-hidden="true">›</span>
        </button>
      </div>}
      <Dialog.Close className="quiet project-icon-button add-project-close" aria-label="取消新增项目" disabled={busy}>×</Dialog.Close>
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
