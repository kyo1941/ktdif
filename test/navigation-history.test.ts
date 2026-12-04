import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRouteUrl,
  extractRoutePayload,
  isSentinelPayload,
  parseRouteUrl,
  routeStateEquals,
} from '../web/src/lib/navigationHistory.ts';
import type { AppRouteState } from '../web/src/lib/navigationHistory.ts';

const sampleRoute: AppRouteState = {
  repoPath: '/Users/dev/project',
  mode: 'pr',
  baseRef: 'refs/heads/main',
  headRef: 'refs/heads/feat/login',
  prTab: 'commits',
  prCommitFrom: null,
  prCommitRev: null,
  historyRef: '',
  commitFrom: null,
  commitRev: null,
  inspectorOpen: true,
  inspectorIndex: 2,
};

test('buildRouteUrl and parseRouteUrl roundtrip PR and commit mode URLs', () => {
  const prUrl = buildRouteUrl(sampleRoute);
  assert.ok(prUrl.startsWith('/?'));
  const parsedPr = parseRouteUrl(prUrl.slice(1));
  assert.deepEqual(parsedPr, {
    mode: 'pr',
    baseRef: 'refs/heads/main',
    headRef: 'refs/heads/feat/login',
    prTab: 'commits',
  });

  const prCommitUrl = buildRouteUrl({ ...sampleRoute, prTab: 'files', prCommitRev: 'abc1234' });
  assert.deepEqual(parseRouteUrl(prCommitUrl.slice(1)), {
    mode: 'pr',
    baseRef: 'refs/heads/main',
    headRef: 'refs/heads/feat/login',
    prCommitRev: 'abc1234',
  });

  const prRangeUrl = buildRouteUrl({
    ...sampleRoute,
    prTab: 'files',
    prCommitFrom: '1111111',
    prCommitRev: '2222222',
  });
  assert.deepEqual(parseRouteUrl(prRangeUrl.slice(1)), {
    mode: 'pr',
    baseRef: 'refs/heads/main',
    headRef: 'refs/heads/feat/login',
    prCommitFrom: '1111111',
    prCommitRev: '2222222',
  });

  const commitUrl = buildRouteUrl({
    ...sampleRoute,
    mode: 'commit',
    historyRef: 'refs/heads/main',
    commitRev: 'deadbeef',
  });
  assert.deepEqual(parseRouteUrl(commitUrl.slice(1)), {
    mode: 'commit',
    historyRef: 'refs/heads/main',
    commitRev: 'deadbeef',
  });

  const commitRangeUrl = buildRouteUrl({
    ...sampleRoute,
    mode: 'commit',
    historyRef: 'refs/heads/main',
    commitFrom: 'aaaaaaa',
    commitRev: 'bbbbbbb',
  });
  assert.deepEqual(parseRouteUrl(commitRangeUrl.slice(1)), {
    mode: 'commit',
    historyRef: 'refs/heads/main',
    commitFrom: 'aaaaaaa',
    commitRev: 'bbbbbbb',
  });
});

test('sentinel and route payload guards validate history state safely', () => {
  assert.equal(isSentinelPayload({ __ktdif: true, kind: 'sentinel' }), true);
  assert.equal(isSentinelPayload({ __ktdif: true, kind: 'route', route: sampleRoute }), false);
  assert.equal(isSentinelPayload(null), false);

  const extracted = extractRoutePayload({ __ktdif: true, kind: 'route', route: sampleRoute });
  assert.deepEqual(extracted, sampleRoute);
  assert.equal(extractRoutePayload({ __ktdif: true, kind: 'sentinel' }), null);
  assert.equal(extractRoutePayload({ foo: 'bar' }), null);

  assert.equal(routeStateEquals(sampleRoute, extracted), true);
  assert.equal(routeStateEquals(sampleRoute, { ...sampleRoute, inspectorIndex: 1 }), false);
});
