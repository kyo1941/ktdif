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

export interface PositionedClassGroup {
  id: string;
  kind: 'test';
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ClassDiagramLayout {
  width: number;
  height: number;
  groups: PositionedClassGroup[];
  nodes: PositionedClassNode[];
  edges: PositionedClassEdge[];
}

export interface ClassDiagramLayoutOptions {
  showDepends?: boolean;
  nodeOffsets?: Record<string, { dx: number; dy: number }>;
}

type Rect = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
type Side = 'top' | 'bottom' | 'left' | 'right';

function measureNode(node: ClassDiagramNode) {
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
}

function statusOrder(s: ClassDiagramNode['status']): number {
  return s === 'added' ? 0 : s === 'modified' ? 1 : s === 'deleted' ? 2 : 3;
}

function isTestNode(node: ClassDiagramNode): boolean {
  if (node.isTest) return true;
  if (/(?:^|\/)(?:test|tests|commonTest|jvmTest|androidTest|androidUnitTest|androidInstrumentedTest|iosTest|desktopTest|jsTest|wasmJsTest|nativeTest|unitTest|integrationTest|screenshotTest|uiTest)(?:\/|$)/i.test(node.path)) {
    return true;
  }
  return /(?:Test|Tests|Spec)\.kts?$/.test(node.path);
}

function findConnectedComponents(
  nodes: ReadonlyArray<ClassDiagramNode>,
  edges: ReadonlyArray<ClassDiagramEdge>,
): ClassDiagramNode[][] {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const adj = new Map<string, string[]>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    adj.get(e.from)!.push(e.to);
    adj.get(e.to)!.push(e.from);
  }

