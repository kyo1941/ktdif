import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { detectStereotype, extractDependencyTypeRefs, isKotlinTestPath } from '../src/application/diagrams.ts';
import { review } from '../src/application/service.ts';
import { repository } from '../src/infrastructure/repository.ts';
import { layoutClassDiagram } from '../web/src/lib/diagramLayout.ts';
import { isEditableTarget, resolveDiagramZoomAction } from '../web/src/lib/diagramShortcuts.ts';

test('detectStereotype and extractDependencyTypeRefs parse Kotlin class metadata deterministically', () => {
  assert.equal(detectStereotype('sealed interface UiState', 11), 'sealed interface');
  assert.equal(detectStereotype('fun interface Factory {', 11), 'fun interface');
  assert.equal(detectStereotype('data class ShoppingItem(val id: String)', 5), 'data class');
  assert.equal(detectStereotype('enum class UnitKind', 5), 'enum');
  assert.equal(detectStereotype('object EmptyRepo', 5), 'object');

  assert.equal(isKotlinTestPath('shared/src/commonTest/kotlin/ShoppingListViewModelTest.kt'), true);
  assert.equal(isKotlinTestPath('app/src/androidTest/kotlin/MainActivityUi.kt'), true);
  assert.equal(isKotlinTestPath('src/main/kotlin/ShoppingListViewModelTest.kt'), true);
  assert.equal(isKotlinTestPath('src/main/kotlin/LatestItems.kt'), false);
  assert.equal(isKotlinTestPath('src/main/kotlin/ContestRepo.kt'), false);

  const lines = [
    'class ShoppingRepo(',
    '  private val dao: ItemDao,',
    '  private val tag: String,',
    '  private val mapper: ItemMapper,',
    ') : BaseRepo {',
    '  fun load() = dao.findAll()',
    '}',
  ];
  const refs = extractDependencyTypeRefs(lines, 0, lines.length - 1, 'ShoppingRepo');
  assert.deepEqual(
    refs.map(r => ({ name: r.name, label: r.label })),
    [
      { name: 'ItemDao', label: 'dao' },
      { name: 'ItemMapper', label: 'mapper' },
    ],
  );
});

