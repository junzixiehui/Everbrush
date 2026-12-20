import { arrange, type PanoramaGraph, type PanoramaNode } from '../../components/data-display/panorama/graph';

export function workflowLayout<T extends PanoramaNode>(graph: PanoramaGraph<T>, viewport: number) {
  const layout = arrange(graph);
  if (!layout.positions?.length) return {error: layout.error, positions: [], columns: 1, height: 0};
  const ordered = layout.positions;
  // Only fold a single chain. Branches and joins retain the dependency layers.
  const targets = new Map(graph.edges.map(edge => [edge.from, edge.to]));
  const linear = graph.edges.length === ordered.length-1 && ordered.every(({node}, i) =>
    i === 0 || targets.get(ordered[i-1].node.id) === node.id);
  const compact = viewport < 440;
  const gap = compact ? 30 : 42;
  const columns = linear ? Math.min(ordered.length, Math.max(1, Math.min(4, Math.floor(viewport/(compact ? 170 : 220))))) : 1;
  const width = Math.max(138, Math.min(256, Math.floor((viewport-32-gap*(columns-1))/columns)));
  const positions = ordered.map(({node,position}, index) => {
    const row = Math.floor(index/columns);
    const col = row%2 ? columns-1-index%columns : index%columns;
    return {node, width, height: 96, position:linear ? {x:col*(width+gap),y:row*138} : position};
  });
  const height = Math.max(...positions.map(item=>item.position.y))+156;
  return {positions, columns, height};
}
