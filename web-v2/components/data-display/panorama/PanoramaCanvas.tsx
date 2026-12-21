import '@xyflow/react/dist/style.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Background, getViewportForBounds, MarkerType, Position, ReactFlow, type ReactFlowInstance, type Edge, type Node } from '@xyflow/react';
import type { arrange, PanoramaEdge, PanoramaNode } from './graph';

type Positions = NonNullable<ReturnType<typeof arrange>['positions']>;
interface CanvasProps {
  headingAction?: React.ReactNode;
  positions: Positions;
  folded?: boolean;
  definition?: { columns: number; tools: React.ReactNode };
  edges: PanoramaEdge[];
  currentIds: string[];
  selected: string;
  centerRequest: number;
  label: string;
  choose: (id: string, trigger: HTMLElement) => void;
  expand?: (id: string, trigger: HTMLElement) => void;
}

function NodeCard({ node, height }: { node: PanoramaNode; height: number }) {
  return <div className="panorama-node" style={{ height }} data-state={node.status}>
    <div className="pn-heading">
      <span>{node.kind}</span><b className="pn-badge" data-state={node.status}>{node.statusLabel}</b>
    </div>
    <strong title={node.title}>{node.cardTitle ?? node.title}</strong>
    {node.owner && <p>{node.owner}</p>}
    {node.note && <small>{node.note}</small>}
  </div>;
}

function flowEdge({ from, to, appearance }: PanoramaEdge, active: boolean): Edge {
  const stroke = active ? '#7450dc' : appearance === 'complete' ? '#519479' : '#ada3c2';
  return { id: JSON.stringify([from, to]), source: from, target: to, type: 'smoothstep', className: active ? 'pn-flowing' : undefined,
    selectable: false, focusable: false, style: { stroke, strokeWidth: active ? 2.6 : 2, strokeDasharray: active ? '8 6' : appearance === 'pending' ? '5 5' : undefined },
    markerEnd: { type: MarkerType.ArrowClosed, color: stroke } };
}

function fitGraph(flow: ReactFlowInstance, viewport: HTMLElement) {
  const bounds = flow.getNodesBounds(flow.getNodes());
  const target = getViewportForBounds(bounds, viewport.clientWidth, viewport.clientHeight,
    0.05, 1.5, 0.12);
  const margin = 16;
  const zoom = Math.min(target.zoom, (viewport.clientWidth - 2 * margin) / bounds.width,
    (viewport.clientHeight - 2 * margin) / bounds.height);
  if (zoom > 0) void flow.setCenter(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { zoom });
}

function useFlowNodes(positions: Positions, currentIds: string[], selected: string, folded?:boolean, columns=3) {
  return useMemo(() => {
    const current = new Set(currentIds);
    return positions.map(({ node, width, height, position }, i): Node => {
      const reverse = Math.floor(i / columns) % 2;
      const sourcePosition = folded && i % columns !== columns-1 ? (reverse ? Position.Left : Position.Right) : Position.Bottom;
      const targetPosition = folded && i % columns !== 0 ? (reverse ? Position.Right : Position.Left) : Position.Top;
      const port = (side:Position) => ({
        position:side, width:1, height:1,
        x:side===Position.Left ? 0 : side===Position.Right ? width : width/2,
        y:side===Position.Top ? 0 : side===Position.Bottom ? height : height/2,
      });
      return { sourcePosition, targetPosition,
        id: node.id, position, width, height, selected: node.id === selected,
        ariaLabel: [node.kind, node.title, node.statusLabel, current.has(node.id) ? '当前步骤' : ''].join(' ').trim(),
        style: { padding: 0, background: 'transparent', border: 0 },
        handles: [
          { id: null, type: 'source', ...port(sourcePosition) },
          { id: null, type: 'target', ...port(targetPosition) },
        ],
        data: { label: <NodeCard node={node} height={height} /> },
      };
    });
  }, [positions, currentIds, selected, folded, columns]);
}

