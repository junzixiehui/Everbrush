import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { api } from '../../../infrastructure/http';

export function DeleteConfiguration({ kind, id, name, onDeleted, open: controlledOpen, onOpenChange }: {
  kind: string; id: string; name: string; onDeleted: () => void; open?: boolean; onOpenChange?: (open: boolean) => void;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function remove() {
    setBusy(true);
    setError('');
    try {
      await api('/api/commands/delete-configuration', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, id }),
      });
      setOpen(false);
      onDeleted();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <Dialog.Root open={open} onOpenChange={next => { if (!busy) { setOpen(next); setError(''); } }}>
    {controlledOpen === undefined && <Dialog.Trigger className="quiet">{kind === 'project' ? '删除项目' : '删除'}</Dialog.Trigger>}
    <Dialog.Portal><Dialog.Overlay className="evidence-overlay" /><Dialog.Content className="command-dialog">
      <Dialog.Title>删除 {name}</Dialog.Title>
      <Dialog.Description>{kind === 'employee'
        ? '只可删除没有项目、工作流或事项等关联的数字员工。已有配置和历史的员工将受到保护。'
        : '这一操作会永久删除所选对象、它的所有版本，以及依赖它的配置、事项和历史记录。'}</Dialog.Description>
      {error && <p role="alert">{error}</p>}
      <div className="actions"><Dialog.Close className="quiet" disabled={busy}>取消</Dialog.Close>
        <button className="button danger-action" disabled={busy} onClick={remove}>{busy ? '正在删除…' : '确认删除'}</button></div>
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
