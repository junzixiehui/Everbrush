/** Display values only. Each caller owns its status vocabulary and actions. */
export interface PanoramaNode {
  id: string;
  kind: string;
  title: string;
  cardTitle?: string;
  status: string;
  statusLabel: string;
  owner?: string;
  summary?: string;
  next?: string;
  note?: string;
  /** Change when a new revision must discard the previous node's form state. */
  detailKey?: string;
}

export interface PanoramaEdge {
  from: string;
  to: string;
  appearance?: 'complete' | 'pending';
}

export interface PanoramaGraph<T extends PanoramaNode = PanoramaNode> {
  nodes: T[];
  edges: PanoramaEdge[];
}

/** Longest dependency path sets the row. Preserve input order within each row. */
export function arrange<T extends PanoramaNode>(graph: PanoramaGraph<T>) {
  const width = 320;
  const columns = 360;
  const rowHeight = 172;
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  const depths = new Map<string, number>();
  for (const node of graph.nodes) {
    if (incoming.has(node.id)) return { error: '节点标识重复，无法区分对应步骤。' };
    incoming.set(node.id, 0);
    outgoing.set(node.id, []);
    depths.set(node.id, 0);
  }
  for (const { from, to } of graph.edges) {
    if (!incoming.has(from) || !incoming.has(to)) return { error: '部分连线缺少对应节点，请重新读取进展。' };
    outgoing.get(from)!.push(to);
    incoming.set(to, incoming.get(to)! + 1);
  }
  const queue = graph.nodes.filter(node => !incoming.get(node.id)).map(node => node.id);
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    for (const child of outgoing.get(id)!) {
      depths.set(child, Math.max(depths.get(child)!, depths.get(id)! + 1));
      const remaining = incoming.get(child)! - 1;
      incoming.set(child, remaining);
      if (!remaining) queue.push(child);
    }
  }
  if (queue.length !== graph.nodes.length) return { error: '步骤间存在循环依赖，请核对推进顺序。' };
  const rows: T[][] = [];
  for (const node of graph.nodes) (rows[depths.get(node.id)!] ??= []).push(node);
  // Fold long linear paths only. Parallel branches keep their dependency rows.
  if (rows.length >= 6 && rows.every(row => row.length === 1) && graph.edges.length === rows.length - 1) {
    return { positions: rows.map(([node], i) => {
      const row = Math.floor(i / 3);
      const column = row % 2 ? 2 - i % 3 : i % 3;
      return { node, width, height: 144, position: { x: (column - 1) * 390 - width / 2, y: row * 208 } };
    }), folded: true };
  }
  return { positions: rows.flatMap((row, depth) => row.map((node, index) => ({
    node, width, height: (node.cardTitle ?? node.title).length > 18 ? 144 : 124,
    position: { x: (index - (row.length - 1) / 2) * columns - width / 2, y: depth * rowHeight },
  }))) };
}
