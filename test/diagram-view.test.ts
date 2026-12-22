import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClassDiagram, ClassDiagramEdge, ClassDiagramEdgeKind, ClassDiagramNode } from '../web/src/api.ts';
import {
  boundsOf,
  boxesOf,
  connectDirectly,
  foldMembers,
  labelPoint,
  layoutClassDiagram,
  moveBoxes,
  roundedPath,
  textColumns,
  truncateToColumns,
} from '../web/src/lib/diagramLayout.ts';
import { selectKeyRelations, selectNeighborhood, selectVisibleDiagram } from '../web/src/lib/diagramRelations.ts';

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

test('layout places users and contracts above, avoids overlaps, frames groups, and follows moved cards', async () => {
  const change = diagram(
    [
      node('Screen', { packageName: 'ui', path: 'app/src/Screen.kt' }), node('ViewModel', { packageName: 'ui.model', path: 'app/src/ViewModel.kt' }),
      node('Repo', { packageName: 'data', path: 'shared/data/src/Repo.kt' }),
      node('RoomRepo', { packageName: 'data', path: 'shared/data/src/RoomRepo.kt', members: Array.from({ length: 6 }, (_, i) => member(`m${i}`)) }), node('Alone'),
    ],
    [edge('Screen', 'signature', 'ViewModel'), edge('ViewModel', 'holds', 'Repo'), edge('RoomRepo', 'implements', 'Repo')],
  );
  const visible = selectVisibleDiagram(change, { showTests: false, showAllRelations: false });
  for (const [grouping, frames] of [
    ['none', []],
    ['module', ['(root)', 'app', 'shared/data']],
    ['package', ['data', 'demo', 'ui', 'ui.model']],
  ] as const) {
    const layout = await layoutClassDiagram(visible, { grouping, expandedIds: new Set(), foldedGroupIds: new Set() });
    const card = (id: string) => layout.cards.find(candidate => candidate.node.id === id)!;
    assert.equal(layout.cards.length, 5);
    assert.deepEqual(layout.frames.map(frame => frame.label).sort(), frames);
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

    const moved = moveBoxes(layout, { Repo: { dx: 90, dy: 30 } });
    const repo = moved.cards.find(candidate => candidate.node.id === 'Repo')!;
    assert.deepEqual([repo.x, repo.y], [card('Repo').x + 90, card('Repo').y + 30]);
    const holds = moved.edges.find(candidate => candidate.edge.kind === 'holds')!;
    assert.deepEqual(holds.points, connectDirectly(holds.edge, boxesOf(moved)));
    assert.equal(moved.edges.find(candidate => candidate.edge.kind === 'signature'), layout.edges.find(candidate => candidate.edge.kind === 'signature'));
  }
});

