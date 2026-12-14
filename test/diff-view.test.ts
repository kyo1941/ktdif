import assert from 'node:assert/strict';
import test from 'node:test';
import { extractTypeScopes } from '../src/application/diff.ts';
import {
  buildFileTree,
  clampPaneWidths,
  compactDirPath,
  computeNewRevisions,
  diffstatPips,
  enclosingScopesAt,
  findNewCommitBoundary,
  findTargetHighlightRanges,
  firstDiffLineAnchor,
  firstPreferredReferenceIndex,
  formatHunkRange,
  formatScopePath,
  groupReferences,
  inlineDiffRanges,
  isDiffLayoutToggleShortcut,
  resolveFileDiffLayout,
  resolveHunkRowScopes,
  tokenizeHoverSignatureLine,
  tokenizeKotlinLine,
} from '../web/src/lib/diff.ts';

test('buildFileTree compacts single-child directories and sorts dirs before files', () => {
  const tree = buildFileTree([
    { status: 'M', before: 'README.md', after: 'README.md' },
    { status: 'A', before: null, after: 'src/main/kotlin/App.kt' },
    { status: 'M', before: 'src/main/kotlin/Util.kt', after: 'src/main/kotlin/Util.kt' },
  ]);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].kind, 'dir');
  assert.equal(tree[0].name, 'src/main/kotlin');
  if (tree[0].kind === 'dir') {
    assert.deepEqual(tree[0].children.map(node => node.name), ['App.kt', 'Util.kt']);
  }
  assert.equal(tree[1].kind, 'file');
  assert.equal(tree[1].name, 'README.md');
});

test('inlineDiffRanges highlights changed middle span between paired lines', () => {
  const ranges = inlineDiffRanges('fun greeting() = oldName()', 'fun greeting() = newName()');
  assert.deepEqual(ranges, { left: [17, 20], right: [17, 20] });
  assert.equal(inlineDiffRanges('same', 'same'), null);
});

test('diffstatPips represents additions and deletions across five blocks', () => {
  assert.deepEqual(diffstatPips(10, 0), ['add', 'add', 'add', 'add', 'add']);
  assert.deepEqual(diffstatPips(0, 2), ['del', 'del', 'neutral', 'neutral', 'neutral']);
  assert.deepEqual(diffstatPips(100, 1), ['add', 'add', 'add', 'add', 'del']);
});

test('tokenizeKotlinLine classifies keywords, types, symbols, strings, and comments', () => {
  const tokens = tokenizeKotlinLine('fun greet(name: String) = "hi" // note', true);
  assert.deepEqual(
    tokens.filter(t => t.kind !== 'plain').map(t => [t.kind, t.text]),
    [
      ['keyword', 'fun'],
      ['symbol', 'greet'],
      ['symbol', 'name'],
      ['type', 'String'],
      ['literal', '"hi"'],
      ['comment', '// note'],
    ],
  );
});

test('clampPaneWidths preserves center pane space and allows wide sidebars without fixed caps', () => {
  const narrow = clampPaneWidths(1000, 300, 500, true, true);
  assert.ok(narrow.sidebar + narrow.inspector <= 1000 - 330 + 160);
  assert.ok(narrow.sidebar >= 160 && narrow.inspector >= 280);

  const wide = clampPaneWidths(1600, 216, 420, true, true);
  assert.equal(wide.sidebar, 216);
  assert.equal(wide.inspector, 420);

  // Both sidebars can grow past the old fixed caps as long as center keeps >= 330px
  const wideInspector = clampPaneWidths(1600, 216, 1000, false, true);
  assert.equal(wideInspector.inspector, 1000);

  const wideSidebar = clampPaneWidths(1600, 900, 420, true, false);
  assert.equal(wideSidebar.sidebar, 900);
});

