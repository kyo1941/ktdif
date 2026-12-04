import type {
  CallGraphDiagram,
  CallGraphEdge,
  CallGraphNode,
  ClassDiagram,
  ClassDiagramEdge,
  ClassDiagramNode,
  SequenceDiagram,
  SequenceParticipant,
  SequenceStep,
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

  // Place supertypes above subtypes (extends/implements edges go child -> parent).
  const hierarchyEdges = diagram.edges.filter(e => e.kind === 'extends' || e.kind === 'implements');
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
    if (!changed) break;
  }

  // Push dependency targets slightly below nodes that don't already participate in inheritance,
  // avoiding cycles via a bounded pass.
  const hasHierarchy = new Set<string>();
  for (const e of hierarchyEdges) {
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

export interface PositionedCallNode {
  node: CallGraphNode;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PositionedCallEdge {
  edge: CallGraphEdge;
  path: string;
}

export interface CallGraphLayout {
  width: number;
  height: number;
  columns: Array<{ role: 'caller' | 'changed' | 'callee'; title: string; x: number; width: number }>;
  nodes: PositionedCallNode[];
  edges: PositionedCallEdge[];
}

export function layoutCallGraph(diagram: CallGraphDiagram): CallGraphLayout {
  const callers = diagram.nodes.filter(n => n.role === 'caller');
  const changed = diagram.nodes.filter(n => n.role === 'changed');
  const callees = diagram.nodes.filter(n => n.role === 'callee');

  const nodeW = 228;
  const nodeH = 52;
  const gapY = 18;
  const colGap = 92;
  const padX = 40;
  const headerH = 42;
  const padY = 24;

  const activeCols: Array<{ role: 'caller' | 'changed' | 'callee'; title: string; list: CallGraphNode[] }> = [];
  if (callers.length) activeCols.push({ role: 'caller', title: `呼び出し元 (${callers.length})`, list: callers });
  activeCols.push({ role: 'changed', title: `変更された関数 (${changed.length})`, list: changed });
  if (callees.length) activeCols.push({ role: 'callee', title: `呼び出し先 (${callees.length})`, list: callees });

  const changedIdx = new Map(changed.map((n, idx) => [n.id, idx]));

  // Sort callers & callees by average index of connected changed functions to reduce crossings.
  const sortByNeighbor = (list: CallGraphNode[], isCaller: boolean) => {
    const score = (node: CallGraphNode) => {
      const idxs: number[] = [];
      for (const e of diagram.edges) {
        if (isCaller && e.from === node.id && changedIdx.has(e.to)) idxs.push(changedIdx.get(e.to)!);
        if (!isCaller && e.to === node.id && changedIdx.has(e.from)) idxs.push(changedIdx.get(e.from)!);
      }
      if (!idxs.length) return 9999;
      return idxs.reduce((a, b) => a + b, 0) / idxs.length;
    };
    list.sort((a, b) => score(a) - score(b) || a.container.localeCompare(b.container) || a.name.localeCompare(b.name));
  };
  sortByNeighbor(callers, true);
  sortByNeighbor(callees, false);

  const maxColHeight = Math.max(
    1,
    ...activeCols.map(c => c.list.length * nodeH + Math.max(0, c.list.length - 1) * gapY),
  );

  const columns: CallGraphLayout['columns'] = [];
  const nodes: PositionedCallNode[] = [];
  const posById = new Map<string, PositionedCallNode>();

  activeCols.forEach((col, colIdx) => {
    const x = padX + colIdx * (nodeW + colGap);
    columns.push({ role: col.role, title: col.title, x, width: nodeW });
    const colH = col.list.length * nodeH + Math.max(0, col.list.length - 1) * gapY;
    let y = padY + headerH + Math.round((maxColHeight - colH) / 2);
    for (const node of col.list) {
      const item: PositionedCallNode = { node, x, y, width: nodeW, height: nodeH };
      nodes.push(item);
      posById.set(node.id, item);
      y += nodeH + gapY;
    }
  });

  const edges: PositionedCallEdge[] = [];
  for (const edge of diagram.edges) {
    const a = posById.get(edge.from);
    const b = posById.get(edge.to);
    if (!a || !b) continue;
    const ay = a.y + a.height / 2;
    const by = b.y + b.height / 2;
    let path: string;
    if (a.x === b.x) {
      // Same column (changed -> changed): draw a clean arc along the right side.
      const sx = a.x + a.width;
      const tx = b.x + b.width;
      const bulge = Math.min(54, 24 + Math.abs(by - ay) * 0.14);
      path = `M ${sx} ${ay} C ${sx + bulge} ${ay}, ${tx + bulge} ${by}, ${tx} ${by}`;
    } else if (a.x < b.x) {
      const sx = a.x + a.width;
      const tx = b.x;
      const dx = Math.max(36, (tx - sx) * 0.5);
      path = `M ${sx} ${ay} C ${sx + dx} ${ay}, ${tx - dx} ${by}, ${tx} ${by}`;
    } else {
      const sx = a.x;
      const tx = b.x + b.width;
      const dx = Math.max(36, (sx - tx) * 0.5);
      path = `M ${sx} ${ay} C ${sx - dx} ${ay}, ${tx + dx} ${by}, ${tx} ${by}`;
    }
    edges.push({ edge, path });
  }

  return {
    width: padX * 2 + activeCols.length * nodeW + Math.max(0, activeCols.length - 1) * colGap + 30,
    height: Math.max(280, padY * 2 + headerH + maxColHeight + 16),
    columns,
    nodes,
    edges,
  };
}

export interface PositionedParticipant {
  participant: SequenceParticipant;
  x: number; // left edge of header box
  centerX: number;
  width: number;
  height: number;
}

export interface PositionedSequenceStep {
  step: SequenceStep;
  index: number;
  y: number;
  x1: number;
  x2: number;
  labelX: number;
  labelY: number;
}

export interface SequenceDiagramLayout {
  width: number;
  height: number;
  lifelineTop: number;
  lifelineBottom: number;
  participants: PositionedParticipant[];
  steps: PositionedSequenceStep[];
}

export function layoutSequenceDiagram(diagram: SequenceDiagram): SequenceDiagramLayout {
  if (!diagram.participants.length) {
    return {
      width: 640,
      height: 280,
      lifelineTop: 80,
      lifelineBottom: 220,
      participants: [],
      steps: [],
    };
  }

  const boxW = 160;
  const boxH = 48;
  const colGap = 44;
  const padX = 44;
  const padY = 26;
  const stepGap = 46;
  const selfStepExtra = 14;

  const participants: PositionedParticipant[] = diagram.participants.map((participant, idx) => {
    const x = padX + idx * (boxW + colGap);
    return {
      participant,
      x,
      centerX: x + boxW / 2,
      width: boxW,
      height: boxH,
    };
  });

  const centerById = new Map(participants.map(p => [p.participant.id, p.centerX]));
  const lifelineTop = padY + boxH;
  let currentY = lifelineTop + 34;

  const steps: PositionedSequenceStep[] = [];
  diagram.steps.forEach((step, idx) => {
    const x1 = centerById.get(step.from) ?? padX + boxW / 2;
    const x2 = centerById.get(step.to) ?? x1;
    const y = currentY;
    const labelX = step.selfCall ? x1 + 48 : (x1 + x2) / 2;
    const labelY = step.selfCall ? y - 6 : y - 8;
    steps.push({ step, index: idx + 1, y, x1, x2, labelX, labelY });
    currentY += stepGap + (step.selfCall ? selfStepExtra : 0);
  });

  const lifelineBottom = Math.max(lifelineTop + 80, currentY + 12);
  const width = padX * 2 + participants.length * boxW + Math.max(0, participants.length - 1) * colGap + 40;

  return {
    width: Math.max(520, width),
    height: lifelineBottom + 36,
    lifelineTop,
    lifelineBottom,
    participants,
    steps,
  };
}