test('modules are ordered by dependency even when one implements the contract of another', async () => {
  const change = diagram(
    [node('AppGraph', { path: 'app/src/AppGraph.kt' }), node('RoomRepo', { path: 'app/src/RoomRepo.kt' }), node('Repo', { path: 'domain/src/Repo.kt' })],
    [edge('AppGraph', 'holds', 'Repo'), edge('RoomRepo', 'implements', 'Repo')],
  );
  const visible = selectVisibleDiagram(change, { showTests: false, showAllRelations: false });
  const { frames } = await layoutClassDiagram(visible, { grouping: 'module', expandedIds: new Set(), foldedGroupIds: new Set() });
  const [app, domain] = ['app', 'domain'].map(label => frames.find(frame => frame.label === label)!);
  assert.ok(app.y + app.height <= domain.y);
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

test('folded modules show how modules depend on each other without losing relationships', async () => {
  const change = diagram(
    [
      node('Screen', { path: 'ui/src/Screen.kt' }), node('ViewModel', { path: 'ui/src/ViewModel.kt' }),
      node('Repo', { path: 'domain/src/Repo.kt' }), node('Clock', { path: 'domain/src/Clock.kt', status: 'context' }),
      node('RoomRepo', { path: 'data/src/RoomRepo.kt' }),
    ],
    [
      edge('Screen', 'holds', 'ViewModel'), edge('ViewModel', 'holds', 'Repo'), edge('ViewModel', 'holds', 'Clock', true),
      edge('Screen', 'uses', 'Repo'), edge('RoomRepo', 'implements', 'Repo'),
    ],
  );
  const visible = selectVisibleDiagram(change, { showTests: false, showAllRelations: false });
  const arrange = (...folded: string[]) => layoutClassDiagram(visible, {
    grouping: 'module', expandedIds: new Set(), foldedGroupIds: new Set(folded.map(name => `group:main:${name}`)),
  });
  const dependencies = ({ bundles }: Awaited<ReturnType<typeof arrange>>) =>
    bundles.map(({ from, to, edges }) => `${from.replace('group:main:', '')} -> ${to.replace('group:main:', '')} ${edges.length}`).sort();

  const all = await arrange('ui', 'domain', 'data');
  assert.deepEqual([all.cards.length, all.edges.length], [0, 0]);
  assert.deepEqual(dependencies(all), ['data -> domain 1', 'ui -> domain 3']);
  const domain = all.frames.find(frame => frame.label === 'domain')!;
  assert.deepEqual([domain.folded, domain.changedCards, domain.contextCards], [true, 1, 1]);

  const partly = await arrange('domain');
  assert.deepEqual(ids(partly.cards.map(card => card.node)), ['RoomRepo', 'Screen', 'ViewModel']);
  assert.deepEqual(ids(partly.edges.map(line => line.edge)), ['Screen->ViewModel:holds']);
  assert.deepEqual(dependencies(partly), ['RoomRepo -> domain 1', 'Screen -> domain 1', 'ViewModel -> domain 2']);
});

test('moving a module carries its cards and keeps every line attached and orthogonal', async () => {
  const change = diagram(
    [
      node('Graph', { path: 'app/src/Graph.kt' }), node('Screen', { path: 'ui/src/Screen.kt' }), node('ViewModel', { path: 'ui/src/ViewModel.kt' }),
      node('Repo', { path: 'domain/src/Repo.kt' }), node('RoomRepo', { path: 'data/src/RoomRepo.kt' }),
    ],
    [
      edge('Graph', 'holds', 'ViewModel'), edge('Graph', 'holds', 'RoomRepo'), edge('Screen', 'holds', 'ViewModel'),
      edge('ViewModel', 'holds', 'Repo'), edge('RoomRepo', 'implements', 'Repo'),
    ],
  );
  const visible = selectVisibleDiagram(change, { showTests: false, showAllRelations: false });
  const offsets = { 'group:main:ui': { dx: -330, dy: 45 }, 'group:main:domain': { dx: 210, dy: 160 } };
  for (const folded of [[], ['group:main:domain'], ['group:main:app', 'group:main:ui', 'group:main:domain', 'group:main:data']]) {
    const layout = await layoutClassDiagram(visible, { grouping: 'module', expandedIds: new Set(), foldedGroupIds: new Set(folded) });
    const moved = moveBoxes(layout, offsets);
    const boxes = boxesOf(moved);
    for (const [id, before] of boxesOf(layout)) {
      const frameId = layout.cards.find(card => card.node.id === id)?.frameId ?? id;
      const { dx, dy } = offsets[frameId as keyof typeof offsets] ?? { dx: 0, dy: 0 };
      assert.deepEqual([boxes.get(id)!.x, boxes.get(id)!.y], [before.x + dx, before.y + dy]);
    }
    const lines = [...moved.edges.map(({ edge: { from, to }, points }) => ({ from, to, points })), ...moved.bundles];
    assert.ok(lines.length > 0);
    for (const { from, to, points } of lines) {
      for (const [id, point] of [[from, points[0]], [to, points.at(-1)!]] as const) {
        const { x, y, width, height } = boxes.get(id)!;
        assert.ok(point.x >= x - 1 && point.x <= x + width + 1 && point.y >= y - 1 && point.y <= y + height + 1, `${from} -> ${to} at ${id}`);
      }
      points.slice(1).forEach((point, index) => {
        const previous = points[index];
        assert.ok(Math.hypot(point.x - previous.x, point.y - previous.y) > 0, `${from} -> ${to} has no direction`);
        assert.ok(Math.abs(point.x - previous.x) <= 1 || Math.abs(point.y - previous.y) <= 1, `${from} -> ${to} bends off axis`);
      });
    }
    const bounds = boundsOf(moved);
    for (const box of [...moved.frames, ...moved.cards]) {
      assert.ok(box.x >= bounds.x && box.y >= bounds.y && box.x + box.width <= bounds.x + bounds.width && box.y + box.height <= bounds.y + bounds.height);
    }
  }
});

test('a module dragged past its dependency is connected directly instead of doubling back through itself', async () => {
  const change = diagram(
    [node('Screen', { path: 'ui/src/Screen.kt' }), node('Repo', { path: 'domain/src/Repo.kt' })],
    [edge('Screen', 'holds', 'Repo')],
  );
  const visible = selectVisibleDiagram(change, { showTests: false, showAllRelations: false });
  const layout = await layoutClassDiagram(visible, {
    grouping: 'module', expandedIds: new Set(), foldedGroupIds: new Set(['group:main:ui', 'group:main:domain']),
  });
  const moved = moveBoxes(layout, { 'group:main:ui': { dx: 400, dy: 400 } });
  assert.deepEqual(moved.bundles[0].points, connectDirectly(moved.bundles[0], boxesOf(moved)));
});

test('concentrating keeps the chosen type, its neighbors in either direction, and every relationship among them', () => {
  const change = diagram(
    [node('Graph'), node('ViewModel'), node('Repo'), node('Dao'), node('Alone'), node('RepoTest', { isTest: true })],
    [
      edge('Graph', 'holds', 'ViewModel'), edge('ViewModel', 'holds', 'Repo'), edge('Graph', 'uses', 'Repo'),
      edge('Repo', 'holds', 'Dao'), edge('RepoTest', 'holds', 'Repo'),
    ],
  );
  const around = (centerId: string, reach: 1 | 2, showTests = false) => {
    const { nodes, edges, impliedEdges } = selectNeighborhood(change, { centerId, reach, showTests });
    assert.deepEqual(impliedEdges, []);
    return [ids(nodes), ids(edges)];
  };
  assert.deepEqual(around('ViewModel', 1), [
    ['Graph', 'Repo', 'ViewModel'],
    ['Graph->Repo:uses', 'Graph->ViewModel:holds', 'ViewModel->Repo:holds'],
  ]);
  assert.deepEqual(around('ViewModel', 2)[0], ['Dao', 'Graph', 'Repo', 'ViewModel']);
  assert.deepEqual(around('Dao', 1, true)[0], ['Dao', 'Repo']);
  assert.deepEqual(around('Repo', 1, true)[0], ['Dao', 'Graph', 'Repo', 'RepoTest', 'ViewModel']);
  assert.deepEqual(around('RepoTest', 1)[0], ['Repo', 'RepoTest']);
  assert.deepEqual(around('Alone', 2), [['Alone'], []]);
});
