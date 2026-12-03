import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyReferenceAccess } from '../src/application/access.ts';

test('classifyReferenceAccess distinguishes Kotlin writes from reads and named arguments', () => {
  const lines = [
    'fun demo(state: State) {',
    '  count = 1',
    '  state.count += 2',
    '  count++',
    '  --count',
    '  if (count == 3) println(count)',
    '  Recipe(',
    '    count = 10,',
    '  )',
    '  items.forEach { state.count = it }',
    '  val x = state.count',
    '}',
  ];

  assert.equal(classifyReferenceAccess(lines, 1, lines[1].indexOf('count')), 'write');
  assert.equal(classifyReferenceAccess(lines, 2, lines[2].indexOf('count')), 'write');
  assert.equal(classifyReferenceAccess(lines, 3, lines[3].indexOf('count')), 'write');
  assert.equal(classifyReferenceAccess(lines, 4, lines[4].indexOf('count')), 'write');
  assert.equal(classifyReferenceAccess(lines, 5, lines[5].indexOf('count')), 'read');
  assert.equal(classifyReferenceAccess(lines, 5, lines[5].lastIndexOf('count')), 'read');
  assert.equal(classifyReferenceAccess(lines, 7, lines[7].indexOf('count')), 'read');
  assert.equal(classifyReferenceAccess(lines, 9, lines[9].indexOf('count')), 'write');
  assert.equal(classifyReferenceAccess(lines, 10, lines[10].indexOf('count')), 'read');
});
