import * as Dialog from '@radix-ui/react-dialog';
import { OrcaRoom } from './OrcaRoom';

export function OrcaDialog({ topic, projectId }: { topic?: string; projectId?: string }) {
  return (
    <Dialog.Root>
      <Dialog.Trigger title="项目对话" aria-label="项目对话" className="orca-trigger">
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          aria-hidden="true"
        >
          <path d="M4 4h16v13H9l-5 4zM8 9h8m-8 4h5" />
        </svg>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="orca-overlay" />
        <Dialog.Content className="orca-dialog" aria-describedby={undefined}>
          <div>
            <Dialog.Title>{topic || '项目对话'}</Dialog.Title>
            <Dialog.Close title="关闭对话" aria-label="关闭对话">
              ×
            </Dialog.Close>
          </div>
          <OrcaRoom topic={topic} projectId={projectId} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
