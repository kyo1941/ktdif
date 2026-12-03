import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFileTree, diffstatPips, inlineDiffRanges } from '../public/diff-view.js';

test('buildFileTree compacts single-child directories and sorts dirs before files', () => {
  const tree = buildFileTree([
    { status: 'M', before: 'README.md', after: 'README.md' },
    { status: 'A', before: null, after: 'src/main/kotlin/App.kt' },
    { status: 'M', before: 'src/main/kotlin/Util.kt', after: 'src/main/kotlin/Util.kt' },
  ]);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].kind, 'dir');
  assert.equal(tree[0].name, 'src/main/kotlin');
  assert.deepEqual(tree[0].children.map(node => node.name), ['App.kt', 'Util.kt']);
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
