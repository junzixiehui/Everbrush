import { useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type { SkillMapCatalog, SkillMapEntry } from '../../../../shared/skill-map';
import { api } from '../../../infrastructure/http';

export type SkillUninstallResult = { kind: 'directory' | 'link'; catalog: SkillMapCatalog | null };

export function SkillUninstallDialog({ item, onClose, onRestoreFocus, onRemoved }: {
  item: SkillMapEntry; onClose: () => void; onRestoreFocus: () => void; onRemoved: (result: SkillUninstallResult) => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function uninstall() {
    setBusy(true);
    setError('');
    try {
      const result = await api<SkillUninstallResult>('/api/commands/skill-map/' + item.id + '/uninstall', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: item.path, confirmed: true }),
      });
      onRemoved(result);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '卸载失败，请重试。');
    } finally {
      setBusy(false);
    }
  }
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="evidence-overlay" />
      <Dialog.Content className="command-dialog skill-uninstall-dialog" onOpenAutoFocus={event => {
        event.preventDefault();
        cancel.current?.focus();
      }} onCloseAutoFocus={event => {
        event.preventDefault();
        onRestoreFocus();
      }}>
        <Dialog.Title>卸载 {item.displayName}</Dialog.Title>
        <Dialog.Description>永久删除下方本地安装。如果该入口是符号链接，会删除链接本身。同名安装仍可能出现在地图上。</Dialog.Description>
        <code>{item.path.slice(0, item.path.lastIndexOf('/'))}</code>
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <Dialog.Close className="quiet" ref={cancel} disabled={busy}>取消</Dialog.Close>
          <button type="button" className="button danger-action" disabled={busy} onClick={() => void uninstall()}>
            {busy ? '正在删除…' : '永久删除'}
          </button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
