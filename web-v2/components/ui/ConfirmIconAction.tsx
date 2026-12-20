import { useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Icon } from '../icons/Icon';

export function ConfirmIconAction({ label, title, subject, description, icon = 'trash', disabled, onConfirm }: {
  label: string; title: string; subject: string; description: string; icon?: string;
  disabled?: boolean; onConfirm: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cancel = useRef<HTMLButtonElement>(null);

  async function confirm() {
    setBusy(true);
    setError('');
    try {
      await onConfirm();
      setOpen(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '操作未完成，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return <Dialog.Root open={open} onOpenChange={next => {
    if (!busy) { setOpen(next); setError(''); }
  }}>
    <Dialog.Trigger className="ui-icon-action card-remove-action" type="button" disabled={disabled}
      title={title} aria-label={label}><Icon name={icon} /></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="evidence-overlay card-confirm-overlay" />
      <Dialog.Content className="command-dialog card-confirm-dialog" onOpenAutoFocus={event => {
        event.preventDefault();
        cancel.current?.focus();
      }}>
        <Dialog.Title>{title}</Dialog.Title>
        <p className="card-confirm-subject">{subject}</p>
        <Dialog.Description>{description}</Dialog.Description>
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <Dialog.Close type="button" ref={cancel} className="quiet" disabled={busy}>取消</Dialog.Close>
          <button type="button" className="button danger-action" disabled={busy} onClick={() => void confirm()}>
            {busy ? '正在处理…' : title}
          </button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
