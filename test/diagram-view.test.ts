import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClassDiagram, ClassDiagramEdge, ClassDiagramEdgeKind, ClassDiagramNode } from '../web/src/api.ts';
import {
  connectDirectly,
  foldMembers,
  labelPoint,
  layoutClassDiagram,
  moveCards,
  roundedPath,
  textColumns,
  truncateToColumns,
} from '../web/src/lib/diagramLayout.ts';
import { selectKeyRelations, selectVisibleDiagram } from '../web/src/lib/diagramRelations.ts';

const node = (id: string, overrides: Partial<ClassDiagramNode> = {}): ClassDiagramNode => ({
  id,
  name: id,
  stereotype: 'class',
  packageName: 'demo',
  path: `src/${id}.kt`,
  line: 0,
  character: 6,
  status: 'modified',
  isTest: false,
  members: [],
  ...overrides,
});

const edge = (from: string, kind: ClassDiagramEdgeKind, to: string, changed = false): ClassDiagramEdge => ({
  id: `${from}->${to}:${kind}`, from, to, kind, via: [], line: 0, character: 0, changed,
});

const diagram = (nodes: ClassDiagramNode[], edges: ClassDiagramEdge[]): ClassDiagram => ({
  kind: 'class', revision: '7'.repeat(40), side: 'after', nodes, edges, omittedTypes: [], unansweredLookups: 0,
});

const ids = (items: ReadonlyArray<{ id: string }>) => items.map(item => item.id).sort();

test('key relations drop only weak lines that stronger lines already explain', () => {
  const selected = selectKeyRelations([
    edge('Screen', 'uses', 'State'),
    edge('Screen', 'signature', 'ViewModel'),
    edge('ViewModel', 'holds', 'State'),
    edge('ViewModel', 'holds', 'Repo'),
    edge('RoomRepo', 'implements', 'Repo'),
    edge('Graph', 'holds', 'ViewModel'),
    edge('Graph', 'holds', 'Repo'),
    edge('Graph', 'uses', 'RoomRepo'),
    edge('A', 'uses', 'B'),
    edge('B', 'uses', 'A'),
  ]);
  assert.deepEqual(ids(selected), [
    'A->B:uses', 'B->A:uses', 'Graph->Repo:holds', 'Graph->RoomRepo:uses', 'Graph->ViewModel:holds',
    'RoomRepo->Repo:implements', 'Screen->ViewModel:signature', 'ViewModel->Repo:holds', 'ViewModel->State:holds',
  ]);
});

test('hiding tests reports them, drops context only they need, and never empties a test-only change', () => {
  const change = diagram(
    [node('Store'), node('StoreTest', { isTest: true }), node('Fixture', { status: 'context' })],
    [edge('StoreTest', 'uses', 'Store'), edge('StoreTest', 'holds', 'Fixture')],
  );
  const hidden = selectVisibleDiagram(change, { showTests: false, showAllRelations: false });
  assert.deepEqual(ids(hidden.nodes), ['Store']);
  assert.equal(hidden.hiddenTests, 1);
  assert.deepEqual(ids(selectVisibleDiagram(change, { showTests: true, showAllRelations: false }).nodes), ['Fixture', 'Store', 'StoreTest']);

  const testOnly = diagram([node('StoreTest', { isTest: true })], []);
  assert.deepEqual(ids(selectVisibleDiagram(testOnly, { showTests: false, showAllRelations: false }).nodes), ['StoreTest']);
});

test('implied relations stay available until all relations are shown', () => {
  const change = diagram(
    [node('A'), node('B'), node('C')],
    [edge('A', 'holds', 'B'), edge('B', 'holds', 'C'), edge('A', 'uses', 'C')],
  );
  assert.deepEqual(ids(selectVisibleDiagram(change, { showTests: false, showAllRelations: false }).impliedEdges), ['A->C:uses']);
  const all = selectVisibleDiagram(change, { showTests: false, showAllRelations: true });
  assert.equal(all.edges.length, 3);
  assert.deepEqual(all.impliedEdges, []);
});

