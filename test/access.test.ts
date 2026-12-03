import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyReferenceAccess } from '../src/application/access.ts';

test('classifyReferenceAccess distinguishes Kotlin writes, named parameter assignments, and reads', () => {
  const lines = [
    'fun demo(state: State) {',
    '  count = 1',
    '  state.count += 2',
    '  count++',
    '  --count',
    '  if (count == 3) count = 4',
    '  RecipeEditor(',
    '    onNameChange = onNameChange,',
    '    onValueChange = onNameChange,',
    '    onNameChange = {},',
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
  assert.equal(classifyReferenceAccess(lines, 5, lines[5].lastIndexOf('count')), 'write');
  // Line 7: left onNameChange is write, right onNameChange is read
  assert.equal(classifyReferenceAccess(lines, 7, lines[7].indexOf('onNameChange')), 'write');
  assert.equal(classifyReferenceAccess(lines, 7, lines[7].lastIndexOf('onNameChange')), 'read');
  // Line 8: right-hand side is read
  assert.equal(classifyReferenceAccess(lines, 8, lines[8].indexOf('onNameChange')), 'read');
  // Line 9: left-hand side named argument assignment is write
  assert.equal(classifyReferenceAccess(lines, 9, lines[9].indexOf('onNameChange')), 'write');
  assert.equal(classifyReferenceAccess(lines, 11, lines[11].indexOf('count')), 'write');
  assert.equal(classifyReferenceAccess(lines, 12, lines[12].indexOf('count')), 'read');
});
