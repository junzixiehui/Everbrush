import { useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useNarrowDetail } from '../../hooks/useNarrowDetail';
import { Icon } from '../../icons/Icon';
import { arrange, type PanoramaGraph, type PanoramaNode } from './graph';
import { PanoramaCanvas } from './PanoramaCanvas';
import './panorama.css';

export type { PanoramaNode, PanoramaEdge, PanoramaGraph } from './graph';
export type PanoramaHandle = {
  /** No id returns to following the current step after a business action. */
  locate: (id?: string) => void;
};

interface PanoramaProps<T extends PanoramaNode> {
  ref?: Ref<PanoramaHandle>;
  graph: PanoramaGraph<T>;
  currentIds: string[];
  initialId?: string;
  canvasLabel: string;
  locateInCanvas?: boolean;
  onRefresh: () => void;
  renderDetails?: (node: T) => ReactNode;
  drawer?: { label: string; available?: (node: T) => boolean; render: (node: T) => ReactNode };
  detailFooter?: ReactNode;
}

function DetailHeading({ node }: { node: PanoramaNode }) {
  return <>
    <div className="panorama-explanation-head">
      <span>{node.kind}</span>
      <span className="pn-badge" data-state={node.status}>{node.statusLabel}</span>
    </div>
    <h2>{node.title}</h2>
    {node.summary && <p>{node.summary}</p>}
    {(node.owner || node.next) && <dl className="panorama-responsibilities">
      {node.owner && <div><dt>负责人</dt><dd>{node.owner}</dd></div>}
      {node.next && <div><dt>下一步</dt><dd>{node.next}</dd></div>}
    </dl>}
  </>;
}

type DetailsProps<T extends PanoramaNode> = Pick<PanoramaProps<T>, 'renderDetails' | 'detailFooter' | 'drawer'> & {
  node: T;
  index: number; count: number;
  navigation: ReturnType<typeof useNarrowDetail>;
  expanded: boolean;
  onExpandedChange: (open: boolean) => void;
  origin: React.RefObject<HTMLElement | null>;
};

function PanoramaDetails<T extends PanoramaNode>({ node, index, count, navigation,
  drawer, expanded, onExpandedChange, origin, renderDetails, detailFooter }: DetailsProps<T>) {
  const { detail, back } = navigation;
  return <aside ref={detail} tabIndex={-1}
    className="panorama-explanation" aria-label="当前步骤说明">
    {back}
    <DetailHeading node={node} />
    {renderDetails?.(node)}
    {drawer && <Dialog.Root open={expanded} onOpenChange={onExpandedChange}>
      <Dialog.Trigger className="panorama-details-button" onClick={() => { origin.current = null; }}>{drawer.label}</Dialog.Trigger>
      <Dialog.Portal><Dialog.Overlay className="panorama-drawer-overlay" />
        <Dialog.Content className="panorama-drawer" aria-describedby={undefined} onCloseAutoFocus={event => {
          if (origin.current?.isConnected) {
            event.preventDefault();
            origin.current.focus({ preventScroll: true });
          }
        }}>
          <header><div><span>{node.kind} · {index + 1} / {count}</span><Dialog.Title>{node.title}</Dialog.Title></div>
            <Dialog.Close className="quiet" aria-label="关闭节点详情">×</Dialog.Close></header>
          {drawer.render(node)}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>}
    {detailFooter}
  </aside>;
}

/** Key by the business record, not its polling revision. Browsing never executes a command. */
export function Panorama<T extends PanoramaNode>({
  ref, graph, currentIds, initialId, canvasLabel, locateInCanvas, onRefresh, renderDetails, drawer, detailFooter,
}: PanoramaProps<T>) {
  const layout = useMemo(() => arrange(graph), [graph]);
  const [selection, setSelection] = useState(initialId);
  const [expandedId, setExpandedId] = useState<string>();
  const [centerRequest, setCenterRequest] = useState(0);
  const positions = layout.positions ?? [];
  const running = positions.filter(({node}) => ['running','executing'].includes(node.status));
  const current = running[0]?.node.id ?? currentIds.find(id => positions.some(item => item.node.id === id)) ?? positions[0]?.node.id;
  const selected = positions.find(item => item.node.id === selection)?.node.id ?? current;
  const index = positions.findIndex(item => item.node.id === selected);
  const node = positions[index]?.node;
  const navigation = useNarrowDetail(900, selected);
  const drawerOrigin = useRef<HTMLElement | null>(null);

  function locate(id?: string) {
    setSelection(id);
    setCenterRequest(value => value + 1);
  }
  useImperativeHandle(ref, () => ({ locate }), []);
  function choose(id: string, trigger: HTMLElement) {
    setSelection(id);
    navigation.revealFrom(trigger, id);
  }
  if (layout.error) return <p role="alert">{layout.error}</p>;
  if (!node) return null;
  const isCurrent = running.length ? running.some(p => p.node.id === selected) : currentIds.includes(node.id);
  const locateLabel = running.length ? '定位执行中' : '定位当前步骤';
  const locateButton = <button type="button" className="ui-icon-action panorama-tool" title={locateLabel}
    aria-label={locateLabel} onClick={() => {
      const activeIndex = running.findIndex(p => p.node.id === selected);
      locate(running.length > 1 ? running[(activeIndex + 1) % running.length].node.id : undefined);
    }}><Icon name="target" /></button>;
  return <>
    <section className="panorama-progress" aria-label="实际推进与节点浏览">
      <div><span className="panorama-live-dot" /><strong>{isCurrent ? '当前' : '浏览'}：{node.title}</strong>
        <span>{index + 1} / {positions.length}</span></div>
      <div>
        {!locateInCanvas && locateButton}
        <button type="button" className="ui-icon-action panorama-tool" title="刷新全景" aria-label="刷新全景" onClick={onRefresh}><Icon name="refresh" /></button>
        <button className="quiet" title="浏览上一个节点，不执行操作" disabled={index <= 0} onClick={() => locate(positions[index - 1].node.id)}>上一步</button>
        <button className="button" title="浏览下一个节点，不执行操作" disabled={index >= positions.length - 1} onClick={() => locate(positions[index + 1].node.id)}>下一步</button>
      </div>
    </section>
    <div className="live-panorama-layout" data-panorama="page">
      <PanoramaCanvas folded={layout.folded} positions={positions} edges={graph.edges} currentIds={currentIds} selected={node.id}
        label={canvasLabel} centerRequest={centerRequest}
        headingAction={locateInCanvas && locateButton}
        choose={choose} expand={drawer && ((id, trigger) => {
          const target = graph.nodes.find(item => item.id === id);
          if (!target || drawer.available?.(target) === false) return;
          drawerOrigin.current = trigger;
          setSelection(id);
          setExpandedId(id);
        })} />
      <PanoramaDetails key={node.detailKey ?? node.id} node={node}
        index={index} count={positions.length} navigation={navigation} renderDetails={renderDetails}
        drawer={drawer?.available?.(node) === false ? undefined : drawer} detailFooter={detailFooter} origin={drawerOrigin} expanded={expandedId === node.id}
        onExpandedChange={open => {
          if (open) setSelection(node.id);
          setExpandedId(open ? node.id : undefined);
        }} />
    </div>
  </>;
}