test('groupReferences groups by file, deduplicates same line, and filters imports and writes', () => {
  const rev = 'a'.repeat(40);
  const targets = [
    { revision: rev, path: 'shared/data/src/commonMain/kotlin/a/b/AmountColumns.kt', line: 6, character: 40, preview: 'import demo.AmountUnit', access: 'read' as const },
    { revision: rev, path: 'shared/data/src/commonMain/kotlin/a/b/AmountColumns.kt', line: 28, character: 30, preview: 'unit = unit.next()', access: 'write' as const },
    { revision: rev, path: 'shared/data/src/commonMain/kotlin/a/b/AmountColumns.kt', line: 28, character: 37, preview: 'unit = unit.next()', access: 'read' as const },
    { revision: rev, path: 'shared/data/src/commonMain/kotlin/a/b/AmountColumns.kt', line: 47, character: 0, preview: 'AmountUnit.PIECE -> "piece"', access: 'read' as const },
  ];
  assert.equal(firstPreferredReferenceIndex(targets), 1);
  assert.equal(compactDirPath(targets[0].path), 'shared/…/a/b');

  const hidden = groupReferences(targets, { hideImports: true, query: '' });
  assert.equal(hidden.importCount, 1);
  assert.equal(hidden.writeCount, 1);
  assert.equal(hidden.totalItems, 2);
  assert.equal(hidden.groups.length, 1);
  assert.equal(hidden.groups[0].items[0].count, 2);
  assert.equal(hidden.groups[0].items[0].access, 'write');

  const writesOnly = groupReferences(targets, { hideImports: true, writesOnly: true, query: '' });
  assert.equal(writesOnly.totalItems, 1);
  assert.equal(writesOnly.groups[0].items[0].target.line, 28);

  const shown = groupReferences(targets, { hideImports: false, query: 'PIECE' });
  assert.equal(shown.totalItems, 1);
  assert.equal(shown.groups[0].items[0].target.line, 47);
});

test('computeNewRevisions and findNewCommitBoundary locate boundary between new and previous commits', () => {
  const prev = new Set(['c2', 'c1']);
  const next = [{ revision: 'c4' }, { revision: 'c3' }, { revision: 'c2' }, { revision: 'c1' }];
  const added = computeNewRevisions(prev, next);
  assert.deepEqual([...added], ['c4', 'c3']);
  assert.equal(findNewCommitBoundary(next, added), 2);

  // Initial load with no previous revisions does not flag commits as new
  assert.equal(computeNewRevisions(new Set(), next).size, 0);
  // No boundary when there are no new commits
  assert.equal(findNewCommitBoundary(next, new Set()), -1);
  // No boundary when every commit is new (no older commit below)
  assert.equal(findNewCommitBoundary([{ revision: 'c4' }], new Set(['c4'])), -1);
});

test('findTargetHighlightRanges highlights exact symbols, multiple usages, declarations, and string templates', () => {
  // Multiple references on the same line without touching comments
  const line = 'val total = price + price // price';
  assert.deepEqual(
    findTargetHighlightRanges(line, [12, 20], 'price', true),
    [[12, 17], [20, 25]],
  );

  // Declaration pointing at leading keyword falls back to matching symbol token
  const decl = '    override fun save(id: String)';
  assert.deepEqual(
    findTargetHighlightRanges(decl, [4], 'save', true),
    [[17, 21]],
  );

  // Kotlin string template reference highlights the interpolated identifier
  const tpl = 'val msg = "hello $userName!"';
  assert.deepEqual(
    findTargetHighlightRanges(tpl, [18], 'userName', true),
    [[18, 26]],
  );
});

test('resolveFileDiffLayout uses unified view for one-sided files even in split mode', () => {
  const rev = { revision: 'a'.repeat(40), path: 'src/App.kt' };
  assert.equal(resolveFileDiffLayout('split', { left: rev, right: rev }), 'split');
  assert.equal(resolveFileDiffLayout('split', { left: null, right: rev }), 'unified');
  assert.equal(resolveFileDiffLayout('split', { left: rev, right: null }), 'unified');
  assert.equal(resolveFileDiffLayout('unified', { left: rev, right: rev }), 'unified');
});

