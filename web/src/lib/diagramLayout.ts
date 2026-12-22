import type { ELK, ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api.js';
import type { ClassDiagramEdge, ClassDiagramMember, ClassDiagramNode } from '../api.ts';
import type { VisibleDiagram } from './diagramRelations.ts';

export type Point = { x: number; y: number };
export type CardOffset = { dx: number; dy: number };

export interface PositionedCard {
  node: ClassDiagramNode;
  members: ClassDiagramMember[];
  foldedMembers: number;
  expandable: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PositionedEdge {
  edge: ClassDiagramEdge;
  points: Point[];
}

export interface PositionedPackage {
  id: string;
  label: string;
  isTest: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ClassDiagramLayout {
  width: number;
  height: number;
  packages: PositionedPackage[];
  cards: PositionedCard[];
  edges: PositionedEdge[];
}

export interface ClassDiagramLayoutOptions {
  framePackages: boolean;
  expandedIds: ReadonlySet<string>;
}

export const CARD_HEADER_HEIGHT = 54;
export const MEMBER_HEIGHT = 19;
const MEMBER_PADDING = 6;
const FOLDED_MEMBER_COUNT = 8;
const CONTEXT_FOLDED_MEMBER_COUNT = 4;
const CANVAS_PADDING = 48;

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

function measureCard(node: ClassDiagramNode, expanded: boolean): Omit<PositionedCard, 'x' | 'y'> {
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

const pointsToParent = (edge: ClassDiagramEdge) => edge.kind === 'extends' || edge.kind === 'implements';

export async function layoutClassDiagram(
  diagram: VisibleDiagram,
  { framePackages, expandedIds }: ClassDiagramLayoutOptions,
): Promise<ClassDiagramLayout> {
  const measured = new Map(diagram.nodes.map(node => [node.id, measureCard(node, expandedIds.has(node.id))]));
  const packages = new Map<string, { label: string; isTest: boolean; children: ElkNode[] }>();
  const children: ElkNode[] = [];
  for (const [id, { node, width, height }] of measured) {
    const child = { id, width, height };
    if (!framePackages) {
      children.push(child);
      continue;
    }
    const packageId = `package:${node.isTest ? 'test' : 'main'}:${node.packageName}`;
    const frame = packages.get(packageId) ?? { label: node.packageName || '(default package)', isTest: node.isTest, children: [] };
    frame.children.push(child);
    packages.set(packageId, frame);
  }
  for (const [id, frame] of packages) {
    children.push({
      id,
      children: frame.children,
      layoutOptions: {
        'elk.padding': '[top=40,left=18,bottom=18,right=18]',
        'elk.nodeSize.constraints': 'MINIMUM_SIZE',
        'elk.nodeSize.minimum': `(${Math.round(textColumns(frame.label) * 6.8 + 36)},0)`,
      },
    });
  }

  const engine = await loadElk();
  const root: ElkNode = await engine.layout({
    id: 'diagram',
    layoutOptions: LAYOUT_OPTIONS,
    children,
    edges: diagram.edges.map(edge => ({
      id: edge.id,
      sources: [pointsToParent(edge) ? edge.to : edge.from],
      targets: [pointsToParent(edge) ? edge.from : edge.to],
    })),
  });

  const cards: PositionedCard[] = [];
  const frames: PositionedPackage[] = [];
  const origins = new Map<string, Point>([[root.id, { x: 0, y: 0 }]]);
  const place = (item: ElkNode, origin: Point) => {
    const x = origin.x + (item.x ?? 0);
    const y = origin.y + (item.y ?? 0);
    origins.set(item.id, { x, y });
    const card = measured.get(item.id);
    const frame = packages.get(item.id);
    if (card) cards.push({ ...card, x, y });
    else if (frame) {
      frames.push({ id: item.id, label: frame.label, isTest: frame.isTest, x, y, width: item.width ?? 0, height: item.height ?? 0 });
    }
    for (const child of item.children ?? []) place(child, { x, y });
  };
  for (const child of root.children ?? []) place(child, { x: 0, y: 0 });

  const routed = new Map(((root.edges ?? []) as Array<ElkExtendedEdge & { container?: string }>).map(edge => [edge.id, edge]));
  const edges = diagram.edges.flatMap(edge => {
    const route = routed.get(edge.id);
    const section = route?.sections?.[0];
    if (!section) return [];
    const origin = origins.get(route?.container ?? root.id) ?? { x: 0, y: 0 };
    const points = [section.startPoint, ...section.bendPoints ?? [], section.endPoint]
      .map(point => ({ x: point.x + origin.x, y: point.y + origin.y }));
    return [{ edge, points: pointsToParent(edge) ? points.reverse() : points }];
  });
  return { width: root.width ?? 0, height: root.height ?? 0, packages: frames, cards, edges };
}

function borderPoint(card: PositionedCard, toward: Point): Point {
  const center = { x: card.x + card.width / 2, y: card.y + card.height / 2 };
  const dx = toward.x - center.x;
  const dy = toward.y - center.y;
  if (!dx && !dy) return center;
  const ratio = Math.min(card.width / 2 / Math.abs(dx || Number.EPSILON), card.height / 2 / Math.abs(dy || Number.EPSILON));
  return { x: center.x + dx * ratio, y: center.y + dy * ratio };
}

export function connectDirectly(edge: ClassDiagramEdge, cards: ReadonlyMap<string, PositionedCard>): PositionedEdge | null {
  const from = cards.get(edge.from);
  const to = cards.get(edge.to);
  if (!from || !to) return null;
  const centerOf = (card: PositionedCard) => ({ x: card.x + card.width / 2, y: card.y + card.height / 2 });
  return { edge, points: [borderPoint(from, centerOf(to)), borderPoint(to, centerOf(from))] };
}

export function moveCards(layout: ClassDiagramLayout, offsets: Readonly<Record<string, CardOffset>>): ClassDiagramLayout {
  if (!Object.keys(offsets).length) return layout;
  const cards = layout.cards.map(card => {
    const offset = offsets[card.node.id];
    return offset ? { ...card, x: card.x + offset.dx, y: card.y + offset.dy } : card;
  });
  const cardById = new Map(cards.map(card => [card.node.id, card]));
  const edges = layout.edges.map(positioned => {
    const { edge } = positioned;
    if (!offsets[edge.from] && !offsets[edge.to]) return positioned;
    return connectDirectly(edge, cardById) ?? positioned;
  });
  return { ...layout, cards, edges };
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
