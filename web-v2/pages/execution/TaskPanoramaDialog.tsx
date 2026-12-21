import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Icon } from '../../components/icons/Icon';
import { ExecutionPanoramaContent } from './ExecutionPanoramaContent';
import { useExecutionView } from './useExecutionPanorama';

export function TaskPanoramaDialog({ inputId, title }: { inputId: string; title: string }) {
  const [open, setOpen] = useState(false);
  const { value, error, refresh } = useExecutionView(open ? inputId : undefined);
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger className="quiet">执行全景</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="queue-shade" />
      <Dialog.Content className="queue-panorama" aria-describedby={undefined}>
        <header><div><Dialog.Title>执行全景</Dialog.Title><p>{title}</p></div>
          <Dialog.Close className="ui-icon-action" title="关闭全景任务" aria-label="关闭全景任务"><Icon name="close" /></Dialog.Close>
        </header>
        <div className="task-panorama-body" data-detail-scroll>
          {error && <p role="alert">{error} <button className="quiet" onClick={refresh}>重新读取</button></p>}
          {value ? <ExecutionPanoramaContent locateInCanvas view={value} refresh={refresh} /> : !error && <p role="status">正在读取全景任务…</p>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
