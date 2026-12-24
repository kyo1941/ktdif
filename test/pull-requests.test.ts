import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fetchPullRequests, git, listCommits, listSelectableRefs, pullRequestRefs, repoDefaults, repositoryPath } from '../src/infrastructure/git.ts';
import { gitHubFailure, pullRequestsOn } from '../src/infrastructure/github.ts';
import type { PullRequest } from '../web/src/api.ts';
import { groupByStack, pullRequestOf } from '../web/src/lib/pullRequests.ts';

test('a pull request is fetched without moving any ref the user owns', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ktdif-pull-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const upstream = join(directory, 'acme', 'shop');
  const local = join(directory, 'local');
  await mkdir(upstream, { recursive: true });
  await git(upstream, ['init', '--quiet', '--initial-branch=main']);
  const commit = async (text: string) => {
    await writeFile(join(upstream, 'file'), text);
    await git(upstream, ['add', 'file']);
    await git(upstream, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', text]);
    return (await git(upstream, ['rev-parse', 'HEAD'])).toString().trim();
  };
  await commit('first');
  await git(directory, ['clone', '--quiet', upstream, local]);
  const base = await commit('second');
  await git(upstream, ['checkout', '--quiet', '-b', 'feature/pay']);
  const head = await commit('pay');
  await git(upstream, ['update-ref', 'refs/pull/7/head', head]);
  await git(upstream, ['branch', 'release', base]);

  const ownRefs = async () => (await git(local, ['for-each-ref', 'refs/heads', 'refs/remotes', 'refs/tags'])).toString();
  const before = await ownRefs();
  const pullRequest = { number: 7, url: `file://${upstream}/pull/7`, baseBranch: 'main', headBranch: 'feature/pay' };
  await git(local, ['config', 'remote.origin.url', `file://${upstream}`]);

  await fetchPullRequests(local, [pullRequest]);
  const refs = pullRequestRefs(pullRequest);
  assert.deepEqual(refs, { baseRef: 'refs/ktdif/pull/7/base/main', headRef: 'refs/ktdif/pull/7/head/feature/pay' });
  assert.equal((await git(local, ['rev-parse', refs.headRef])).toString().trim(), head);
  assert.equal((await git(local, ['rev-parse', refs.baseRef])).toString().trim(), base);
  assert.equal(await ownRefs(), before);

  const names = async () => (await listSelectableRefs(local)).filter(ref => ref.kind === 'pull').map(ref => ref.name);
  assert.deepEqual(await names(), ['main (#7)', 'feature/pay (#7)']);
  assert.deepEqual((await listCommits(local, 0)).entries.map(entry => entry.subject), ['first']);
  assert.equal((await repoDefaults(local)).currentRef, 'refs/heads/main');

  await fetchPullRequests(local, [{ ...pullRequest, baseBranch: 'release' }]);
  assert.deepEqual(await names(), ['release (#7)', 'feature/pay (#7)']);
});

test('remotes of the same repository match across URL styles', () => {
  for (const url of [
    'git@github.com:Acme/shop.git', 'git@github-work:acme/shop.git', 'ssh://git@github.com/acme/shop.git',
    'https://github.com/acme/shop', 'https://github.com/acme/shop.git/',
  ]) assert.equal(repositoryPath(url), 'acme/shop');
  assert.notEqual(repositoryPath('git@github.com:fork/shop.git'), 'acme/shop');
});

test('GitHub failures tell the user what to do next', () => {
  assert.match(gitHubFailure({ code: 'ENOENT' }).message, /GitHub CLI/);
  assert.match(gitHubFailure({ code: 4, stderr: 'To get started with GitHub CLI, please run:  gh auth login' }).message, /ログイン/);
  assert.match(gitHubFailure({ code: 1, stderr: 'no git remotes found' }).message, /リモート/);
  assert.equal(gitHubFailure({ code: 1, stderr: 'no git remotes found' }).severity, 'warning');
  assert.equal(gitHubFailure({ code: 'ENOENT' }).severity, 'error');
});