test('diagram builds class diagram from LSP primitives, caches it, and lays out hierarchy', async () => {
  const worktree = await mkdtemp(join(tmpdir(), 'ktdif-diagram-'));
  const rev = '4'.repeat(40);
  try {
    await mkdir(join(worktree, 'src'));
    await writeFile(join(worktree, 'src/Repo.kt'), [
      'package demo.shop',
      '',
      'interface ShoppingRepo {',
      '  fun saveItem(id: String)',
      '}',
      '',
    ].join('\n'));
    await writeFile(join(worktree, 'src/ItemDao.kt'), [
      'package demo.shop',
      '',
      'class ItemDao {',
      '  fun insert(id: String) {}',
      '}',
      '',
    ].join('\n'));
    await writeFile(join(worktree, 'src/RoomShoppingRepo.kt'), [
      'package demo.shop',
      '',
      'class RoomShoppingRepo(private val dao: ItemDao) : ShoppingRepo {',
      '  override fun saveItem(id: String) {',
      '    dao.insert(id)',
      '  }',
      '}',
      '',
    ].join('\n'));

    let docSymbolCalls = 0;
    const app = review(repository, {
      worktreeRoot: (_root, revision) => (revision === rev ? worktree : null),
      status: (_root, revisions) => revisions.map(revision => ({ revision, status: 'ready' })),
      async find(_root, source, position) {
        if (source.path === 'src/RoomShoppingRepo.kt' && position.line === 2) {
          return [{ revision: rev, path: 'src/ItemDao.kt', line: 2, character: 6 }];
        }
        return [];
      },
      async documentSymbols(_root, source) {
        docSymbolCalls++;
        if (source.path === 'src/RoomShoppingRepo.kt') {
          return [{
            name: 'RoomShoppingRepo',
            kind: 5,
            range: { start: { line: 2, character: 0 }, end: { line: 6, character: 1 } },
            selectionRange: { start: { line: 2, character: 6 }, end: { line: 2, character: 22 } },
            children: [
              {
                name: 'dao',
                kind: 7,
                range: { start: { line: 2, character: 35 }, end: { line: 2, character: 47 } },
                selectionRange: { start: { line: 2, character: 35 }, end: { line: 2, character: 38 } },
                children: [],
              },
              {
                name: 'saveItem',
                kind: 6,
                range: { start: { line: 3, character: 2 }, end: { line: 5, character: 3 } },
                selectionRange: { start: { line: 3, character: 15 }, end: { line: 3, character: 23 } },
                children: [],
              },
            ],
          }];
        }
        return [];
      },
      async typeHierarchyGraph(_root, source) {
        if (source.path === 'src/RoomShoppingRepo.kt') {
          return {
            item: { name: 'RoomShoppingRepo', kind: 5, revision: rev, path: 'src/RoomShoppingRepo.kt', line: 2, character: 6 },
            supertypes: [{ name: 'ShoppingRepo', kind: 11, revision: rev, path: 'src/Repo.kt', line: 2, character: 10 }],
            subtypes: [],
          };
        }
        return { item: null, supertypes: [], subtypes: [] };
      },
    });

    const files = [{ before: null, after: 'src/RoomShoppingRepo.kt', status: 'A' }];

    const classResult = await app.diagram('/repo', {
      kind: 'class',
      side: 'after',
      revision: rev,
      files,
    });
    assert.equal(classResult.kind, 'class');
    assert.deepEqual(classResult.nodes.map(n => n.name).sort(), ['ItemDao', 'RoomShoppingRepo', 'ShoppingRepo']);
    assert.deepEqual(
      classResult.edges.map(e => `${e.kind}:${e.label ?? ''}`).sort(),
      ['depends:dao', 'implements:'],
    );

    const classLayout = layoutClassDiagram(classResult);
    const parentPos = classLayout.nodes.find(n => n.node.name === 'ShoppingRepo')!;
    const childPos = classLayout.nodes.find(n => n.node.name === 'RoomShoppingRepo')!;
    assert.ok(parentPos.y < childPos.y, 'Parent interface should be laid out above implementing class');

    // Cached diagram returns immediately without invoking documentSymbols again.
    const callsBeforeCache = docSymbolCalls;
    const cachedClass = await app.diagram('/repo', { kind: 'class', side: 'after', revision: rev, files });
    assert.equal(docSymbolCalls, callsBeforeCache);
    assert.deepEqual(cachedClass, classResult);
  } finally {
    await rm(worktree, { recursive: true, force: true });
  }
});

