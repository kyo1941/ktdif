import type {
  ClassDiagram,
  ClassDiagramEdge,
  ClassDiagramNode,
} from '../api.ts';

export interface PositionedClassNode {
  node: ClassDiagramNode;
  x: number;
  y: number;
  width: number;
  height: number;
  headerHeight: number;
  propsHeight: number;
  methodsHeight: number;
}

export interface PositionedClassEdge {
  edge: ClassDiagramEdge;
  path: string;
  labelX: number;
  labelY: number;
}

export interface ClassDiagramLayout {
  width: number;
  height: number;
  nodes: PositionedClassNode[];
  edges: PositionedClassEdge[];
}

export function layoutClassDiagram(diagram: ClassDiagram): ClassDiagramLayout {
  if (!diagram.nodes.length) {
    return { width: 640, height: 320, nodes: [], edges: [] };
  }

  const nodeMap = new Map(diagram.nodes.map(n => [n.id, n]));
  const ranks = new Map<string, number>();
  for (const n of diagram.nodes) ranks.set(n.id, 0);

  // Place supertypes above subtypes (extends/implements go child -> parent; nested goes parent -> child).
  const hierarchyEdges = diagram.edges.filter(e => e.kind === 'extends' || e.kind === 'implements');
  const nestedEdges = diagram.edges.filter(e => e.kind === 'nested');
  const dependsEdges = diagram.edges.filter(e => e.kind === 'depends');

  for (let iter = 0; iter < diagram.nodes.length; iter++) {
    let changed = false;
    for (const edge of hierarchyEdges) {
      const parentRank = ranks.get(edge.to) ?? 0;
      const childRank = ranks.get(edge.from) ?? 0;
      if (childRank <= parentRank) {
        ranks.set(edge.from, parentRank + 1);
        changed = true;
      }
    }
    for (const edge of nestedEdges) {
      const parentRank = ranks.get(edge.from) ?? 0;
      const childRank = ranks.get(edge.to) ?? 0;
      if (childRank <= parentRank) {
        ranks.set(edge.to, parentRank + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Push dependency targets slightly below nodes that don't already participate in inheritance/nesting,
  // avoiding cycles via a bounded pass.
  const hasHierarchy = new Set<string>();
  for (const e of hierarchyEdges) {
    hasHierarchy.add(e.from);
    hasHierarchy.add(e.to);
  }
  for (const e of nestedEdges) {
    hasHierarchy.add(e.from);
    hasHierarchy.add(e.to);
  }
  for (let iter = 0; iter < Math.min(6, diagram.nodes.length); iter++) {
    let changed = false;
    for (const edge of dependsEdges) {
      if (hasHierarchy.has(edge.to)) continue;
      const fromRank = ranks.get(edge.from) ?? 0;
      const toRank = ranks.get(edge.to) ?? 0;
      if (toRank <= fromRank) {
        ranks.set(edge.to, Math.min(fromRank + 1, 5));
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Group nodes by rank, wrapping very wide rows into sub-rows of at most 4 cards.
  const maxPerRow = 4;
  const rawLayers = new Map<number, ClassDiagramNode[]>();
  for (const node of diagram.nodes) {
    const r = ranks.get(node.id) ?? 0;
    const list = rawLayers.get(r) ?? [];
    list.push(node);
    rawLayers.set(r, list);
  }

  const sortedRanks = [...rawLayers.keys()].sort((a, b) => a - b);
  const rows: ClassDiagramNode[][] = [];
  for (const r of sortedRanks) {
    const layer = rawLayers.get(r)!;
    // Changed/added nodes first, then alphabetical.
    const statusOrder = (s: ClassDiagramNode['status']) =>
      s === 'added' ? 0 : s === 'modified' ? 1 : s === 'deleted' ? 2 : 3;
    layer.sort((a, b) => statusOrder(a.status) - statusOrder(b.status) || a.name.localeCompare(b.name));
    for (let i = 0; i < layer.length; i += maxPerRow) {
      rows.push(layer.slice(i, i + maxPerRow));
    }
  }

  const measureNode = (node: ClassDiagramNode) => {
    const maxTextLen = Math.max(
      node.name.length + 4,
      node.stereotype.length + 4,
      ...node.properties.map(p => Math.min(p.signature.length, 44)),
      ...node.methods.map(m => Math.min(m.signature.length, 44)),
    );
    const width = Math.max(210, Math.min(310, Math.round(maxTextLen * 6.9 + 34)));
    const headerHeight = node.packageName ? 54 : 44;
    const propsHeight = node.properties.length ? 10 + node.properties.length * 19 : 0;
    const methodsHeight = node.methods.length ? 10 + node.methods.length * 19 : 0;
    const height = headerHeight + propsHeight + methodsHeight + (propsHeight || methodsHeight ? 6 : 0);
    return { width, height, headerHeight, propsHeight, methodsHeight };
  };

  const padX = 48;
  const padY = 42;
  const gapX = 42;
  const gapY = 66;

  // First pass: measure rows to center each row nicely.
  const measuredRows = rows.map(row => row.map(node => ({ node, ...measureNode(node) })));
  const rowWidths = measuredRows.map(row =>
    row.reduce((sum, item) => sum + item.width, 0) + Math.max(0, row.length - 1) * gapX);
  const maxRowWidth = Math.max(...rowWidths, 360);

  const positioned: PositionedClassNode[] = [];
  const posById = new Map<string, PositionedClassNode>();
  let currentY = padY;

  for (let rIdx = 0; rIdx < measuredRows.length; rIdx++) {
    const row = measuredRows[rIdx];
    const rowWidth = rowWidths[rIdx];
    let currentX = padX + Math.round((maxRowWidth - rowWidth) / 2);
    let rowMaxH = 0;
    for (const item of row) {
      const box: PositionedClassNode = {
        node: item.node,
        x: currentX,
        y: currentY,
        width: item.width,
        height: item.height,
        headerHeight: item.headerHeight,
        propsHeight: item.propsHeight,
        methodsHeight: item.methodsHeight,
      };
      positioned.push(box);
      posById.set(item.node.id, box);
      currentX += item.width + gapX;
      rowMaxH = Math.max(rowMaxH, item.height);
    }
    currentY += rowMaxH + gapY;
  }

  const edges: PositionedClassEdge[] = [];
  for (const edge of diagram.edges) {
    const a = posById.get(edge.from);
    const b = posById.get(edge.to);
    if (!a || !b || !nodeMap.has(edge.from) || !nodeMap.has(edge.to)) continue;

    const ax = a.x + a.width / 2;
    const ay = a.y + a.height / 2;
    const bx = b.x + b.width / 2;
    const by = b.y + b.height / 2;

    let sx: number;
    let sy: number;
    let tx: number;
    let ty: number;
    let path: string;

    if (Math.abs(a.y - b.y) < 12) {
      // Same row: connect side edges with a subtle arch.
      const leftToRight = ax < bx;
      sx = leftToRight ? a.x + a.width : a.x;
      sy = ay;
      tx = leftToRight ? b.x : b.x + b.width;
      ty = by;
      const midX = (sx + tx) / 2;
      const arch = -26;
      path = `M ${sx} ${sy} Q ${midX} ${sy + arch}, ${tx} ${ty}`;
    } else if (ay > by) {
      // Child below parent -> connect child top to parent bottom.
      sx = ax;
      sy = a.y;
      tx = bx;
      ty = b.y + b.height;
      const dy = Math.max(28, Math.abs(sy - ty) * 0.48);
      path = `M ${sx} ${sy} C ${sx} ${sy - dy}, ${tx} ${ty + dy}, ${tx} ${ty}`;
    } else {
      // Source above target -> connect source bottom to target top.
      sx = ax;
      sy = a.y + a.height;
      tx = bx;
      ty = b.y;
      const dy = Math.max(28, Math.abs(ty - sy) * 0.48);
      path = `M ${sx} ${sy} C ${sx} ${sy + dy}, ${tx} ${ty - dy}, ${tx} ${ty}`;
    }

    edges.push({
      edge,
      path,
      labelX: (sx + tx) / 2,
      labelY: (sy + ty) / 2 - 6,
    });
  }

  return {
    width: maxRowWidth + padX * 2,
    height: Math.max(300, currentY - gapY + padY),
    nodes: positioned,
    edges,
  };
}