test('extractTypeScopes tracks multi-line Kotlin declarations, nested types, and ignores body-less or anonymous types', () => {
  const source = [
    'package demo',
    '',
    '// class IgnoredInComment {',
    'data class BulkState(',
    '    val onClick: () -> Unit = { /* class Fake {} */ },',
    '    val label: String = """class TripleQuoted {""",',
    ') : BaseState {',
    '    fun editingStarted() {',
    '        val listener = object : Runnable {',
    '            override fun run() {}',
    '        }',
    '    }',
    '',
    '    companion object {',
    '        fun empty() = BulkState()',
    '    }',
    '}',
    '',
    'sealed interface Page {',
    '    data class Choosing(val filter: String) : Page',
    '    fun helper() {',
    '    }',
    '    data class Editing(val id: String) : Page {',
    '        fun apply() {}',
    '    }',
    '}',
  ].join('\n');

  const scopes = extractTypeScopes(source);
  assert.deepEqual(scopes, [
    { kind: 'data class', name: 'BulkState', startLine: 4, endLine: 17 },
    { kind: 'companion object', name: '', startLine: 14, endLine: 16 },
    { kind: 'sealed interface', name: 'Page', startLine: 19, endLine: 26 },
    { kind: 'data class', name: 'Editing', startLine: 23, endLine: 25 },
  ]);

  assert.equal(formatScopePath(enclosingScopesAt({ right: scopes }, 'after', 4)), '');
  assert.equal(formatScopePath(enclosingScopesAt({ right: scopes }, 'after', 8)), 'data class BulkState');
  assert.equal(formatScopePath(enclosingScopesAt({ right: scopes }, 'after', 15)), 'data class BulkState › companion object');
  assert.equal(formatScopePath(enclosingScopesAt({ right: scopes }, 'after', 21)), 'sealed interface Page');
  assert.equal(formatScopePath(enclosingScopesAt({ right: scopes }, 'after', 24)), 'sealed interface Page › data class Editing');
});

test('hunk helpers strip git regex context and surface scope only when a later hunk changes type', () => {
  assert.equal(formatHunkRange('@@ -64,12 +64,49 @@ data class BulkState('), '@@ -64,12 +64,49 @@');

  const scopes = {
    left: [{ kind: 'class', name: 'OldOnly', startLine: 1, endLine: 20 }],
    right: [
      { kind: 'class', name: 'ClassA', startLine: 1, endLine: 50 },
      { kind: 'class', name: 'ClassB', startLine: 60, endLine: 120 },
    ],
  };
  const hunks = [
    { header: '@@ -10,3 +10,5 @@', rows: [{ left: { number: 10 }, right: { number: 10 } }] },
    { header: '@@ -30,3 +32,5 @@', rows: [{ left: { number: 30 }, right: { number: 32 } }] },
    { header: '@@ -80,3 +82,5 @@', rows: [{ left: { number: 80 }, right: { number: 82 } }] },
  ];

  assert.deepEqual(firstDiffLineAnchor(hunks), { side: 'after', line: 10 });
  assert.deepEqual(resolveHunkRowScopes(hunks, scopes, 0), []);
  assert.deepEqual(resolveHunkRowScopes(hunks, scopes, 1), []);
  assert.equal(formatScopePath(resolveHunkRowScopes(hunks, scopes, 2)), 'class ClassB');
  assert.equal(formatScopePath(enclosingScopesAt(scopes, 'before', 5)), 'class OldOnly');
});

test('isDiffLayoutToggleShortcut matches plain S only and ignores modifiers or IME composition', () => {
  const base = { key: 's', code: 'KeyS', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false };
  assert.equal(isDiffLayoutToggleShortcut(base), true);
  assert.equal(isDiffLayoutToggleShortcut({ ...base, metaKey: true }), false);
  assert.equal(isDiffLayoutToggleShortcut({ ...base, ctrlKey: true }), false);
  assert.equal(isDiffLayoutToggleShortcut({ ...base, altKey: true }), false);
  assert.equal(isDiffLayoutToggleShortcut({ ...base, shiftKey: true }), false);
  assert.equal(isDiffLayoutToggleShortcut({ ...base, isComposing: true }), false);
  assert.equal(isDiffLayoutToggleShortcut({ ...base, key: 'a', code: 'KeyA' }), false);
});

test('tokenizeHoverSignatureLine attaches qualified hoverType info while skipping self declarations and generics', () => {
  const propTokens = tokenizeHoverSignatureLine('val cartPage: AddRecipesInBulkPage.Cart');
  assert.deepEqual(
    propTokens.filter(t => t.hoverType).map(t => t.hoverType),
    [
      { typeName: 'AddRecipesInBulkPage', qualifier: 'AddRecipesInBulkPage' },
      { typeName: 'Cart', qualifier: 'AddRecipesInBulkPage.Cart' },
    ],
  );

  const declTokens = tokenizeHoverSignatureLine('data class BulkState<T>(val page: Page, val limit: Int = MAX_SIZE) : BaseState');
  assert.deepEqual(
    declTokens.filter(t => t.hoverType).map(t => t.hoverType),
    [
      { typeName: 'Page', qualifier: 'Page' },
      { typeName: 'Int', qualifier: 'Int' },
      { typeName: 'BaseState', qualifier: 'BaseState' },
    ],
  );
});