test('class diagram omits Companion cards, skips primary constructor methods, hides unchanged nested types, and links changed nested types', async () => {
  const worktree = await mkdtemp(join(tmpdir(), 'ktdif-diagram-nested-'));
  const rev = '5'.repeat(40);
  const prevRev = '6'.repeat(40);
  try {
    await mkdir(join(worktree, 'src'));
    await writeFile(join(worktree, 'src/AppGraph.kt'), [
      'package demo.app',
      '',
      'interface AppGraph {',
      '  fun interface Factory {',
      '    fun create(): AppGraph',
      '  }',
      '  fun provideViewModel(): ShoppingViewModel',
      '}',
      '',
    ].join('\n'));
    await writeFile(join(worktree, 'src/ViewModel.kt'), [
      'package demo.shop',
      '',
      'class ShoppingViewModel(',
      '  private val flag: Boolean,',
      ') {',
      '  fun retry() {}',
      '  private companion object {',
      '    const val TIMEOUT = 5_000L',
      '  }',
      '}',
      '',
    ].join('\n'));

    // Mock repository diff: only line 7 (provideViewModel) changed in AppGraph.kt, while Factory (lines 4-6) was untouched.
    const mockRepo = {
      ...repository,
      async diff(_root: string, _a: string, _ap: string, _b: string, bp: string) {
        if (bp === 'src/AppGraph.kt') {
          return '@@ -7,1 +7,1 @@\n-  fun provideOld(): Unit\n+  fun provideViewModel(): ShoppingViewModel\n';
        }
        return '@@ -6,1 +6,1 @@\n-  fun old() {}\n+  fun retry() {}\n';
      },
    };

    const app = review(mockRepo, {
      worktreeRoot: (_root, revision) => (revision === rev ? worktree : null),
      status: (_root, revisions) => revisions.map(revision => ({ revision, status: 'ready' })),
      async find() { return []; },
      async documentSymbols(_root, source) {
        if (source.path === 'src/AppGraph.kt') {
          return [{
            name: 'AppGraph',
            kind: 11,
            range: { start: { line: 2, character: 0 }, end: { line: 7, character: 1 } },
            selectionRange: { start: { line: 2, character: 10 }, end: { line: 2, character: 18 } },
            children: [
              {
                name: 'Factory',
                kind: 11,
                range: { start: { line: 3, character: 2 }, end: { line: 5, character: 3 } },
                selectionRange: { start: { line: 3, character: 16 }, end: { line: 3, character: 23 } },
                children: [{
                  name: 'create',
                  kind: 6,
                  range: { start: { line: 4, character: 4 }, end: { line: 4, character: 26 } },
                  selectionRange: { start: { line: 4, character: 8 }, end: { line: 4, character: 14 } },
                  children: [],
                }],
              },
              {
                name: 'provideViewModel',
                kind: 6,
                range: { start: { line: 6, character: 2 }, end: { line: 6, character: 43 } },
                selectionRange: { start: { line: 6, character: 6 }, end: { line: 6, character: 22 } },
                children: [],
              },
            ],
          }];
        }
        if (source.path === 'src/ViewModel.kt') {
          return [{
            name: 'ShoppingViewModel',
            kind: 5,
            range: { start: { line: 2, character: 0 }, end: { line: 9, character: 1 } },
            selectionRange: { start: { line: 2, character: 6 }, end: { line: 2, character: 23 } },
            children: [
              {
                // Primary constructor reported on the class header line.
                name: 'ShoppingViewModel',
                kind: 9,
                range: { start: { line: 2, character: 0 }, end: { line: 4, character: 1 } },
                selectionRange: { start: { line: 2, character: 6 }, end: { line: 2, character: 23 } },
                children: [],
              },
              {
                name: 'retry',
                kind: 6,
                range: { start: { line: 5, character: 2 }, end: { line: 5, character: 16 } },
                selectionRange: { start: { line: 5, character: 6 }, end: { line: 5, character: 11 } },
                children: [],
              },
              {
                name: 'Companion',
                kind: 19,
                range: { start: { line: 6, character: 2 }, end: { line: 8, character: 3 } },
                selectionRange: { start: { line: 6, character: 10 }, end: { line: 6, character: 26 } },
                children: [{
                  name: 'TIMEOUT',
                  kind: 14,
                  range: { start: { line: 7, character: 4 }, end: { line: 7, character: 30 } },
                  selectionRange: { start: { line: 7, character: 14 }, end: { line: 7, character: 21 } },
                  children: [],
                }],
              },
            ],
          }];
        }
        return [];
      },
      async typeHierarchyGraph() {
        return { item: null, supertypes: [], subtypes: [] };
      },
    });

    // Modified file where nested Factory was untouched: Companion and Factory must NOT appear as standalone cards.
    const modifiedResult = await app.diagram('/repo', {
      kind: 'class',
      side: 'after',
      revision: rev,
      otherRevision: prevRev,
      files: [
        { before: 'src/AppGraph.kt', after: 'src/AppGraph.kt', status: 'M' },
        { before: 'src/ViewModel.kt', after: 'src/ViewModel.kt', status: 'M' },
      ],
    });
    assert.deepEqual(modifiedResult.nodes.map(n => n.name).sort(), ['AppGraph', 'ShoppingViewModel']);
    const vmNode = modifiedResult.nodes.find(n => n.name === 'ShoppingViewModel')!;
    assert.deepEqual(vmNode.methods.map(m => m.name), ['retry']);

    // Newly added AppGraph.kt: nested Factory IS added, so it appears as AppGraph.Factory linked by a `nested` edge.
    const addedResult = await app.diagram('/repo', {
      kind: 'class',
      side: 'after',
      revision: rev,
      files: [{ before: null, after: 'src/AppGraph.kt', status: 'A' }],
    });
    assert.deepEqual(addedResult.nodes.map(n => n.name).sort(), ['AppGraph', 'AppGraph.Factory']);
    const factoryNode = addedResult.nodes.find(n => n.name === 'AppGraph.Factory')!;
    assert.equal(factoryNode.stereotype, 'fun interface');
    assert.equal(addedResult.edges.length, 1);
    assert.equal(addedResult.edges[0].kind, 'nested');
    assert.equal(addedResult.edges[0].from, addedResult.nodes.find(n => n.name === 'AppGraph')!.id);
    assert.equal(addedResult.edges[0].to, factoryNode.id);

    const layout = layoutClassDiagram(addedResult);
    const graphBox = layout.nodes.find(n => n.node.name === 'AppGraph')!;
    const factoryBox = layout.nodes.find(n => n.node.name === 'AppGraph.Factory')!;
    assert.ok(graphBox.y < factoryBox.y, 'Enclosing type should be placed above its nested type');
  } finally {
    await rm(worktree, { recursive: true, force: true });
  }
});

