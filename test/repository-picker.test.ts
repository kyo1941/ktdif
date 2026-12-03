import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { loadViewedFiles, rememberRepository, saveViewedFiles } from '../web/src/lib/storage.ts';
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

test('viewed files persist across reloads and auto-uncheck only when file diffHash changes', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => { values.set(key, value); } };

  const initialFiles = [
    { status: 'M', before: 'src/A.kt', after: 'src/A.kt', additions: 3, deletions: 1, diffHash: 'M:111:222:src/A.kt:src/A.kt' },
    { status: 'M', before: 'src/B.kt', after: 'src/B.kt', additions: 1, deletions: 0, diffHash: 'M:333:444:src/B.kt:src/B.kt' },
  ];

  saveViewedFiles('/repo', 'pr:main..feat', new Set(['src/A.kt', 'src/B.kt']), initialFiles, storage);

  // Plain reload with identical diffHashes keeps both checked
  const reloaded = loadViewedFiles('/repo', 'pr:main..feat', initialFiles, storage);
  assert.deepEqual([...reloaded.viewed], ['src/A.kt', 'src/B.kt']);
  assert.equal(reloaded.invalidatedCount, 0);

  // New commit modifies src/B.kt while leaving src/A.kt untouched -> only src/B.kt is unchecked
  const updatedFiles = [
    { status: 'M', before: 'src/A.kt', after: 'src/A.kt', additions: 3, deletions: 1, diffHash: 'M:111:222:src/A.kt:src/A.kt' },
    { status: 'M', before: 'src/B.kt', after: 'src/B.kt', additions: 2, deletions: 0, diffHash: 'M:333:555:src/B.kt:src/B.kt' },
  ];
  const afterCommit = loadViewedFiles('/repo', 'pr:main..feat', updatedFiles, storage);
  assert.deepEqual([...afterCommit.viewed], ['src/A.kt']);
  assert.equal(afterCommit.invalidatedCount, 1);
});
