import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { AnalysisWorktrees } from '../src/infrastructure/analysis-worktrees.ts';
import { git } from '../src/infrastructure/git.ts';
import { KotlinIndexes, projectModelKey } from '../src/infrastructure/kotlin-indexes.ts';

async function temporary(t: { after(fn: () => Promise<void>): void }) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'ktdif-index-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function repository(path: string) {
  await mkdir(path);
  await git(path, ['init', '--quiet']);
  return async (file: string, text: string) => {
    await mkdir(dirname(join(path, file)), { recursive: true });
    await writeFile(join(path, file), text);
    await git(path, ['add', '--', file]);
    await git(path, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', text]);
    return (await git(path, ['rev-parse', 'HEAD'])).toString().trim();
  };
}

const exists = (path: string) => access(path).then(() => true, () => false);

test('closing removes every analysis worktree', async () => {
  const worktrees = new AnalysisWorktrees();
  const directory = await worktrees.create();
  await worktrees.close();
  assert.equal(await exists(dirname(directory)), false);
});

test('only changes that leave the Gradle model alone keep the project model key', async t => {
  const path = join(await temporary(t), 'repo');
  const commit = await repository(path);
  const key = (revision: string) => projectModelKey(path, revision, new AbortController().signal);

  const first = await key(await commit('build.gradle.kts', 'plugins {}'));
  assert.equal(await key(await commit('core/src/main/kotlin/Main.kt', 'fun answer() = 41')), first);
  assert.equal(await key(await commit('src/commonMain/composeResources/values/strings.xml', '<resources/>')), first);
  assert.equal(await key(await commit('docs/design.md', '# Design')), first);

  const androidResource = await key(await commit('src/main/res/values/strings.xml', '<resources/>'));
  assert.notEqual(androidResource, first);
  const buildLogic = await key(await commit('build-logic/src/main/kotlin/Convention.kt', 'class Convention'));
  assert.notEqual(buildLogic, androidResource);
  assert.notEqual(await key(await commit('build.gradle.kts', 'plugins { java }')), buildLogic);
});

test('a stored index outlives the process together with the files Gradle generated for it', async t => {
  const directory = await temporary(t);
  const worktree = join(directory, 'worktree');
  const commit = await repository(worktree);
  await commit('ui/src/commonMain/composeResources/values/strings.xml', '<resources/>');
  const accessors = 'ui/build/generated/compose/resourceGenerator/kotlin/commonMainResourceAccessors';
  await mkdir(join(worktree, accessors), { recursive: true });
  await writeFile(join(worktree, accessors, 'Strings.kt'), 'val title = "Title"');
  const library = '.kotlin/metadata/kotlinTransformedMetadataLibraries/stdlib.klib';
  await mkdir(dirname(join(worktree, library)), { recursive: true });
  await writeFile(join(worktree, library), 'library');
  await mkdir(join(directory, 'index'));
  await writeFile(join(directory, 'index', 'file'), 'ready index');

  const root = join(directory, 'store');
  await new KotlinIndexes(root).save('key', join(directory, 'index'), worktree);

  const restored = { index: join(directory, 'next', 'index'), generated: join(directory, 'next', 'generated') };
  const nextRun = new KotlinIndexes(root);
  assert.equal(await nextRun.restore('other', restored), false);
  assert.equal(await nextRun.restore('key', restored), true);
  assert.equal(await readFile(join(restored.index, 'file'), 'utf8'), 'ready index');
  assert.equal(await readFile(join(restored.generated, library), 'utf8'), 'library');
  assert.deepEqual(await readdir(join(restored.generated, accessors)), []);

  await nextRun.forget('key');
  assert.equal(await nextRun.restore('key', restored), false);
});

test('the disk limit drops the least recently used indexes and skips oversized ones', async t => {
  const directory = await temporary(t);
  const worktree = join(directory, 'worktree');
  await repository(worktree);
  const root = join(directory, 'store');
  const indexes = new KotlinIndexes(root, 180_000);
  const save = async (key: string, bytes: number) => {
    const index = join(directory, key);
    await mkdir(index);
    await writeFile(join(index, 'file'), Buffer.alloc(bytes));
    await indexes.save(key, index, worktree);
  };

  await save('first', 70_000);
  await save('second', 70_000);
  await utimes(join(root, 'first'), new Date(1_000), new Date(1_000));
  await utimes(join(root, 'second'), new Date(2_000), new Date(2_000));
  await indexes.restore('first', { index: join(directory, 'used'), generated: join(directory, 'used-generated') });
  await save('oversized', 181_000);
  assert.deepEqual((await readdir(root)).sort(), ['first', 'second']);
  await save('third', 70_000);
  assert.deepEqual((await readdir(root)).sort(), ['first', 'third']);
});