test('resolveDiagramZoomAction maps single-key and Cmd/Ctrl zoom shortcuts safely on US and JIS keyboards', () => {
  const base = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false };
  // Zoom in (+ / = / ; / Cmd++ / JIS Shift+; / JIS Cmd+; / NumpadAdd)
  assert.equal(resolveDiagramZoomAction({ ...base, key: ';', code: 'Semicolon' }, true), 'zoomIn');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '+', code: 'Semicolon', shiftKey: true }, true), 'zoomIn');
  assert.equal(resolveDiagramZoomAction({ ...base, key: ';', code: 'Semicolon', metaKey: true }, true), 'zoomIn');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '=', code: 'Equal' }, true), 'zoomIn');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '+', code: 'Equal', metaKey: true, shiftKey: true }, true), 'zoomIn');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '+', code: 'NumpadAdd', ctrlKey: true }, false), 'zoomIn');
  // Zoom out (- / Cmd+- / NumpadSubtract)
  assert.equal(resolveDiagramZoomAction({ ...base, key: '-', code: 'Minus' }, true), 'zoomOut');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '-', code: 'Minus', metaKey: true }, true), 'zoomOut');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '-', code: 'NumpadSubtract' }, false), 'zoomOut');
  // Reset 100% (0 / Cmd+0)
  assert.equal(resolveDiagramZoomAction({ ...base, key: '0', code: 'Digit0' }, true), 'resetZoom');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '0', code: 'Digit0', metaKey: true }, true), 'resetZoom');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '0', code: 'Digit0', ctrlKey: true }, false), 'resetZoom');
  // Fit to view (plain F only — Cmd/Ctrl+F must remain browser Find)
  assert.equal(resolveDiagramZoomAction({ ...base, key: 'f', code: 'KeyF' }, true), 'fitToView');
  assert.equal(resolveDiagramZoomAction({ ...base, key: 'f', code: 'KeyF', metaKey: true }, true), null);
  assert.equal(resolveDiagramZoomAction({ ...base, key: 'f', code: 'KeyF', ctrlKey: true }, false), null);
  // Ignore composing / Alt
  assert.equal(resolveDiagramZoomAction({ ...base, key: '+', code: 'Equal', isComposing: true }, true), null);
  assert.equal(resolveDiagramZoomAction({ ...base, key: '-', code: 'Minus', altKey: true }, true), null);

  assert.equal(isEditableTarget({ tagName: 'INPUT' } as unknown as EventTarget), true);
  assert.equal(isEditableTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: false } as unknown as EventTarget), false);
});