function useViewport(positions: Positions, selected: string, centerRequest: number, definition: boolean) {
  const [flow, setFlow] = useState<ReactFlowInstance>();
  const canvas = useRef<HTMLDivElement>(null);
  const target = positions.find(item => item.node.id === selected)!;
  const x = target.position.x + target.width / 2;
  const y = target.position.y + target.height / 2;
  const pointerSelection = useRef<string | null>(null);

  // A definition has no running step. Keep the user's zoom while inspecting nodes.
  useEffect(() => {
    const viewport = canvas.current;
    if (!definition || !flow || !viewport) return;
    const resize = new ResizeObserver(() => {
      const bounds = flow.getNodesBounds(flow.getNodes());
      const zoom = Math.min(1, (viewport.clientWidth-24)/bounds.width, (viewport.clientHeight-32)/bounds.height);
      if (zoom >= 0.85) {
        void flow.setCenter(bounds.x+bounds.width/2, bounds.y+bounds.height/2, {zoom});
      } else {
        const start = positions[0];
        const centerX = bounds.width > viewport.clientWidth ? start.position.x+start.width/2 : bounds.x+bounds.width/2;
        void flow.setCenter(centerX, bounds.y+viewport.clientHeight/2-16, {zoom:1});
      }
    });
    resize.observe(viewport);
    return () => resize.disconnect();
  }, [definition, flow, positions]);

  // Recenter after navigation or resizing, never just because a polling response replaced the nodes.
  useEffect(() => {
    const viewport = canvas.current;
    if (definition || !flow || !viewport) return;
    let frame = 0;
    const center = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        void flow.setCenter(x, y, { zoom: 1 });
      });
    };
    let width = viewport.clientWidth, height = viewport.clientHeight;
    const observer = new ResizeObserver(() => {
      if (width === viewport.clientWidth && height === viewport.clientHeight) return;
      width = viewport.clientWidth;
      height = viewport.clientHeight;
      center();
    });
    observer.observe(viewport);
    // Keep the first click under the pointer so a double click can open the drawer.
    if (!centerRequest && !pointerSelection.current && positions.length >= 6 && viewport.clientWidth > 720) {
      frame=requestAnimationFrame(()=> fitGraph(flow,viewport));
    } else if (pointerSelection.current !== selected) center();
    pointerSelection.current = null;
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [flow, definition, selected, x, y, centerRequest]);

  function fit() {
    if (flow && canvas.current) fitGraph(flow, canvas.current);
  }
  return { flow, setFlow, canvas, pointerSelection, fit, reset: () => void flow?.setCenter(x, y, { zoom: 1 }) };
}

export function PanoramaCanvas({ definition, folded, positions, edges, currentIds, selected, centerRequest, label,
  choose, expand, headingAction }: CanvasProps) {
  const [zoom, setZoom] = useState(1);
  const nodes = useFlowNodes(positions, currentIds, selected, folded, definition?.columns);
  const connections = useMemo(() => {
    const reached = new Set(positions.filter(({node}) => ['running','executing'].includes(node.status)).map(p => p.node.id));
    // Walk back from live jobs only. Siblings and future steps stay still.
    const parents = new Map<string, string[]>();
    for (const {from,to} of edges) parents.set(to, [...(parents.get(to) ?? []), from]);
    for (const id of reached) for (const parent of parents.get(id) ?? []) reached.add(parent);
    return edges.map(edge => flowEdge(edge, reached.has(edge.to)));
  }, [edges, positions]);
  const { flow, setFlow, canvas, pointerSelection, fit, reset } = useViewport(positions, selected, centerRequest, !!definition);
  function pick(id: string, trigger: HTMLElement) {
    if (expand && id !== selected) pointerSelection.current = id;
    choose(id, trigger);
  }
  const decrease = <button type="button" className="quiet" aria-label="缩小画布" onClick={() => void flow?.zoomOut()}>−</button>;
  const increase = <button type="button" className="quiet" aria-label="放大画布" onClick={() => void flow?.zoomIn()}>＋</button>;
  const surface = <div ref={canvas} className="live-panorama-canvas" aria-label={label}
    onKeyDownCapture={event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const trigger = (event.target as HTMLElement).closest<HTMLElement>('.react-flow__node');
      if (!trigger?.dataset.id) return;
      event.preventDefault();
      event.stopPropagation();
      pick(trigger.dataset.id, trigger);
    }}>
    <ReactFlow nodes={nodes} edges={connections} onInit={setFlow} onMoveEnd={(_, viewport) => setZoom(viewport.zoom)}
      nodesDraggable={false} nodesConnectable={false} edgesFocusable={false} deleteKeyCode={null}
      minZoom={0.05} maxZoom={1.5} panOnScroll zoomOnScroll={false} zoomOnDoubleClick={!expand && !definition}
      onNodeClick={(event, node) => pick(node.id, event.currentTarget as HTMLElement)}
      onNodeDoubleClick={expand && ((event, node) => expand(node.id, event.currentTarget as HTMLElement))}>
      <Background color="#d9d5e5" gap={18} />
    </ReactFlow>
  </div>;
  return <section className="panorama-canvas-panel" aria-label={label}>
    <div className="panorama-canvas-heading">
      {definition ? <><span>{positions.length} 个步骤</span>{definition.tools}</> : <span>这件事如何推进</span>}
      {headingAction}
    </div>
    {surface}
    <footer className="panorama-canvas-footer">
      {!definition && <div><span className="pn-line" />已推进<span className="pn-line pending" />尚未推进</div>}
      <div>{decrease}<output aria-live="polite">{Math.round(zoom * 100)}%</output>{increase}
        <button className="quiet" onClick={reset}>重置</button>
        <button className="quiet" onClick={fit}>适配</button></div>
    </footer>
  </section>;
}
