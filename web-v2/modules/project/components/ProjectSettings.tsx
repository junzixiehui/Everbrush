import { useContext, useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { Icon } from '../../../components/icons/Icon';
import { api } from '../../../infrastructure/http';
import { DeleteConfiguration } from '../../settings/components/DeleteConfiguration';
import { RefreshWorkspace } from '../../work-item/Commands';

export function ProjectSettings({ id, name, purpose, onDeleted }: { id: string; name: string; purpose: string; onDeleted: () => void }) {
  const refresh = useContext(RefreshWorkspace);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await api('/api/commands/rename-project', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, name: fields.get('name'), purpose: fields.get('purpose') }),
      });
      setOpen(false);
      refresh();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <><Dropdown.Root>
    <Dropdown.Trigger className="project-icon-button project-row-action" aria-label={name + '的项目操作'} title="项目操作">⋯</Dropdown.Trigger>
    <Dropdown.Portal><Dropdown.Content className="project-operation-menu" align="end" sideOffset={5}>
      <Dropdown.Item onSelect={() => setOpen(true)}><Icon name="settings" />项目设置</Dropdown.Item>
      <Dropdown.Separator />
      <Dropdown.Item className="project-remove-item" onSelect={() => setDeleting(true)}><Icon name="trash" />删除项目</Dropdown.Item>
    </Dropdown.Content></Dropdown.Portal>
  </Dropdown.Root><Dialog.Root open={open} onOpenChange={next => { if (!busy) { setOpen(next); setError(''); } }}>
    <Dialog.Portal><Dialog.Overlay className="evidence-overlay" /><Dialog.Content className="command-dialog" aria-describedby={undefined}>
      <Dialog.Title>项目设置</Dialog.Title><form onSubmit={save}>
        <label>项目名称<input name="name" defaultValue={name} required maxLength={80} /></label>
        <label>项目描述<textarea name="purpose" defaultValue={purpose} maxLength={1000} /></label>
        {error && <p role="alert">{error}</p>}
        <div className="actions"><button className="button" disabled={busy}>{busy ? '保存中…' : '保存修改'}</button>
          <Dialog.Close className="quiet" disabled={busy}>取消</Dialog.Close></div>
      </form>
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root><DeleteConfiguration kind="project" id={id} name={name} open={deleting} onOpenChange={setDeleting} onDeleted={() => { onDeleted(); refresh(); }} /></>;
}