const member = (name: string, changed = false) => ({
  kind: 'method' as const, name, signature: `${name}()`, visibility: 'public' as const, line: 1, character: 1, changed,
});

test('folded cards keep changed members in source order and count the rest', () => {
  const members = Array.from({ length: 12 }, (_, i) => member(`m${i}`, i === 11));
  const folded = foldMembers(node('Store', { members }), false);
  assert.deepEqual(folded.members.map(({ name }) => name), ['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm11']);
  assert.equal(folded.foldedMembers, 4);
  assert.equal(foldMembers(node('Store', { members }), true).members.length, 12);
  const allChanged = members.map(item => ({ ...item, changed: true }));
  assert.equal(foldMembers(node('Store', { members: allChanged }), false).foldedMembers, 0);
  assert.equal(foldMembers(node('Dao', { status: 'context', members }), false).members.length, 4);
});

test('layout places users and contracts above, avoids overlaps, frames packages, and follows moved cards', async () => {
  const change = diagram(
    [
      node('Screen', { packageName: 'ui' }), node('ViewModel', { packageName: 'ui' }), node('Repo', { packageName: 'data' }),
      node('RoomRepo', { packageName: 'data', members: Array.from({ length: 6 }, (_, i) => member(`m${i}`)) }), node('Alone'),
    ],
    [edge('Screen', 'signature', 'ViewModel'), edge('ViewModel', 'holds', 'Repo'), edge('RoomRepo', 'implements', 'Repo')],
  );
  const visible = selectVisibleDiagram(change, { showTests: false, showAllRelations: false });
  for (const framePackages of [false, true]) {
    const layout = await layoutClassDiagram(visible, { framePackages, expandedIds: new Set() });
    const card = (id: string) => layout.cards.find(candidate => candidate.node.id === id)!;
    assert.equal(layout.cards.length, 5);
    assert.equal(layout.packages.length, framePackages ? 3 : 0);
    assert.ok(card('Screen').y < card('ViewModel').y && card('ViewModel').y < card('Repo').y && card('Repo').y < card('RoomRepo').y);
    for (const a of layout.cards) {
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= layout.width && a.y + a.height <= layout.height);
      for (const b of layout.cards) {
        if (a === b) continue;
        assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
      }
    }
    for (const { edge: { from, to }, points } of layout.edges) {
      const touches = (id: string, point: { x: number; y: number }) => {
        const { x, y, width, height } = card(id);
        return point.x >= x - 1 && point.x <= x + width + 1 && point.y >= y - 1 && point.y <= y + height + 1;
      };
      assert.ok(touches(from, points[0]) && touches(to, points.at(-1)!), `${from} -> ${to}`);
    }

    const moved = moveCards(layout, { Repo: { dx: 90, dy: 30 } });
    const repo = moved.cards.find(candidate => candidate.node.id === 'Repo')!;
    assert.deepEqual([repo.x, repo.y], [card('Repo').x + 90, card('Repo').y + 30]);
    const cards = new Map(moved.cards.map(candidate => [candidate.node.id, candidate]));
    const holds = moved.edges.find(candidate => candidate.edge.kind === 'holds')!;
    assert.deepEqual(holds, connectDirectly(holds.edge, cards));
    assert.equal(moved.edges.find(candidate => candidate.edge.kind === 'signature'), layout.edges.find(candidate => candidate.edge.kind === 'signature'));
  }
});

test('lines round their corners and label their longest segment', () => {
  const points = [{ x: 0, y: 0 }, { x: 0, y: 20 }, { x: 100, y: 20 }];
  assert.equal(roundedPath(points, 5), 'M 0 0 L 0 15 Q 0 20 5 20 L 100 20');
  assert.deepEqual(labelPoint(points), { x: 50, y: 20 });
});

test('text is fitted by display width so Japanese names stay inside their card', () => {
  assert.equal(truncateToColumns('load(Item)', 10), 'load(Item)');
  assert.equal(truncateToColumns('load(Item): Unit', 10), 'load(Item…');
  const fitted = truncateToColumns('買い物リストから追加したら元に戻す()', 20);
  assert.ok(fitted.endsWith('…') && textColumns(fitted) <= 20);
});