test('layoutClassDiagram clusters components, spreads ports, detours around obstacles, filters depends, and supports drag offsets', () => {
  const makeNode = (id: string, name: string, status: 'added' | 'modified' | 'deleted' | 'context' = 'modified') => ({
    id,
    name,
    stereotype: 'class' as const,
    packageName: 'demo',
    path: `src/${name}.kt`,
    line: 2,
    character: 6,
    status,
    properties: [],
    methods: [],
  });

  const diagram = {
    kind: 'class' as const,
    revision: '7'.repeat(40),
    side: 'after' as const,
    nodes: [
      makeNode('ui', 'UiState', 'modified'),
      makeNode('s1', 'UiState.Shown', 'modified'),
      makeNode('s2', 'UiState.Loading', 'context'),
      makeNode('s3', 'UiState.Failed', 'context'),
      makeNode('vm', 'ViewModel', 'modified'),
      makeNode('dao', 'ItemDao', 'context'),
      makeNode('graph', 'AppGraph', 'modified'),
      makeNode('base', 'ScreenViewModels', 'context'),
      { ...makeNode('vmTest', 'ShoppingListViewModelTest', 'modified'), path: 'src/commonTest/kotlin/ShoppingListViewModelTest.kt', isTest: true },
    ],
    edges: [
      { id: 's1->ui:implements', from: 's1', to: 'ui', kind: 'implements' as const },
      { id: 's2->ui:implements', from: 's2', to: 'ui', kind: 'implements' as const },
      { id: 's3->ui:implements', from: 's3', to: 'ui', kind: 'implements' as const },
      { id: 'vm->dao:depends', from: 'vm', to: 'dao', kind: 'depends' as const, label: 'dao' },
      { id: 'graph->base:implements', from: 'graph', to: 'base', kind: 'implements' as const },
    ],
    truncated: false,
    warnings: [],
  };

  const full = layoutClassDiagram(diagram);
  assert.equal(full.nodes.length, 9);
  assert.equal(full.edges.length, 5);
  assert.equal(full.groups.length, 1);
  assert.equal(full.groups[0].kind, 'test');

  // Test group sits to the right of production components and encloses the test card.
  const testBox = full.nodes.find(n => n.node.id === 'vmTest')!;
  const testGroup = full.groups[0];
  assert.ok(testGroup.x < testBox.x && testGroup.x + testGroup.width > testBox.x + testBox.width);
  assert.ok(testGroup.y < testBox.y && testGroup.y + testGroup.height > testBox.y + testBox.height);
  assert.ok(testBox.x > full.nodes.find(n => n.node.id === 'base')!.x);

  // Separate connected components should sit side by side on the same top horizontal band.
  const uiTop = full.nodes.find(n => n.node.id === 'ui')!.y;
  const vmTop = full.nodes.find(n => n.node.id === 'vm')!.y;
  const baseTop = full.nodes.find(n => n.node.id === 'base')!.y;
  assert.equal(uiTop, vmTop);
  assert.equal(uiTop, baseTop);

  // Verify no two laid-out cards overlap.
  for (let i = 0; i < full.nodes.length; i++) {
    for (let j = i + 1; j < full.nodes.length; j++) {
      const a = full.nodes[i];
      const b = full.nodes[j];
      const overlapX = a.x < b.x + b.width && a.x + a.width > b.x;
      const overlapY = a.y < b.y + b.height && a.y + a.height > b.y;
      assert.equal(overlapX && overlapY, false, `Cards ${a.node.name} and ${b.node.name} must not overlap`);
    }
  }

  // Verify the 3 edges landing on UiState's bottom edge use 3 distinct port X coordinates.
  const uiEdges = full.edges.filter(e => e.edge.to === 'ui');
  assert.equal(uiEdges.length, 3);
  const landingXs = uiEdges.map(e => {
    const match = /L\s+([0-9.]+)\s+([0-9.]+)$/.exec(e.path);
    assert.ok(match, `Expected orthogonal path ending with L x y, got: ${e.path}`);
    return Number(match[1]);
  });
  assert.equal(new Set(landingXs).size, 3, `Expected 3 distinct landing ports on UiState, got ${landingXs.join(', ')}`);

  // Hiding depends removes the depends edge and the context-only ItemDao node, while keeping ViewModel.
  const noDepends = layoutClassDiagram(diagram, { showDepends: false });
  assert.equal(noDepends.edges.some(e => e.edge.kind === 'depends'), false);
  assert.equal(noDepends.nodes.some(n => n.node.id === 'dao'), false);
  assert.equal(noDepends.nodes.some(n => n.node.id === 'vm'), true);

  // Dragging one card shifts only that card and re-routes its edge.
  const baseVm = full.nodes.find(n => n.node.id === 'vm')!;
  const baseDao = full.nodes.find(n => n.node.id === 'dao')!;
  const dragged = layoutClassDiagram(diagram, { nodeOffsets: { vm: { dx: 80, dy: 40 } } });
  const movedVm = dragged.nodes.find(n => n.node.id === 'vm')!;
  const stillDao = dragged.nodes.find(n => n.node.id === 'dao')!;
  assert.equal(movedVm.x, baseVm.x + 80);
  assert.equal(movedVm.y, baseVm.y + 40);
  assert.equal(stillDao.x, baseDao.x);
  assert.equal(stillDao.y, baseDao.y);
  assert.notEqual(
    dragged.edges.find(e => e.edge.id === 'vm->dao:depends')!.path,
    full.edges.find(e => e.edge.id === 'vm->dao:depends')!.path,
  );
});