test('a comparison finds its pull request from a local, remote-tracking, or fetched head', () => {
  const pull = (number: number, headBranch: string, baseBranch: string, fromFork = false): PullRequest => ({
    number, headBranch, baseBranch, fromFork, title: '', url: '', author: '', headRevision: '', draft: false, updatedAt: '', stack: null,
  });
  const pulls = [pull(1, 'main', 'main', true), pull(2, 'feature/pay', 'main'), pull(3, 'feature/pay', 'release')];
  const numberOf = (base: string, head: string) => pullRequestOf(pulls, base, head)?.number;

  assert.equal(numberOf('refs/heads/main', 'refs/heads/feature/pay'), 2);
  assert.equal(numberOf('refs/remotes/origin/release', 'refs/remotes/origin/feature/pay'), 3);
  assert.equal(numberOf('refs/heads/other', 'refs/heads/feature/pay'), 2);
  assert.equal(numberOf('refs/ktdif/pull/1/base/main', 'refs/ktdif/pull/1/head/main'), 1);
  assert.equal(numberOf('refs/heads/feature/pay', 'refs/heads/main'), undefined);
  assert.equal(numberOf('refs/heads/main', 'refs/tags/feature/pay'), undefined);
});

test('listed pull requests open without asking the host again until the latest is requested', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ktdif-pull-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const upstream = join(directory, 'acme', 'shop');
  const local = join(directory, 'local');
  await mkdir(upstream, { recursive: true });
  await git(upstream, ['init', '--quiet', '--initial-branch=main']);
  const push = async (number: number, message: string) => {
    await git(upstream, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '--allow-empty', '-m', message]);
    const revision = (await git(upstream, ['rev-parse', 'HEAD'])).toString().trim();
    await git(upstream, ['update-ref', `refs/pull/${number}/head`, revision]);
    return revision;
  };
  const pull = (number: number, headRevision: string): PullRequest => ({
    number, headRevision, headBranch: `feature/${number}`, baseBranch: 'main', url: `file://${upstream}/pull/${number}`,
    title: '', author: '', fromFork: false, draft: false, updatedAt: '', stack: null,
  });
  const open = new Map([[1, pull(1, await push(1, 'one'))], [2, pull(2, await push(2, 'two'))]]);
  await git(directory, ['clone', '--quiet', upstream, local]);
  await git(local, ['config', 'remote.origin.url', `file://${upstream}`]);
  const asked: number[] = [];
  const pullRequests = pullRequestsOn({
    list: async () => [...open.values()],
    find: async (_root, number) => { asked.push(number); return open.get(number)!; },
    description: async () => ({ html: '' }),
  });
  const headOf = async (number: number, latest = false) => {
    const { headRef } = await pullRequests.open(local, number, { latest });
    return (await git(local, ['rev-parse', headRef])).toString().trim();
  };

  await pullRequests.list(local);
  const listed = open.get(2)!.headRevision;
  assert.deepEqual([await headOf(1), await headOf(2)], [open.get(1)!.headRevision, listed]);
  assert.deepEqual(asked, []);

  open.set(2, pull(2, await push(2, 'two again')));
  assert.equal(await headOf(2), listed);
  assert.equal(await headOf(2, true), open.get(2)!.headRevision);
  assert.deepEqual(asked, [2]);

  open.set(3, { ...pull(3, await push(3, 'three')), baseBranch: 'deleted' });
  await pullRequests.list(local);
  open.set(3, { ...open.get(3)!, baseBranch: 'main' });
  assert.equal(await headOf(3), open.get(3)!.headRevision);
  assert.deepEqual(asked, [2, 3]);
});

test('stacked pull requests are listed together from the base upwards', () => {
  const pull = (number: number, stack: PullRequest['stack'] = null): PullRequest => ({
    number, stack, headBranch: '', baseBranch: '', fromFork: false, title: '', url: '', author: '', headRevision: '', draft: false, updatedAt: '',
  });
  const entry = (number: number, position: number) => ({ number, position, size: 3 });
  const groups = groupByStack([pull(9), pull(8, entry(1, 3)), pull(7), pull(6, entry(2, 1)), pull(5, entry(1, 2)), pull(4), pull(3)]);
  assert.deepEqual(groups.map(group => [group.stack, group.pullRequests.map(({ number }) => number)]), [
    [null, [9]], [1, [5, 8]], [null, [7]], [2, [6]], [null, [4, 3]],
  ]);
});
