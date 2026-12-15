import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildHighlightSegments,
  estimateRefDisplayWidthChars,
  filterRefGroups,
  matchesRefTokens,
  parseRefSearchTokens,
} from '../web/src/lib/refSearch.ts';
import type { GitRefLike } from '../web/src/lib/refSearch.ts';

const sampleRefs: GitRefLike[] = [
  { id: 'refs/heads/feature/login-screen', name: 'feature/login-screen', kind: 'local' },
  { id: 'refs/heads/domain-refactor', name: 'domain-refactor', kind: 'local' },
  { id: 'refs/heads/main', name: 'main', kind: 'local', current: true },
  { id: 'refs/heads/main-backup', name: 'main-backup', kind: 'local' },
  { id: 'refs/heads/fix/main-thread', name: 'fix/main-thread', kind: 'local' },
  { id: 'refs/remotes/origin/main', name: 'origin/main', kind: 'remote' },
  { id: 'refs/remotes/origin/feature/login-api', name: 'origin/feature/login-api', kind: 'remote' },
  { id: 'refs/tags/v1.0.0', name: 'v1.0.0', kind: 'tag' },
];

test('parseRefSearchTokens splits ASCII and full-width whitespace, lowercases, and deduplicates', () => {
  assert.deepEqual(parseRefSearchTokens('  Feat　Login  feat '), ['feat', 'login']);
  assert.deepEqual(parseRefSearchTokens('   '), []);
});

test('filterRefGroups keeps groups on empty query and ranks exact, prefix, boundary, and substring matches', () => {
  const all = filterRefGroups(sampleRefs, '');
  assert.deepEqual(all.map(g => g.kind), ['local', 'remote', 'tag']);
  assert.equal(all[0].items.length, 5);

  const mainMatches = filterRefGroups(sampleRefs, 'MAIN');
  assert.deepEqual(mainMatches.map(g => g.kind), ['local', 'remote']);
  assert.deepEqual(mainMatches[0].items.map(r => r.name), [
    'main',
    'main-backup',
    'fix/main-thread',
    'domain-refactor',
  ]);
  assert.deepEqual(mainMatches[1].items.map(r => r.name), ['origin/main']);
});

test('filterRefGroups supports space-separated AND partial matching regardless of order', () => {
  const results = filterRefGroups(sampleRefs, 'login feat');
  assert.deepEqual(results.map(g => g.kind), ['local', 'remote']);
  assert.deepEqual(results[0].items.map(r => r.name), ['feature/login-screen']);
  assert.deepEqual(results[1].items.map(r => r.name), ['origin/feature/login-api']);

  assert.equal(matchesRefTokens('feature/login-screen', ['screen', 'feat']), true);
  assert.equal(matchesRefTokens('feature/login-screen', ['screen', 'api']), false);
});

test('buildHighlightSegments merges overlapping and adjacent token matches safely', () => {
  assert.deepEqual(buildHighlightSegments('feature/login-screen', 'feat login'), [
    { text: 'feat', matched: true },
    { text: 'ure/', matched: false },
    { text: 'login', matched: true },
    { text: '-screen', matched: false },
  ]);

  assert.deepEqual(buildHighlightSegments('abcdef', 'abc bcd'), [
    { text: 'abcd', matched: true },
    { text: 'ef', matched: false },
  ]);

  assert.deepEqual(buildHighlightSegments('main', ''), [
    { text: 'main', matched: false },
  ]);
});

test('estimateRefDisplayWidthChars measures longest ref with badge and full-width labels', () => {
  assert.equal(estimateRefDisplayWidthChars(sampleRefs), 'origin/feature/login-api'.length);
  assert.equal(
    estimateRefDisplayWidthChars([{ id: 'refs/heads/main', name: 'main', kind: 'local', current: true }]),
    10,
  );
  assert.equal(estimateRefDisplayWidthChars([], 'すべての履歴'), 12);
});
