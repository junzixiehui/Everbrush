import { useId, useState, useSyncExternalStore, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Icon } from '../icons/Icon';

const drawerQuery = '(max-width: 960px)';

function subscribeToWidth(onChange: () => void) {
  const viewport = matchMedia(drawerQuery);
  viewport.addEventListener('change', onChange);
  return () => viewport.removeEventListener('change', onChange);
}

function isNarrow() {
  return matchMedia(drawerQuery).matches;
}

export function SpaceDetailsPanel({ title, header, actions, panel, children, expanded, onExpandedChange, openDrawer, fixed = false, hideTrigger = false }: {
  title: string; header: ReactNode; actions: ReactNode; panel: ReactNode; children: ReactNode;
  expanded: boolean; onExpandedChange: (expanded: boolean) => void; openDrawer: boolean; fixed?: boolean; hideTrigger?: boolean;
}) {
  const narrow = useSyncExternalStore(subscribeToWidth, isNarrow);
  const [drawerOpen, setDrawerOpen] = useState(openDrawer);
  const panelId = useId();
  return <Dialog.Root open={narrow && drawerOpen} onOpenChange={setDrawerOpen}>
    <header className="space-detail-header"><div className="space-detail-title">{header}</div>
      <div className="actions space-detail-actions">{actions}{!fixed && !hideTrigger && (narrow
        ? <Dialog.Trigger className="ui-icon-action" title={'展开'+title} aria-label={'展开'+title}><Icon name="expand" /></Dialog.Trigger>
        : <button type="button" className="ui-icon-action" title={(expanded ? '收起' : '展开')+title} aria-label={(expanded ? '收起' : '展开')+title} aria-expanded={expanded} aria-controls={panelId}
          onClick={() => onExpandedChange(!expanded)}><Icon name={expanded ? 'collapse' : 'expand'} /></button>)}</div>
    </header>
    <div className={`space-detail-body${!narrow && expanded ? ' with-side-panel' : ''}`}>
      <div className="space-overview">{children}</div>
      {(!narrow || fixed) && <aside id={panelId} aria-label={title} hidden={!expanded} className="space-side-panel">
        <h3>{title}</h3>{expanded && panel}
      </aside>}
    </div>
    {narrow && !fixed && <Dialog.Portal><Dialog.Overlay className="evidence-overlay" />
      <Dialog.Content className="space-drawer" aria-describedby={undefined}>
        <header><Dialog.Title>{title}</Dialog.Title><Dialog.Close className="ui-icon-action" title="关闭详情" aria-label="关闭详情"><Icon name="close" /></Dialog.Close></header>
        <div className="space-side-panel">{panel}</div>
      </Dialog.Content>
    </Dialog.Portal>}
  </Dialog.Root>;
}
