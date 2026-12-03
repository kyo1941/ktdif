import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFileTree,
  clampPaneWidths,
  compactDirPath,
  computeInspectorWidthForSidebarToggle,
  diffstatPips,
  firstPreferredReferenceIndex,
  groupReferences,
  inlineDiffRanges,
  PANE_DIVIDER_WIDTH,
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

test('clampPaneWidths preserves center pane space and allows wide inspector without fixed cap', () => {
  const narrow = clampPaneWidths(1000, 300, 500, true, true);
  assert.ok(narrow.sidebar + narrow.inspector <= 1000 - 330 + 160);
  assert.ok(narrow.sidebar >= 160 && narrow.inspector >= 280);

  const wide = clampPaneWidths(1600, 216, 420, true, true);
  assert.equal(wide.sidebar, 216);
  assert.equal(wide.inspector, 420);

  // Inspector can grow past the old 760px cap as long as center keeps >= 330px
  const ultraWide = clampPaneWidths(1600, 216, 1000, false, true);
  assert.equal(ultraWide.inspector, 1000);
});

test('computeInspectorWidthForSidebarToggle keeps center pane width constant', () => {
  const width = 1440;
  const sidebar = 216;
  const inspector = 700;
  const centerBefore = width - sidebar - PANE_DIVIDER_WIDTH - PANE_DIVIDER_WIDTH - inspector;

  // Closing left sidebar expands right sidebar by sidebar + divider
  const expanded = computeInspectorWidthForSidebarToggle(width, sidebar, inspector, false);
  assert.equal(expanded, inspector + sidebar + PANE_DIVIDER_WIDTH);
  const centerClosed = width - PANE_DIVIDER_WIDTH - expanded;
  assert.equal(centerClosed, centerBefore);

  // Re-opening left sidebar shrinks right sidebar back to original width
  const restored = computeInspectorWidthForSidebarToggle(width, sidebar, expanded, true);
  assert.equal(restored, inspector);
  const centerReopened = width - sidebar - PANE_DIVIDER_WIDTH - PANE_DIVIDER_WIDTH - restored;
  assert.equal(centerReopened, centerBefore);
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
