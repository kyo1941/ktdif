import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { detectStereotype, extractDependencyTypeRefs } from '../src/application/diagrams.ts';
import { review } from '../src/application/service.ts';
import { repository } from '../src/infrastructure/repository.ts';
import { layoutCallGraph, layoutClassDiagram, layoutSequenceDiagram } from '../web/src/lib/diagramLayout.ts';
import { isEditableTarget, resolveDiagramZoomAction } from '../web/src/lib/diagramShortcuts.ts';

test('detectStereotype and extractDependencyTypeRefs parse Kotlin class metadata deterministically', () => {
  assert.equal(detectStereotype('sealed interface UiState', 11), 'sealed interface');
  assert.equal(detectStereotype('data class ShoppingItem(val id: String)', 5), 'data class');
  assert.equal(detectStereotype('enum class UnitKind', 5), 'enum');
  assert.equal(detectStereotype('object EmptyRepo', 5), 'object');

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

test('diagram builds class diagram, call graph, and sequence diagram from LSP primitives and lays them out', async () => {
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
    await writeFile(join(worktree, 'src/ViewModel.kt'), [
      'package demo.shop',
      '',
      'class ShoppingViewModel(private val repo: ShoppingRepo) {',
      '  fun onSave(id: String) {',
      '    repo.saveItem(id)',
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
        if (source.path === 'src/ViewModel.kt') {
          return [{
            name: 'ShoppingViewModel',
            kind: 5,
            range: { start: { line: 2, character: 0 }, end: { line: 6, character: 1 } },
            selectionRange: { start: { line: 2, character: 6 }, end: { line: 2, character: 23 } },
            children: [{
              name: 'onSave',
              kind: 6,
              range: { start: { line: 3, character: 2 }, end: { line: 5, character: 3 } },
              selectionRange: { start: { line: 3, character: 6 }, end: { line: 3, character: 12 } },
              children: [],
            }],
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
      async callHierarchy(_root, source, position, _text, direction) {
        if (source.path === 'src/RoomShoppingRepo.kt' && position.line === 3) {
          return {
            item: { name: 'saveItem', kind: 6, revision: rev, path: source.path, line: 3, character: 15 },
            incoming: direction === 'outgoing' ? [] : [{
              node: { name: 'onSave', kind: 6, revision: rev, path: 'src/ViewModel.kt', line: 3, character: 6 },
              callSites: [{ line: 4, character: 9 }],
            }],
            outgoing: direction === 'incoming' ? [] : [{
              node: { name: 'insert', kind: 6, revision: rev, path: 'src/ItemDao.kt', line: 3, character: 6 },
              callSites: [{ line: 4, character: 8 }],
            }],
          };
        }
        if (source.path === 'src/ViewModel.kt' && position.line === 3) {
          return {
            item: { name: 'onSave', kind: 6, revision: rev, path: source.path, line: 3, character: 6 },
            incoming: [],
            outgoing: direction === 'incoming' ? [] : [{
              node: { name: 'saveItem', kind: 6, revision: rev, path: 'src/RoomShoppingRepo.kt', line: 3, character: 15 },
              callSites: [{ line: 4, character: 9 }],
            }],
          };
        }
        return { item: null, incoming: [], outgoing: [] };
      },
    });

    const files = [{ before: null, after: 'src/RoomShoppingRepo.kt', status: 'A' }];

    // 1. Class diagram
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

    // 2. Call graph
    const callResult = await app.diagram('/repo', {
      kind: 'callGraph',
      side: 'after',
      revision: rev,
      files,
    });
    assert.equal(callResult.kind, 'callGraph');
    assert.deepEqual(
      callResult.nodes.map(n => `${n.role}:${n.container}.${n.name}`).sort(),
      ['callee:ItemDao.insert', 'caller:ShoppingViewModel.onSave', 'changed:RoomShoppingRepo.saveItem'],
    );
    assert.equal(callResult.edges.length, 2);

    const callLayout = layoutCallGraph(callResult);
    const callerX = callLayout.nodes.find(n => n.node.role === 'caller')!.x;
    const changedX = callLayout.nodes.find(n => n.node.role === 'changed')!.x;
    const calleeX = callLayout.nodes.find(n => n.node.role === 'callee')!.x;
    assert.ok(callerX < changedX && changedX < calleeX);

    // 3. Sequence diagram starting from ViewModel.onSave -> RoomShoppingRepo.saveItem -> ItemDao.insert
    const seqResult = await app.diagram('/repo', {
      kind: 'sequence',
      side: 'after',
      revision: rev,
      files: [{ before: null, after: 'src/ViewModel.kt', status: 'A' }],
    });
    assert.equal(seqResult.kind, 'sequence');
    assert.deepEqual(seqResult.participants.map(p => p.name), ['ShoppingViewModel', 'RoomShoppingRepo', 'ItemDao']);
    assert.deepEqual(seqResult.steps.map(s => s.label), ['onSave()', 'saveItem()', 'insert()']);

    const seqLayout = layoutSequenceDiagram(seqResult);
    assert.ok(seqLayout.steps[0].y < seqLayout.steps[1].y && seqLayout.steps[1].y < seqLayout.steps[2].y);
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
