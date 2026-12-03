import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { rememberRepository } from '../public/repository-picker.js';
import { browseDirectories } from '../src/infrastructure/directories.ts';

test('folder picker lists ordinary folders and recognizes Git roots and linked worktrees', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ktdif-folders-'));
  try {
    await mkdir(join(root, 'source', '.git'), { recursive: true });
    await mkdir(join(root, 'worktree'));
    await mkdir(join(root, 'other'));
    await mkdir(join(root, '.hidden'));
    await writeFile(join(root, 'worktree', '.git'), 'gitdir: /example/worktrees/worktree\n');
    await writeFile(join(root, 'notes.txt'), 'not a folder');

    const result = await browseDirectories(root);
    assert.equal(result.parent, dirname(root));
    assert.deepEqual(result.folders.map(folder => [folder.name, folder.repository]), [
      ['source', true], ['worktree', true], ['other', false],
    ]);
    assert.equal((await browseDirectories(join(root, 'worktree'))).repository, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('recent repositories are unique, newest first, and capped at five', () => {
  const values = new Map([['ktdif.repo', '/legacy']]);
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  rememberRepository('/new', storage);
  assert.deepEqual(JSON.parse(values.get('ktdif.recentRepositories')!), ['/new', '/legacy']);
  for (const path of ['/a', '/b', '/c', '/d', '/e', '/b']) rememberRepository(path, storage);
  assert.deepEqual(JSON.parse(values.get('ktdif.recentRepositories')!), ['/b', '/e', '/d', '/c', '/a']);
});
