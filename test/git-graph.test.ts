import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDecorations } from '../src/infrastructure/git.ts';
import { buildGitGraph } from '../web/src/lib/gitGraph.ts';

function makeCommit(revision: string, parents: string[], subject = revision) {
  return {
    revision,
    parents,
    author: 'Tester',
    date: '2026-12-03T10:00:00+09:00',
    subject,
  };
}

test('parseDecorations extracts HEAD, local, remote, and tag refs while skipping remote HEAD', () => {
  const refs = parseDecorations(
    'HEAD -> refs/heads/main, refs/remotes/origin/main, refs/remotes/origin/HEAD, tag: refs/tags/v1.0.0, refs/heads/feat/graph',
  );
  assert.deepEqual(refs, [
    { name: 'main', kind: 'local', head: true },
    { name: 'origin/main', kind: 'remote' },
    { name: 'v1.0.0', kind: 'tag' },
    { name: 'feat/graph', kind: 'local' },
  ]);

  assert.deepEqual(parseDecorations('HEAD'), [{ name: 'HEAD', kind: 'head', head: true }]);
  assert.deepEqual(parseDecorations(''), []);
});

test('buildGitGraph keeps linear commits on a single lane', () => {
  const graph = buildGitGraph([
    makeCommit('c3', ['c2']),
    makeCommit('c2', ['c1']),
    makeCommit('c1', []),
  ]);

  assert.equal(graph.laneCount, 1);
  assert.deepEqual(graph.rows.map(r => r.lane), [0, 0, 0]);
  assert.equal(graph.rows[0].upperSegments.length, 0);
  assert.equal(graph.rows[0].lowerSegments.length, 1);
  assert.equal(graph.rows[2].lowerSegments.length, 0);
});

test('buildGitGraph handles merge and branch convergence back onto the main trunk', () => {
  const graph = buildGitGraph([
    makeCommit('merge', ['main2', 'feat1']),
    makeCommit('feat1', ['base']),
    makeCommit('main2', ['base']),
    makeCommit('base', []),
  ]);

  assert.equal(graph.laneCount, 2);
  // Merge sits on lane 0, forks second parent onto lane 1
  assert.equal(graph.rows[0].lane, 0);
  assert.equal(graph.rows[0].isMerge, true);
  assert.deepEqual(
    graph.rows[0].lowerSegments.map(s => [s.fromLane, s.toLane]),
    [[0, 0], [0, 1]],
  );

  // feat1 sits on lane 1 while main2's lane 0 passes through untouched
  assert.equal(graph.rows[1].lane, 1);
  assert.ok(graph.rows[1].upperSegments.some(s => s.fromLane === 0 && s.toLane === 0));

  // main2 sits on lane 0 while feat1's base expectation passes through on lane 1
  assert.equal(graph.rows[2].lane, 0);
  assert.ok(graph.rows[2].upperSegments.some(s => s.fromLane === 1 && s.toLane === 1));

  // base converges both lane 0 and lane 1 smoothly onto lane 0
  assert.equal(graph.rows[3].lane, 0);
  assert.deepEqual(
    graph.rows[3].upperSegments.map(s => [s.fromLane, s.toLane]),
    [[0, 0], [1, 0]],
  );
  assert.equal(graph.rows[3].lowerSegments.length, 0);
});

test('buildGitGraph reuses freed lanes for subsequent branches', () => {
  const graph = buildGitGraph([
    makeCommit('tipA', ['common']),
    makeCommit('tipB', ['common']),
    makeCommit('common', ['root']),
    makeCommit('root', []),
  ]);

  assert.equal(graph.laneCount, 2);
  assert.equal(graph.rows[0].lane, 0);
  assert.equal(graph.rows[1].lane, 1);
  assert.equal(graph.rows[2].lane, 0);
  assert.deepEqual(
    graph.rows[2].upperSegments.map(s => [s.fromLane, s.toLane]),
    [[0, 0], [1, 0]],
  );
  assert.equal(graph.rows[3].lane, 0);
});
