import { createContext, useContext, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { GoalConversation } from './GoalConversation';
import { GoalAssessment } from './GoalAssessment';
import { GoalPanoramaDialog } from './GoalPanorama';
import { createPortal } from 'react-dom';
import { GoalAction } from './GoalAction';
import * as Dialog from '@radix-ui/react-dialog';
import { goalStatus, type GoalDetail, type RunCommand } from './types';
import { Icon } from '../../components/icons/Icon';

export const GoalControlsHost = createContext<{
  container: HTMLElement | null;
  reveal: () => void;
  options: ReactNode;
  historyTab: RefObject<HTMLButtonElement | null>;
  locked: boolean;
} | null>(null);

export function GoalOptions({ children, locked, trigger }: {
  children: ReactNode; locked: boolean; trigger?: Ref<HTMLButtonElement>;
}) {
  return <Menu.Root>
    <Menu.Trigger ref={trigger} className="goal-action" title="更多操作" aria-label="更多操作" disabled={locked}>•••</Menu.Trigger>
    <Menu.Portal><Menu.Content className="goal-options" align="end" sideOffset={6}>
      {children}
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}

export function GoalLifecycle({ detail, run, busy, copy, error }: { detail: GoalDetail; run: RunCommand; busy: boolean; copy: () => void; error:string }) {
  const [terminateOpen, setTerminateOpen] = useState(false);
  const [terminateError, setTerminateError] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { goal } = detail;
  const status = goalStatus(goal);
  const active = status === 'active';
  const lifecycleAvailable = goal.lifecycle_status !== undefined;
  const canTerminate = lifecycleAvailable && ['active', 'paused', 'awaiting_acceptance'].includes(status);

  const host = useContext(GoalControlsHost);
  if (host && !host.container) return null;
  const controls = <div className="goal-heading-actions goal-controls">
    {host && <GoalPanoramaDialog id={goal.id} detail={detail} run={run} busy={busy} error={error} />}
    {active && detail.progression && <GoalConversation detail={detail} run={run} busy={busy} error={error} />}
    {!host && active && !detail.progression && <GoalAssessment detail={detail} run={run} busy={busy} error={error} />}
    <GoalAction icon="copy" onClick={copy}>复制目标链接</GoalAction>
    {(host || canTerminate) && <GoalOptions locked={busy || !!host?.locked} trigger={trigger}>
      {host?.options}
      {lifecycleAvailable && active && <Menu.Item onSelect={() => void run('pause')}><Icon name="pause" />暂停目标</Menu.Item>}
      {status === 'paused' && <Menu.Item onSelect={() => void run('resume')}><Icon name="play" />恢复目标</Menu.Item>}
      {canTerminate && <Menu.Item className="goal-terminate" onSelect={() => setTerminateOpen(true)}><Icon name="close" />终止目标</Menu.Item>}
    </GoalOptions>}
    {canTerminate && <Dialog.Root open={terminateOpen} onOpenChange={open => {
      if (!busy) { setTerminateOpen(open); setTerminateError(false); }
    }}>
      <Dialog.Portal><Dialog.Overlay className="evidence-overlay" /><Dialog.Content className="command-dialog" onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }}>
        <Dialog.Title>终止目标</Dialog.Title>
        <Dialog.Description>终止后无法恢复目标。目标历史仍可查看，已承接事项继续按原状态管理。</Dialog.Description>
        <form className="goal-edit" onSubmit={async event => {
          event.preventDefault();
          setTerminateError(false);
          const reason = new FormData(event.currentTarget).get('reason');
          if (await run('terminate', { reason })) setTerminateOpen(false);
          else setTerminateError(true);
        }}>
          <label>终止原因<textarea name="reason" required maxLength={500} /></label>
          {terminateError && <p role="alert">终止未生效，请返回目标核对当前状态。</p>}
          <div className="actions"><Dialog.Close title="取消" aria-label="取消" type="button" disabled={busy}><Icon name="close" /></Dialog.Close>
            <GoalAction icon="check" type="submit" disabled={busy}>确认终止</GoalAction></div>
        </form>
      </Dialog.Content></Dialog.Portal>
    </Dialog.Root>}
  </div>;
  return host?.container ? createPortal(controls,host.container) : controls;
}