  const visited = new Set<string>();
  const components: ClassDiagramNode[][] = [];
  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    const comp: ClassDiagramNode[] = [];
    const queue = [node.id];
    visited.add(node.id);
    while (queue.length) {
      const id = queue.shift()!;
      comp.push(byId.get(id)!);
      for (const next of adj.get(id) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    components.push(comp);
  }
  return components;
}

/**
 * Lay out one connected component with layered rank assignment, barycenter
 * crossing minimization, and neighbor-centered horizontal positioning.
 */
function layoutComponent(
  compNodes: ClassDiagramNode[],
  compEdges: ClassDiagramEdge[],
): { nodes: PositionedClassNode[]; width: number; height: number } {
  const idSet = new Set(compNodes.map(n => n.id));
  const ranks = new Map<string, number>();
  for (const n of compNodes) ranks.set(n.id, 0);

  // Build directed "above -> below" constraints:
  // - extends / implements: parent (edge.to) above child (edge.from)
  // - nested: enclosing (edge.from) above nested (edge.to)
  // - depends: soft from -> to (only applied when acyclic)
  const hardParents = new Map<string, string[]>();
  const hardChildren = new Map<string, string[]>();
  const softEdges: Array<{ above: string; below: string }> = [];

  for (const n of compNodes) {
    hardParents.set(n.id, []);
    hardChildren.set(n.id, []);
  }

  for (const edge of compEdges) {
    if (!idSet.has(edge.from) || !idSet.has(edge.to) || edge.from === edge.to) continue;
    if (edge.kind === 'extends' || edge.kind === 'implements') {
      hardParents.get(edge.from)!.push(edge.to);
      hardChildren.get(edge.to)!.push(edge.from);
    } else if (edge.kind === 'nested') {
      hardParents.get(edge.to)!.push(edge.from);
      hardChildren.get(edge.from)!.push(edge.to);
    } else {
      softEdges.push({ above: edge.from, below: edge.to });
    }
  }

  // Pass 1: Assign hard hierarchy ranks (longest path from roots).
  for (let iter = 0; iter < compNodes.length; iter++) {
    let changed = false;
    for (const [child, parents] of hardParents) {
      let cRank = ranks.get(child) ?? 0;
      for (const parent of parents) {
        const pRank = ranks.get(parent) ?? 0;
        if (cRank <= pRank) {
          cRank = pRank + 1;
          changed = true;
        }
      }
      ranks.set(child, cRank);
    }
    if (!changed) break;
  }

  // Pass 2: Gently push dependency targets below sources when neither participates in opposite hierarchy.
  const hasHard = new Set<string>();
  for (const [id, list] of hardParents) if (list.length) hasHard.add(id);
  for (const [id, list] of hardChildren) if (list.length) hasHard.add(id);

  for (let iter = 0; iter < Math.min(6, compNodes.length); iter++) {
    let changed = false;
    for (const { above, below } of softEdges) {
      if (hasHard.has(below)) continue;
      const aRank = ranks.get(above) ?? 0;
      const bRank = ranks.get(below) ?? 0;
      if (bRank <= aRank) {
        ranks.set(below, Math.min(aRank + 1, 5));
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Pass 3: Pull rank-0 parents down closer to their direct children so edges don't needlessly span empty ranks.
  for (let iter = 0; iter < compNodes.length; iter++) {
    let changed = false;
    for (const node of compNodes) {
      if (hardParents.get(node.id)!.length > 0) continue;
      const children = hardChildren.get(node.id)!;
      if (!children.length) continue;
      const minChildRank = Math.min(...children.map(c => ranks.get(c) ?? 0));
      const desired = minChildRank - 1;
      if (desired > (ranks.get(node.id) ?? 0)) {
        ranks.set(node.id, desired);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Normalize ranks to start at 0 and group into layers.
  const minRank = Math.min(...ranks.values());
  const layerMap = new Map<number, ClassDiagramNode[]>();
  for (const node of compNodes) {
    const r = (ranks.get(node.id) ?? 0) - minRank;
    ranks.set(node.id, r);
    const list = layerMap.get(r) ?? [];
    list.push(node);
    layerMap.set(r, list);
  }

  const sortedRankKeys = [...layerMap.keys()].sort((a, b) => a - b);
  const layers: ClassDiagramNode[][] = sortedRankKeys.map(r => {
    const list = layerMap.get(r)!;
    list.sort((a, b) => statusOrder(a.status) - statusOrder(b.status) || a.name.localeCompare(b.name));
    return list;
  });

  // Build neighbor lookup across adjacent layers for barycenter crossing minimization.
  const neighbors = new Map<string, Set<string>>();
  for (const n of compNodes) neighbors.set(n.id, new Set());
  for (const e of compEdges) {
    if (!idSet.has(e.from) || !idSet.has(e.to) || e.from === e.to) continue;
    neighbors.get(e.from)!.add(e.to);
    neighbors.get(e.to)!.add(e.from);
  }

  const orderByNeighbors = (layerIdx: number, refLayerIdx: number) => {
    const refLayer = layers[refLayerIdx];
    const refPos = new Map(refLayer.map((n, idx) => [n.id, idx]));
    const current = layers[layerIdx];
    const scored = current.map((node, origIdx) => {
      const connected: number[] = [];
      for (const nb of neighbors.get(node.id) ?? []) {
        const pos = refPos.get(nb);
        if (pos !== undefined) connected.push(pos);
      }
      const bary = connected.length
        ? connected.reduce((sum, v) => sum + v, 0) / connected.length
        : origIdx + 0.001;
      return { node, bary, origIdx };
    });
    scored.sort((a, b) => a.bary - b.bary || a.origIdx - b.origIdx);
    layers[layerIdx] = scored.map(s => s.node);
  };

  for (let sweep = 0; sweep < 4; sweep++) {
    for (let i = 1; i < layers.length; i++) orderByNeighbors(i, i - 1);
    for (let i = layers.length - 2; i >= 0; i--) orderByNeighbors(i, i + 1);
  }

  // Wrap very wide layers (> 4 cards) into sub-rows while keeping barycenter order intact.
  const maxPerRow = 4;
  const rows: ClassDiagramNode[][] = [];
  for (const layer of layers) {
    for (let i = 0; i < layer.length; i += maxPerRow) {
      rows.push(layer.slice(i, i + maxPerRow));
    }
  }

  const gapX = 52;
  const gapY = 82;

  const measuredRows = rows.map(row => row.map(node => ({ node, ...measureNode(node) })));
  const rowWidths = measuredRows.map(row =>
    row.reduce((sum, item) => sum + item.width, 0) + Math.max(0, row.length - 1) * gapX);
  const maxRowWidth = Math.max(...rowWidths, 240);

  // Initial centered X positions per row.
  const rowXs: number[][] = measuredRows.map((row, rIdx) => {
    let x = Math.round((maxRowWidth - rowWidths[rIdx]) / 2);
    return row.map(item => {
      const start = x;
      x += item.width + gapX;
      return start;
    });
  });

  // One refinement pass: nudge rows toward the average center X of their connected neighbors above/below,
  // while keeping minimum gapX between siblings so nothing overlaps.
  const centerById = new Map<string, number>();
  const syncCenters = () => {
    centerById.clear();
    measuredRows.forEach((row, rIdx) => {
      row.forEach((item, cIdx) => {
        centerById.set(item.node.id, rowXs[rIdx][cIdx] + item.width / 2);
      });
    });
  };
  syncCenters();

  const refineRow = (rIdx: number, refRowIdx: number) => {
    const refIds = new Set(measuredRows[refRowIdx].map(item => item.node.id));
    const row = measuredRows[rIdx];
    const desired = row.map((item, cIdx) => {
      const nbCenters: number[] = [];
      for (const nb of neighbors.get(item.node.id) ?? []) {
        if (refIds.has(nb)) {
          const cx = centerById.get(nb);
          if (cx !== undefined) nbCenters.push(cx);
        }
      }
      if (!nbCenters.length) return rowXs[rIdx][cIdx];
      const avg = nbCenters.reduce((a, b) => a + b, 0) / nbCenters.length;
      return Math.round(avg - item.width / 2);
    });
    // Pack left-to-right enforcing gapX.
    const xs = [...desired];
    for (let i = 1; i < xs.length; i++) {
      const minX = xs[i - 1] + row[i - 1].width + gapX;
      if (xs[i] < minX) xs[i] = minX;
    }
    rowXs[rIdx] = xs;
    syncCenters();
  };

  for (let i = 1; i < measuredRows.length; i++) refineRow(i, i - 1);
  for (let i = measuredRows.length - 2; i >= 0; i--) refineRow(i, i + 1);

  // Shift component so minimum X is 0.
  let minX = Infinity;
  let maxX = -Infinity;
  measuredRows.forEach((row, rIdx) => {
    row.forEach((item, cIdx) => {
      minX = Math.min(minX, rowXs[rIdx][cIdx]);
      maxX = Math.max(maxX, rowXs[rIdx][cIdx] + item.width);
    });
  });
  const shiftX = Number.isFinite(minX) ? -minX : 0;

  const positioned: PositionedClassNode[] = [];
  let currentY = 0;
  for (let rIdx = 0; rIdx < measuredRows.length; rIdx++) {
    const row = measuredRows[rIdx];
    let rowMaxH = 0;
    row.forEach((item, cIdx) => {
      positioned.push({
        node: item.node,
        x: rowXs[rIdx][cIdx] + shiftX,
        y: currentY,
        width: item.width,
        height: item.height,
        headerHeight: item.headerHeight,
        propsHeight: item.propsHeight,
        methodsHeight: item.methodsHeight,
      });
      rowMaxH = Math.max(rowMaxH, item.height);
    });
    currentY += rowMaxH + gapY;
  }

  return {
    nodes: positioned,
    width: Number.isFinite(maxX - minX) ? maxX - minX : 0,
    height: Math.max(0, currentY - gapY),
  };
}

function segmentIntersectsRect(p1: Point, p2: Point, rect: Rect): boolean {
  const minX = Math.min(p1.x, p2.x);
  const maxX = Math.max(p1.x, p2.x);
  const minY = Math.min(p1.y, p2.y);
  const maxY = Math.max(p1.y, p2.y);
  if (maxX < rect.x || minX > rect.x + rect.width) return false;
  if (maxY < rect.y || minY > rect.y + rect.height) return false;
  return true;
}

function findBlockingObstacles(points: Point[], obstacles: Rect[]): Rect[] {
  const blocked: Rect[] = [];
  for (const rect of obstacles) {
    for (let i = 0; i < points.length - 1; i++) {
      if (segmentIntersectsRect(points[i], points[i + 1], rect)) {
        blocked.push(rect);
        break;
      }
    }
  }
  return blocked;
}

function simplifyPolyline(raw: Point[]): Point[] {
  const dedup: Point[] = [];
  for (const p of raw) {
    const prev = dedup[dedup.length - 1];
    if (!prev || Math.abs(prev.x - p.x) > 0.5 || Math.abs(prev.y - p.y) > 0.5) {
      dedup.push(p);
    }
  }
  if (dedup.length <= 2) return dedup;
  const clean: Point[] = [dedup[0]];
  for (let i = 1; i < dedup.length - 1; i++) {
    const a = clean[clean.length - 1];
    const b = dedup[i];
    const c = dedup[i + 1];
    const sameX = Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5;
    const sameY = Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5;
    if (!sameX && !sameY) clean.push(b);
  }
  clean.push(dedup[dedup.length - 1]);
  return clean;
}

function polylineToRoundedSvgPath(rawPoints: Point[], cornerRadius = 8): string {
  const pts = simplifyPolyline(rawPoints);
  if (pts.length < 2) return '';
  if (pts.length === 2) {
    return `M ${pts[0].x} ${pts[0].y} L ${pts[1].x} ${pts[1].y}`;
  }
  const parts: string[] = [`M ${pts[0].x} ${pts[0].y}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);
    const r = Math.min(cornerRadius, len1 / 2, len2 / 2);
    if (r < 1) {
      parts.push(`L ${curr.x} ${curr.y}`);
      continue;
    }
    const pBeforeX = Number((curr.x - (dx1 / len1) * r).toFixed(1));
    const pBeforeY = Number((curr.y - (dy1 / len1) * r).toFixed(1));
    const pAfterX = Number((curr.x + (dx2 / len2) * r).toFixed(1));
    const pAfterY = Number((curr.y + (dy2 / len2) * r).toFixed(1));
    parts.push(`L ${pBeforeX} ${pBeforeY}`);
    parts.push(`Q ${curr.x} ${curr.y} ${pAfterX} ${pAfterY}`);
  }
  const last = pts[pts.length - 1];
  parts.push(`L ${last.x} ${last.y}`);
  return parts.join(' ');
}

function pickLabelAnchor(rawPoints: Point[]): Point {
  const pts = simplifyPolyline(rawPoints);
  if (pts.length < 2) return { x: 0, y: 0 };
  // Prefer the longest middle segment so labels sit clear of arrowheads and node borders.
  let bestIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < pts.length - 1; i++) {
    const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    const isMiddle = i > 0 && i < pts.length - 2;
    const isHorizontal = Math.abs(pts[i + 1].y - pts[i].y) < 1;
    const score = len * (isMiddle ? 1.4 : 1) * (isHorizontal ? 1.25 : 1);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  const a = pts[bestIdx];
  const b = pts[bestIdx + 1];
  return {
    x: Math.round((a.x + b.x) / 2),
    y: Math.round((a.y + b.y) / 2) - 6,
  };
}

function chooseAttachmentSides(
  a: PositionedClassNode,
  b: PositionedClassNode,
  allBoxes: ReadonlyArray<PositionedClassNode>,
): { fromSide: Side; toSide: Side; archOver?: boolean } {
  const gapVerticalDown = b.y - (a.y + a.height);
  const gapVerticalUp = a.y - (b.y + b.height);
  if (gapVerticalDown >= 14) return { fromSide: 'bottom', toSide: 'top' };
  if (gapVerticalUp >= 14) return { fromSide: 'top', toSide: 'bottom' };

  // Roughly on the same horizontal band.
  const leftBox = a.x <= b.x ? a : b;
  const rightBox = a.x <= b.x ? b : a;
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  const hasBetween = allBoxes.some(box =>
    box.node.id !== a.node.id &&
    box.node.id !== b.node.id &&
    box.x + box.width > leftBox.x + leftBox.width + 4 &&
    box.x < rightBox.x - 4 &&
    box.y + box.height > minY &&
    box.y < maxY,
  );
  if (hasBetween) {
    return { fromSide: 'top', toSide: 'top', archOver: true };
  }
  return a.x <= b.x
    ? { fromSide: 'right', toSide: 'left' }
    : { fromSide: 'left', toSide: 'right' };
}

export function routeClassDiagramEdges(
  boxes: ReadonlyArray<PositionedClassNode>,
  edges: ReadonlyArray<ClassDiagramEdge>,
): PositionedClassEdge[] {
  const boxById = new Map(boxes.map(b => [b.node.id, b]));
  const margin = 14;

  type EdgeMeta = {
    edge: ClassDiagramEdge;
    a: PositionedClassNode;
    b: PositionedClassNode;
    fromSide: Side;
    toSide: Side;
    archOver: boolean;
    start: Point;
    end: Point;
  };

  const metas: EdgeMeta[] = [];
  for (const edge of edges) {
    const a = boxById.get(edge.from);
    const b = boxById.get(edge.to);
    if (!a || !b || a.node.id === b.node.id) continue;
    const { fromSide, toSide, archOver = false } = chooseAttachmentSides(a, b, boxes);
    metas.push({
      edge,
      a,
      b,
      fromSide,
      toSide,
      archOver,
      start: { x: 0, y: 0 },
      end: { x: 0, y: 0 },
    });
  }

  // Spread ports evenly along each (node, side) ordered by the opposite node's coordinate to avoid crossings.
  type PortSlot = { meta: EdgeMeta; isStart: boolean; otherCoord: number };
  const portGroups = new Map<string, { nodeId: string; side: Side; slots: PortSlot[] }>();
  const addSlot = (nodeId: string, side: Side, slot: PortSlot) => {
    const key = `${nodeId}\0${side}`;
    let group = portGroups.get(key);
    if (!group) {
      group = { nodeId, side, slots: [] };
      portGroups.set(key, group);
    }
    group.slots.push(slot);
  };

  for (const meta of metas) {
    const ax = meta.a.x + meta.a.width / 2;
    const ay = meta.a.y + meta.a.height / 2;
    const bx = meta.b.x + meta.b.width / 2;
    const by = meta.b.y + meta.b.height / 2;
    addSlot(meta.a.node.id, meta.fromSide, {
      meta,
      isStart: true,
      otherCoord: meta.fromSide === 'top' || meta.fromSide === 'bottom' ? bx : by,
    });
    addSlot(meta.b.node.id, meta.toSide, {
      meta,
      isStart: false,
      otherCoord: meta.toSide === 'top' || meta.toSide === 'bottom' ? ax : ay,
    });
  }

  for (const { nodeId, side, slots } of portGroups.values()) {
    const box = boxById.get(nodeId)!;
    slots.sort((s1, s2) => s1.otherCoord - s2.otherCoord);
    const count = slots.length;
    const isHorizontalSide = side === 'top' || side === 'bottom';
    const sideLen = isHorizontalSide ? box.width : box.height;
    const usable = Math.min(sideLen * 0.66, Math.max(0, count - 1) * 24);
    slots.forEach((slot, idx) => {
      const delta = count === 1 ? 0 : -usable / 2 + (usable * idx) / (count - 1);
      const pt: Point = isHorizontalSide
        ? {
          x: Math.round(box.x + box.width / 2 + delta),
          y: side === 'top' ? box.y : box.y + box.height,
        }
        : {
          x: side === 'left' ? box.x : box.x + box.width,
          y: Math.round(box.y + box.height / 2 + delta),
        };
      if (slot.isStart) slot.meta.start = pt;
      else slot.meta.end = pt;
    });
  }

  // Track horizontal & vertical channel usage so parallel edges run cleanly side by side.
  const usedHorizontalChannels = new Map<number, number>();
  const usedCorridorChannels = new Map<number, number>();

  const claimHorizontalLane = (baseY: number, bandHalfHeight: number): number => {
    const bucket = Math.round(baseY / 28);
    const count = usedHorizontalChannels.get(bucket) ?? 0;
    usedHorizontalChannels.set(bucket, count + 1);
    const step = count === 0 ? 0 : (count % 2 === 1 ? 1 : -1) * Math.ceil(count / 2) * 11;
    const clamped = Math.max(-bandHalfHeight, Math.min(bandHalfHeight, step));
    return Math.round(baseY + clamped);
  };

  const claimCorridorX = (baseX: number): number => {
    const bucket = Math.round(baseX / 24);
    const count = usedCorridorChannels.get(bucket) ?? 0;
    usedCorridorChannels.set(bucket, count + 1);
    const step = count === 0 ? 0 : (count % 2 === 1 ? 1 : -1) * Math.ceil(count / 2) * 10;
    return Math.round(baseX + step);
  };

  const allExpandedObstacles = boxes.map(box => ({
    id: box.node.id,
    rect: {
      x: box.x - margin,
      y: box.y - margin,
      width: box.width + margin * 2,
      height: box.height + margin * 2,
    },
  }));

  const results: PositionedClassEdge[] = [];

  for (const meta of metas) {
    const { start, end, fromSide, toSide, archOver, a, b } = meta;
    const obstacles = allExpandedObstacles
      .filter(o => o.id !== a.node.id && o.id !== b.node.id)
      .map(o => o.rect);

    let pts: Point[];

    if (archOver) {
      // Same-row cards separated by an obstacle: route cleanly above both cards.
      const baseTopY = Math.min(a.y, b.y) - 24;
      const channelY = claimHorizontalLane(baseTopY, 22);
      pts = [
        start,
        { x: start.x, y: channelY },
        { x: end.x, y: channelY },
        end,
      ];
    } else if ((fromSide === 'bottom' && toSide === 'top') || (fromSide === 'top' && toSide === 'bottom')) {
      const goingDown = fromSide === 'bottom';
      const verticalSpan = Math.abs(end.y - start.y);
      const rawMidY = Math.round((start.y + end.y) / 2);
      const midY = claimHorizontalLane(rawMidY, Math.max(10, Math.min(24, verticalSpan / 2 - 14)));
      const direct: Point[] = [
        start,
        { x: start.x, y: midY },
        { x: end.x, y: midY },
        end,
      ];

      const blocked = findBlockingObstacles(direct, obstacles);
      if (!blocked.length) {
        pts = direct;
      } else {
        // Detour around intermediate obstacles through the nearest clear vertical corridor.
        const minObsX = Math.min(...blocked.map(r => r.x));
        const maxObsRight = Math.max(...blocked.map(r => r.x + r.width));
        const leftCandidate = minObsX - 10;
        const rightCandidate = maxObsRight + 10;

        const exitY = goingDown ? start.y + 20 : start.y - 20;
        const enterY = goingDown ? end.y - 20 : end.y + 20;

        const makeDetour = (cx: number): Point[] => [
          start,
          { x: start.x, y: exitY },
          { x: cx, y: exitY },
          { x: cx, y: enterY },
          { x: end.x, y: enterY },
          end,
        ];

        // Try candidate corridors on both sides and choose the clearest & shortest one.
        const candidates = [
          leftCandidate,
          rightCandidate,
          leftCandidate - 24,
          rightCandidate + 24,
        ];
        const avgX = (start.x + end.x) / 2;
        let bestPts = makeDetour(claimCorridorX(Math.abs(leftCandidate - avgX) <= Math.abs(rightCandidate - avgX) ? leftCandidate : rightCandidate));
        let bestScore = Infinity;

        for (const rawCx of candidates) {
          const cx = claimCorridorX(rawCx);
          const trial = makeDetour(cx);
          const hits = findBlockingObstacles(trial, obstacles).length;
          const dist = Math.abs(cx - start.x) + Math.abs(cx - end.x);
          const score = hits * 10_000 + dist;
          if (score < bestScore) {
            bestScore = score;
            bestPts = trial;
          }
        }
        pts = bestPts;
      }
    } else {
      // Horizontal (right -> left or left -> right).
      const midX = Math.round((start.x + end.x) / 2);
      const direct: Point[] = [
        start,
        { x: midX, y: start.y },
        { x: midX, y: end.y },
        end,
      ];
      if (!findBlockingObstacles(direct, obstacles).length) {
        pts = direct;
      } else {
        const channelY = claimHorizontalLane(Math.min(a.y, b.y) - 24, 20);
        pts = [
          start,
          { x: start.x + (fromSide === 'right' ? 16 : -16), y: start.y },
          { x: start.x + (fromSide === 'right' ? 16 : -16), y: channelY },
          { x: end.x + (toSide === 'left' ? -16 : 16), y: channelY },
          { x: end.x + (toSide === 'left' ? -16 : 16), y: end.y },
          end,
        ];
      }
    }

    const label = pickLabelAnchor(pts);
    results.push({
      edge: meta.edge,
      path: polylineToRoundedSvgPath(pts, 8),
      labelX: label.x,
      labelY: label.y,
    });
  }

  return results;
}

export function layoutClassDiagram(
  diagram: ClassDiagram,
  options: ClassDiagramLayoutOptions = {},
): ClassDiagramLayout {
  const showDepends = options.showDepends ?? true;
  const nodeOffsets = options.nodeOffsets;

  if (!diagram.nodes.length) {
    return { width: 640, height: 320, groups: [], nodes: [], edges: [] };
  }

  const visibleEdges = showDepends
    ? diagram.edges
    : diagram.edges.filter(e => e.kind !== 'depends');

  // When `depends` edges are hidden, also hide context-only nodes that have no remaining connections.
  let visibleNodes: ClassDiagramNode[];
  if (showDepends) {
    visibleNodes = diagram.nodes;
  } else {
    const connectedIds = new Set<string>();
    for (const e of visibleEdges) {
      connectedIds.add(e.from);
      connectedIds.add(e.to);
    }
    visibleNodes = diagram.nodes.filter(n => n.status !== 'context' || connectedIds.has(n.id));
  }

  const components = findConnectedComponents(visibleNodes, visibleEdges);
  const prodComponents: ClassDiagramNode[][] = [];
  const testComponents: ClassDiagramNode[][] = [];
  const prodSingletons: ClassDiagramNode[] = [];
  const testSingletons: ClassDiagramNode[] = [];

  for (const comp of components) {
    const allTest = comp.every(isTestNode);
    if (comp.length === 1) {
      if (allTest) testSingletons.push(comp[0]);
      else prodSingletons.push(comp[0]);
    } else if (allTest) {
      testComponents.push(comp);
    } else {
      prodComponents.push(comp);
    }
  }

  // Largest / most changed components first.
  const compScore = (comp: ClassDiagramNode[]) => {
    const changedCount = comp.filter(n => n.status !== 'context').length;
    return changedCount * 100 + comp.length;
  };
  prodComponents.sort((a, b) => compScore(b) - compScore(a) || a[0].name.localeCompare(b[0].name));
  testComponents.sort((a, b) => compScore(b) - compScore(a) || a[0].name.localeCompare(b[0].name));
  prodSingletons.sort((a, b) => statusOrder(a.status) - statusOrder(b.status) || a.name.localeCompare(b.name));
  testSingletons.sort((a, b) => statusOrder(a.status) - statusOrder(b.status) || a.name.localeCompare(b.name));

  const padX = 56;
  const padY = 48;
  const compGapX = 84;
  const compGapY = 82;
  const singleGapX = 48;
  const singleGapY = 52;
  const prodMaxWidth = 1950;
  const testMaxWidth = 1000;
  const groupPadX = 22;
  const groupHeaderH = 34;
  const groupPadBottom = 22;

  const positioned: PositionedClassNode[] = [];
  const mixedTestNodeIds = new Set<string>();
  const testGroupNodeIds = new Set<string>();

  // 1. Production zone (left): primarily one horizontal row, wrapping down only when exceeding prodMaxWidth.
  let prodX = padX;
  let prodY = padY;
  let prodBandH = 0;
  let prodMaxRight = padX;

  for (const comp of prodComponents) {
    const compIds = new Set(comp.map(n => n.id));
    const compEdges = visibleEdges.filter(e => compIds.has(e.from) && compIds.has(e.to));
    const laid = layoutComponent(comp, compEdges);

    if (prodX > padX && (prodX - padX) + laid.width > prodMaxWidth) {
      prodX = padX;
      prodY += prodBandH + compGapY;
      prodBandH = 0;
    }

    for (const box of laid.nodes) {
      positioned.push({
        ...box,
        x: box.x + prodX,
        y: box.y + prodY,
      });
      if (isTestNode(box.node)) {
        mixedTestNodeIds.add(box.node.id);
      }
    }
    prodMaxRight = Math.max(prodMaxRight, prodX + laid.width);
    prodX += laid.width + compGapX;
    prodBandH = Math.max(prodBandH, laid.height);
  }

  for (const node of prodSingletons) {
    const m = measureNode(node);
    if (prodX > padX && (prodX - padX) + m.width > prodMaxWidth) {
      prodX = padX;
      prodY += prodBandH + singleGapY;
      prodBandH = 0;
    }
    positioned.push({
      node,
      x: prodX,
      y: prodY,
      ...m,
    });
    prodMaxRight = Math.max(prodMaxRight, prodX + m.width);
    prodX += m.width + singleGapX;
    prodBandH = Math.max(prodBandH, m.height);
  }

  // 2. Test zone: a single unified group positioned cleanly to the right of the entire production zone.
  if (testComponents.length > 0 || testSingletons.length > 0) {
    const groupInnerStartX = prodMaxRight > padX
      ? prodMaxRight + compGapX + groupPadX
      : padX + groupPadX;
    const groupInnerStartY = padY + groupHeaderH;
    let testX = groupInnerStartX;
    let testY = groupInnerStartY;
    let testBandH = 0;

    for (const comp of testComponents) {
      const compIds = new Set(comp.map(n => n.id));
      const compEdges = visibleEdges.filter(e => compIds.has(e.from) && compIds.has(e.to));
      const laid = layoutComponent(comp, compEdges);

      if (testX > groupInnerStartX && (testX - groupInnerStartX) + laid.width > testMaxWidth) {
        testX = groupInnerStartX;
        testY += testBandH + compGapY;
        testBandH = 0;
      }

      for (const box of laid.nodes) {
        positioned.push({
          ...box,
          x: box.x + testX,
          y: box.y + testY,
        });
        testGroupNodeIds.add(box.node.id);
      }
      testX += laid.width + compGapX;
      testBandH = Math.max(testBandH, laid.height);
    }

    for (const node of testSingletons) {
      const m = measureNode(node);
      if (testX > groupInnerStartX && (testX - groupInnerStartX) + m.width > testMaxWidth) {
        testX = groupInnerStartX;
        testY += testBandH + singleGapY;
        testBandH = 0;
      }
      positioned.push({
        node,
        x: testX,
        y: testY,
        ...m,
      });
      testGroupNodeIds.add(node.id);
      testX += m.width + singleGapX;
      testBandH = Math.max(testBandH, m.height);
    }
  }

  // Apply user drag offsets if present (clamp dragged card so it never shifts siblings).
  const finalNodes = nodeOffsets
    ? positioned.map(box => {
      const off = nodeOffsets[box.node.id];
      if (!off) return box;
      return {
        ...box,
        x: Math.max(24, Math.round(box.x + off.dx)),
        y: Math.max(24, Math.round(box.y + off.dy)),
      };
    })
    : positioned;

  // Build soft light-green test group frames from final node coordinates (follows card drags).
  const groups: PositionedClassGroup[] = [];
  if (testGroupNodeIds.size > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const box of finalNodes) {
      if (!testGroupNodeIds.has(box.node.id)) continue;
      minX = Math.min(minX, box.x);
      minY = Math.min(minY, box.y);
      maxX = Math.max(maxX, box.x + box.width);
      maxY = Math.max(maxY, box.y + box.height);
    }
    if (Number.isFinite(minX)) {
      groups.push({
        id: 'group-tests',
        kind: 'test',
        label: testGroupNodeIds.size > 1 ? `Tests (${testGroupNodeIds.size})` : 'Test',
        x: minX - groupPadX,
        y: minY - groupHeaderH,
        width: (maxX - minX) + groupPadX * 2,
        height: (maxY - minY) + groupHeaderH + groupPadBottom,
      });
    }
  }

  for (const box of finalNodes) {
    if (!mixedTestNodeIds.has(box.node.id)) continue;
    groups.push({
      id: `group-test-${box.node.id}`,
      kind: 'test',
      label: 'Test',
      x: box.x - 14,
      y: box.y - 26,
      width: box.width + 28,
      height: box.height + 40,
    });
  }

  const routedEdges = routeClassDiagramEdges(finalNodes, visibleEdges);

  let maxRight = 640;
  let maxBottom = 320;
  for (const box of finalNodes) {
    maxRight = Math.max(maxRight, box.x + box.width + padX);
    maxBottom = Math.max(maxBottom, box.y + box.height + padY);
  }
  for (const group of groups) {
    maxRight = Math.max(maxRight, group.x + group.width + padX);
    maxBottom = Math.max(maxBottom, group.y + group.height + padY);
  }

  return {
    width: maxRight,
    height: maxBottom,
    groups,
    nodes: finalNodes,
    edges: routedEdges,
  };
}
