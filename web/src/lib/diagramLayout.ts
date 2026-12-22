import type { ELK, ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api.js';
import type { ClassDiagramEdge, ClassDiagramMember, ClassDiagramNode } from '../api.ts';
import type { VisibleDiagram } from './diagramRelations.ts';

export type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
export type Offset = { dx: number; dy: number };

export interface PositionedCard {
  frameId: string | null;
  node: ClassDiagramNode;
  members: ClassDiagramMember[];
  foldedMembers: number;
  expandable: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

type MeasuredCard = Omit<PositionedCard, 'frameId' | 'x' | 'y'>;

export interface PositionedEdge {
  edge: ClassDiagramEdge;
  points: Point[];
}

export interface PositionedBundle {
  id: string;
  from: string;
  to: string;
  edges: ClassDiagramEdge[];
  points: Point[];
}

export interface PositionedFrame {
  id: string;
  label: string;
  isTest: boolean;
  folded: boolean;
  changedCards: number;
  contextCards: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ClassDiagramLayout {
  width: number;
  height: number;
  frames: PositionedFrame[];
  cards: PositionedCard[];
  edges: PositionedEdge[];
  bundles: PositionedBundle[];
}

export type CardGrouping = 'module' | 'package' | 'none';

export interface ClassDiagramLayoutOptions {
  grouping: CardGrouping;
  expandedIds: ReadonlySet<string>;
  foldedGroupIds: ReadonlySet<string>;
}

export const CARD_HEADER_HEIGHT = 54;
export const MEMBER_HEIGHT = 19;
const MEMBER_PADDING = 6;
const FOLDED_MEMBER_COUNT = 8;
const CONTEXT_FOLDED_MEMBER_COUNT = 4;
const CANVAS_PADDING = 48;
export const FRAME_HEADER_HEIGHT = 44;
export const FRAME_LABEL_SIZE = 21;
export const FOLDED_FRAME_LABEL_SIZE = 17;
const FRAME_LABEL_INSET = 36;
const MONO_COLUMN_RATIO = 0.62;
const FOLDED_FRAME_HEIGHT = 78;

const LAYOUT_OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'DOWN',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.aspectRatio': '1.7',
  'elk.padding': `[top=${CANVAS_PADDING},left=${CANVAS_PADDING},bottom=${CANVAS_PADDING},right=${CANVAS_PADDING}]`,
  'elk.spacing.nodeNode': '32',
  'elk.spacing.edgeNode': '18',
  'elk.spacing.edgeEdge': '11',
  'elk.spacing.componentComponent': '56',
  'elk.layered.spacing.nodeNodeBetweenLayers': '52',
  'elk.layered.spacing.edgeNodeBetweenLayers': '20',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '11',
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
};

const FULL_WIDTH = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/u;
const columnsOf = (character: string) => (FULL_WIDTH.test(character) ? 1.75 : 1);

export function textColumns(text: string): number {
  return [...text].reduce((columns, character) => columns + columnsOf(character), 0);
}

export function truncateToColumns(text: string, limit: number): string {
  if (textColumns(text) <= limit) return text;
  let columns = 1;
  let kept = '';
  for (const character of text) {
    columns += columnsOf(character);
    if (columns > limit) break;
    kept += character;
  }
  return `${kept}…`;
}

let elk: Promise<ELK> | null = null;

function loadElk(): Promise<ELK> {
  elk ??= import('elkjs/lib/elk.bundled.js').then(module => new module.default());
  elk.catch(() => {
    elk = null;
  });
  return elk;
}

export function foldMembers(node: ClassDiagramNode, expanded: boolean): Pick<PositionedCard, 'members' | 'foldedMembers' | 'expandable'> {
  const limit = Math.max(
    node.status === 'context' ? CONTEXT_FOLDED_MEMBER_COUNT : FOLDED_MEMBER_COUNT,
    node.members.filter(member => member.changed).length,
  );
  const expandable = node.members.length > limit;
  if (expanded || !expandable) return { members: node.members, foldedMembers: 0, expandable };
  const members = [...node.members]
    .sort((a, b) => Number(b.changed) - Number(a.changed))
    .slice(0, limit);
  const shown = new Set(members);
  return {
    members: node.members.filter(member => shown.has(member)),
    foldedMembers: node.members.length - members.length,
    expandable,
  };
}

function measureCard(node: ClassDiagramNode, expanded: boolean): MeasuredCard {
  const folded = foldMembers(node, expanded);
  const memberWidth = Math.max(0, ...folded.members.map(member => textColumns(member.signature) * 6.7 + 40));
  const titleWidth = Math.max(textColumns(node.name) * 7.9 + 28, node.stereotype.length * 6 + 84);
  const rows = folded.members.length + (folded.expandable ? 1 : 0);
  return {
    node,
    ...folded,
    width: Math.round(Math.max(190, titleWidth, Math.min(340, memberWidth))),
    height: CARD_HEADER_HEIGHT + (rows ? rows * MEMBER_HEIGHT + MEMBER_PADDING * 2 : 0),
  };
}

export function moduleOf(path: string): string {
  return /^(.+?)\/src\//.exec(path)?.[1] ?? '(root)';
}

export function groupOf(node: ClassDiagramNode, grouping: CardGrouping): { id: string; label: string } {
  const name = grouping === 'module' ? moduleOf(node.path) : node.packageName || '(default package)';
  return { id: `group:${node.isTest ? 'test' : 'main'}:${name}`, label: node.isTest ? `${name} · test` : name };
}

export function largestLabelSize({ label, width }: Pick<PositionedFrame, 'label' | 'width'>): number {
  return Math.floor((width - FRAME_LABEL_INSET) / (textColumns(`▾ ${label}`) * MONO_COLUMN_RATIO));
}

export async function layoutClassDiagram(
  diagram: VisibleDiagram,
  { grouping, expandedIds, foldedGroupIds }: ClassDiagramLayoutOptions,
): Promise<ClassDiagramLayout> {
  const measured = new Map(diagram.nodes.map(node => [node.id, measureCard(node, expandedIds.has(node.id))]));
  const groups = new Map<string, { label: string; isTest: boolean; cards: MeasuredCard[] }>();
  for (const card of measured.values()) {
    const { id, label } = groupOf(card.node, grouping);
    const group = groups.get(id) ?? { label, isTest: card.node.isTest, cards: [] };
    group.cards.push(card);
    groups.set(id, group);
  }
  const isFramed = grouping !== 'none' && groups.size > 1;
  const isFolded = (groupId: string) => isFramed && foldedGroupIds.has(groupId);
  const children: ElkNode[] = [...groups].flatMap(([id, { label, cards }]): ElkNode[] => {
    const labelWidth = (size: number) => Math.ceil(textColumns(`▾ ${label}`) * MONO_COLUMN_RATIO * size + FRAME_LABEL_INSET);
    if (isFolded(id)) return [{ id, width: Math.max(240, labelWidth(FOLDED_FRAME_LABEL_SIZE)), height: FOLDED_FRAME_HEIGHT }];
    const items = cards.map(({ node, width, height }) => ({ id: node.id, width, height }));
    if (!isFramed) return items;
    return [{
      id,
      children: items,
      layoutOptions: {
        'elk.padding': `[top=${FRAME_HEADER_HEIGHT + 8},left=18,bottom=18,right=18]`,
        'elk.nodeSize.constraints': 'MINIMUM_SIZE',
        'elk.nodeSize.minimum': `(${labelWidth(FRAME_LABEL_SIZE)},0)`,
      },
    }];
  });

  const endpointOf = new Map(diagram.nodes.map(node => {
    const groupId = groupOf(node, grouping).id;
    return [node.id, isFolded(groupId) ? groupId : node.id];
  }));
  const nodeById = new Map(diagram.nodes.map(node => [node.id, node]));
  const crossesFrames = ({ from, to }: ClassDiagramEdge) =>
    isFramed && groupOf(nodeById.get(from)!, grouping).id !== groupOf(nodeById.get(to)!, grouping).id;
  const placesTargetAbove = (edge: ClassDiagramEdge) =>
    (edge.kind === 'extends' || edge.kind === 'implements') && !crossesFrames(edge);
  const directEdges: ClassDiagramEdge[] = [];
  const bundled = new Map<string, Omit<PositionedBundle, 'points'>>();
  for (const edge of [...diagram.edges, ...diagram.impliedEdges]) {
    const from = endpointOf.get(edge.from)!;
    const to = endpointOf.get(edge.to)!;
    if (from === edge.from && to === edge.to) {
      if (diagram.edges.includes(edge)) directEdges.push(edge);
    } else if (from !== to) {
      const id = `${from}=>${to}`;
      const bundle = bundled.get(id) ?? { id, from, to, edges: [] };
      bundle.edges.push(edge);
      bundled.set(id, bundle);
    }
  }

  const engine = await loadElk();
  const root: ElkNode = await engine.layout({
    id: 'diagram',
    layoutOptions: LAYOUT_OPTIONS,
    children,
    edges: [
      ...directEdges.map(edge => ({
        id: edge.id,
        sources: [placesTargetAbove(edge) ? edge.to : edge.from],
        targets: [placesTargetAbove(edge) ? edge.from : edge.to],
      })),
      ...[...bundled.values()].map(({ id, from, to }) => ({ id, sources: [from], targets: [to] })),
    ],
  });

  const cards: PositionedCard[] = [];
  const frames: PositionedFrame[] = [];
  const origins = new Map<string, Point>([[root.id, { x: 0, y: 0 }]]);
  const place = (item: ElkNode, origin: Point, frameId: string | null) => {
    const x = origin.x + (item.x ?? 0);
    const y = origin.y + (item.y ?? 0);
    origins.set(item.id, { x, y });
    const card = measured.get(item.id);
    const group = groups.get(item.id);
    if (card) cards.push({ ...card, frameId, x, y });
    else if (group) {
      frames.push({
        id: item.id,
        label: group.label,
        isTest: group.isTest,
        folded: isFolded(item.id),
        changedCards: group.cards.filter(({ node }) => node.status !== 'context').length,
        contextCards: group.cards.filter(({ node }) => node.status === 'context').length,
        x,
        y,
        width: item.width ?? 0,
        height: item.height ?? 0,
      });
    }
    for (const child of item.children ?? []) place(child, { x, y }, item.id);
  };
  for (const child of root.children ?? []) place(child, { x: 0, y: 0 }, null);

  const routed = new Map(((root.edges ?? []) as Array<ElkExtendedEdge & { container?: string }>).map(edge => [edge.id, edge]));
  const routeOf = (id: string): Point[] | null => {
    const route = routed.get(id);
    const section = route?.sections?.[0];
    if (!section) return null;
    const origin = origins.get(route?.container ?? root.id) ?? { x: 0, y: 0 };
    return [section.startPoint, ...section.bendPoints ?? [], section.endPoint]
      .map(point => ({ x: point.x + origin.x, y: point.y + origin.y }));
  };
  const edges = directEdges.flatMap(edge => {
    const points = routeOf(edge.id);
    return points ? [{ edge, points: placesTargetAbove(edge) ? points.reverse() : points }] : [];
  });
  const bundles = [...bundled.values()].flatMap(bundle => {
    const points = routeOf(bundle.id);
    return points ? [{ ...bundle, points }] : [];
  });
  return { width: root.width ?? 0, height: root.height ?? 0, frames, cards, edges, bundles };
}

function borderPoint(box: Box, toward: Point): Point {
  const center = centerOf(box);
  const dx = toward.x - center.x;
  const dy = toward.y - center.y;
  if (!dx && !dy) return center;
  const ratio = Math.min(box.width / 2 / Math.abs(dx || Number.EPSILON), box.height / 2 / Math.abs(dy || Number.EPSILON));
  return { x: center.x + dx * ratio, y: center.y + dy * ratio };
}

const centerOf = (box: Box): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

export function boxesOf({ cards, frames }: Pick<ClassDiagramLayout, 'cards' | 'frames'>): Map<string, Box> {
  return new Map<string, Box>([
    ...cards.map(card => [card.node.id, card] as const),
    ...frames.filter(frame => frame.folded).map(frame => [frame.id, frame] as const),
  ]);
}

export function connectDirectly({ from, to }: { from: string; to: string }, boxes: ReadonlyMap<string, Box>): Point[] | null {
  const start = boxes.get(from);
  const end = boxes.get(to);
  return start && end ? [borderPoint(start, centerOf(end)), borderPoint(end, centerOf(start))] : null;
}

export function boundsOf({ width, height, frames, cards }: ClassDiagramLayout): Box {
  const boxes = [...frames, ...cards];
  const left = Math.min(0, ...boxes.map(box => box.x - CANVAS_PADDING));
  const top = Math.min(0, ...boxes.map(box => box.y - CANVAS_PADDING));
  const right = Math.max(width, ...boxes.map(box => box.x + box.width + CANVAS_PADDING));
  const bottom = Math.max(height, ...boxes.map(box => box.y + box.height + CANVAS_PADDING));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

const STILL: Offset = { dx: 0, dy: 0 };
const shift = <T extends Point>(item: T, { dx, dy }: Offset): T => ({ ...item, x: item.x + dx, y: item.y + dy });
const contains = (box: Box, { x, y }: Point) =>
  x >= box.x - 0.5 && x <= box.x + box.width + 0.5 && y >= box.y - 0.5 && y <= box.y + box.height + 0.5;

const runsVertically = (from: Point, to: Point) => Math.abs(to.x - from.x) <= Math.abs(to.y - from.y);

function borderCrossing(box: Box, inside: Point, outside: Point): Point {
  return runsVertically(inside, outside)
    ? { x: inside.x, y: Math.min(box.y + box.height, Math.max(box.y, outside.y)) }
    : { x: Math.min(box.x + box.width, Math.max(box.x, outside.x)), y: inside.y };
}

type MovedFrame = { frame: Box; offset: Offset };
type RouteStop = { point: Point; region: MovedFrame | undefined };

function stopsAlong(points: Point[], moved: ReadonlyArray<MovedFrame>): RouteStop[] {
  const regionOf = (point: Point) => moved.find(({ frame }) => contains(frame, point));
  return points.flatMap((point, index) => {
    const region = regionOf(point);
    const next = points[index + 1];
    const nextRegion = next && regionOf(next);
    if (!next || region === nextRegion) return [{ point, region }];
    return [
      { point, region },
      ...(region ? [{ point: borderCrossing(region.frame, point, next), region }] : []),
      ...(nextRegion ? [{ point: borderCrossing(nextRegion.frame, next, point), region: nextRegion }] : []),
    ];
  });
}

function connectStops(stops: RouteStop[], lane: number): Point[] | null {
  const route: Point[] = [];
  for (const [index, { point, region }] of stops.entries()) {
    const end = shift(point, region?.offset ?? STILL);
    const previous = stops[index - 1];
    if (previous && previous.region !== region) {
      const start = shift(previous.point, previous.region?.offset ?? STILL);
      const spansFrames = Boolean(previous.region && region);
      const along = spansFrames || runsVertically(previous.point, point) ? 'y' : 'x';
      const turnsBack = (end[along] - start[along]) * (point[along] - previous.point[along]) < 0;
      if (turnsBack) return null;
      const turn = start[along] + (end[along] - start[along]) * lane;
      route.push({ ...start, [along]: turn }, { ...end, [along]: turn });
    }
    route.push(end);
  }
  return route.filter((point, index) => index === 0 || Math.hypot(point.x - route[index - 1].x, point.y - route[index - 1].y) > 0.01);
}

function followFrames(points: Point[], moved: ReadonlyArray<MovedFrame>, lane: number): Point[] | null {
  const stops = stopsAlong(points, moved);
  return connectStops(stops, lane) ?? connectStops(stops.filter(stop => stop.region), lane);
}

export function moveBoxes(layout: ClassDiagramLayout, offsets: Readonly<Record<string, Offset>>): ClassDiagramLayout {
  if (!Object.keys(offsets).length) return layout;
  const offsetOf = (id: string | null) => (id === null ? STILL : offsets[id] ?? STILL);
  const frames = layout.frames.map(frame => shift(frame, offsetOf(frame.id)));
  const cards = layout.cards.map(card => shift(shift(card, offsetOf(card.frameId)), offsetOf(card.node.id)));
  const boxes = boxesOf({ cards, frames });
  const originalFrames = new Map(layout.frames.map(frame => [frame.id, frame]));
  const frameIdOf = new Map<string, string | null>([
    ...layout.cards.map(card => [card.node.id, card.frameId] as const),
    ...layout.frames.map(frame => [frame.id, frame.id] as const),
  ]);
  const movedCardIds = new Set(layout.cards.filter(card => offsets[card.node.id]).map(card => card.node.id));
  const reroute = <T extends { points: Point[] }>(line: T, ends: { from: string; to: string }, index: number): T => {
    if (movedCardIds.has(ends.from) || movedCardIds.has(ends.to)) {
      return { ...line, points: connectDirectly(ends, boxes) ?? line.points };
    }
    const frameIds = [...new Set([frameIdOf.get(ends.from), frameIdOf.get(ends.to)])].filter(id => id != null);
    if (!frameIds.some(id => offsets[id])) return line;
    if (frameIds.length === 1 && frameIdOf.get(ends.from) === frameIdOf.get(ends.to)) {
      return { ...line, points: line.points.map(point => shift(point, offsetOf(frameIds[0]))) };
    }
    const moved = frameIds.map(id => ({ frame: originalFrames.get(id)!, offset: offsetOf(id) }));
    const points = followFrames(line.points, moved, 0.25 + 0.5 * ((index * 0.618) % 1)) ?? connectDirectly(ends, boxes);
    return { ...line, points: points ?? line.points };
  };
  return {
    ...layout,
    frames,
    cards,
    edges: layout.edges.map((line, index) => reroute(line, line.edge, index)),
    bundles: layout.bundles.map((line, index) => reroute(line, line, index)),
  };
}

export function roundedPath(points: ReadonlyArray<Point>, radius = 7): string {
  const [first, ...rest] = points;
  if (!first) return '';
  const parts = [`M ${first.x} ${first.y}`];
  rest.forEach((corner, index) => {
    const next = rest[index + 1];
    if (!next) {
      parts.push(`L ${corner.x} ${corner.y}`);
      return;
    }
    const previous = points[index];
    const incoming = Math.hypot(corner.x - previous.x, corner.y - previous.y);
    const outgoing = Math.hypot(next.x - corner.x, next.y - corner.y);
    const bend = Math.min(radius, incoming / 2, outgoing / 2);
    if (bend < 1) {
      parts.push(`L ${corner.x} ${corner.y}`);
      return;
    }
    const enter = { x: corner.x + (previous.x - corner.x) / incoming * bend, y: corner.y + (previous.y - corner.y) / incoming * bend };
    const leave = { x: corner.x + (next.x - corner.x) / outgoing * bend, y: corner.y + (next.y - corner.y) / outgoing * bend };
    parts.push(`L ${enter.x} ${enter.y}`, `Q ${corner.x} ${corner.y} ${leave.x} ${leave.y}`);
  });
  return parts.join(' ');
}

export function labelPoint(points: ReadonlyArray<Point>): Point {
  let longest = 0;
  let middle = points[0] ?? { x: 0, y: 0 };
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length > longest) {
      longest = length;
      middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
  }
  return middle;
}
