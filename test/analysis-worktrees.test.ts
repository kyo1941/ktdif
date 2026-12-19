import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { AnalysisWorktrees } from '../src/infrastructure/analysis-worktrees.ts';
import { git } from '../src/infrastructure/git.ts';

test('the disk limit evicts older worktrees and skips oversized worktrees', async () => {
  const worktrees = new AnalysisWorktrees(180_000);
  try {
    const [first, second, third, oversized] = await Promise.all([
      worktrees.create(), worktrees.create(), worktrees.create(), worktrees.create(),
    ]);
    await Promise.all([
      ...[first, second, third].map(dir => writeFile(join(dir, 'index'), Buffer.alloc(70_000))),
      writeFile(join(oversized, 'index'), Buffer.alloc(181_000)),
    ]);

    await worktrees.retain('/repo', 'first', first);
    await worktrees.retain('/repo', 'second', second);
    await worktrees.retain('/repo', 'oversized', oversized);
    await worktrees.retain('/repo', 'third', third);

    assert.equal(await worktrees.take('/repo', 'first'), undefined);
    assert.equal(await worktrees.take('/repo', 'oversized'), undefined);
    await assert.rejects(access(first), { code: 'ENOENT' });
    await assert.rejects(access(oversized), { code: 'ENOENT' });
    assert.equal(await worktrees.take('/repo', 'second'), second);
    assert.equal(await worktrees.take('/repo', 'second'), undefined);
    await worktrees.close();
    await assert.rejects(access(dirname(third)), { code: 'ENOENT' });
  } finally {
    await worktrees.close();
  }
});

test('only an adjacent compatible commit in the same repo can seed a fresh index', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'ktdif-index-seed-'));
  const cache = new AnalysisWorktrees();
  const signal = new AbortController().signal;
  try {
    await git(repo, ['init', '--quiet']);
    await mkdir(join(repo, 'src/main/kotlin'), { recursive: true });
    async function commit(path: string, text: string) {
      await writeFile(join(repo, path), text);
      await git(repo, ['add', '--', path]);
      await git(repo, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', text]);
      return (await git(repo, ['rev-parse', 'HEAD'])).toString().trim();
    }
    const first = await commit('src/main/kotlin/Main.kt', 'fun answer() = 41');
    const second = await commit('src/main/kotlin/Main.kt', 'fun answer() = 42');
    const third = await commit('build.gradle.kts', 'plugins {}');
    const source = await cache.create();
    await mkdir(join(source, 'index'));
    await writeFile(join(source, 'index', 'file'), 'ready index');
    await cache.retain(repo, first, source);

    const destination = await cache.create();
    assert.equal(await cache.copyAdjacentIndex(repo + '-other', second, destination, signal), undefined);
    assert.equal(await cache.copyAdjacentIndex(repo, third, destination, signal), undefined);
    assert.equal(await cache.copyAdjacentIndex(repo, second, destination, signal), first);
    assert.equal(await readFile(join(destination, 'index', 'file'), 'utf8'), 'ready index');
    assert.equal(await cache.take(repo, first), source);
    await cache.retain(repo, second, destination);
    assert.equal(await cache.copyAdjacentIndex(repo, third, await cache.create(), signal), undefined);
  } finally {
    await cache.close();
    await rm(repo, { recursive: true, force: true });
  }
});
