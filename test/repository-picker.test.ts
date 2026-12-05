import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { loadViewedFiles, rememberRepository, saveViewedFiles } from '../web/src/lib/storage.ts';
import { filterFoldersByPrefix, formatDirectoryInput, parsePathSearchInput } from '../web/src/lib/pathSearch.ts';
import { browseDirectories, expandHomePath } from '../src/infrastructure/directories.ts';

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

test('path search parses absolute, tilde, and relative prefix queries and filters strictly by prefix', () => {
  assert.equal(expandHomePath('~', '/Users/dev'), '/Users/dev');
  assert.equal(expandHomePath('~/work/ktdif', '/Users/dev'), '/Users/dev/work/ktdif');
  assert.equal(expandHomePath('/tmp/repo', '/Users/dev'), '/tmp/repo');

  assert.equal(formatDirectoryInput('/Users/dev'), '/Users/dev/');
  assert.equal(formatDirectoryInput('/'), '/');

  assert.deepEqual(
    parsePathSearchInput('/Users/dev/', '/Users/dev', '/Users/dev'),
    { targetDir: '/Users/dev', prefix: '' },
  );
  assert.deepEqual(
    parsePathSearchInput('/Users/dev/kt', '/Users/dev', '/Users/dev'),
    { targetDir: '/Users/dev', prefix: 'kt' },
  );
  assert.deepEqual(
    parsePathSearchInput('~/work/app', '/Users/dev', '/Users/dev'),
    { targetDir: '/Users/dev/work', prefix: 'app' },
  );
  assert.deepEqual(
    parsePathSearchInput('ktd', '/Users/dev', '/Users/dev'),
    { targetDir: '/Users/dev', prefix: 'ktd' },
  );
  assert.deepEqual(
    parsePathSearchInput('work/my', '/Users/dev', '/Users/dev'),
    { targetDir: '/Users/dev/work', prefix: 'my' },
  );
  assert.deepEqual(
    parsePathSearchInput('/', '/Users/dev', '/Users/dev'),
    { targetDir: '/', prefix: '' },
  );

  const folders = [
    { name: 'ktdif', path: '/Users/dev/ktdif', repository: true },
    { name: 'KotlinApp', path: '/Users/dev/KotlinApp', repository: true },
    { name: 'my-ktdif', path: '/Users/dev/my-ktdif', repository: true },
  ];
  assert.deepEqual(
    filterFoldersByPrefix(folders, 'kt').map(f => f.name),
    ['ktdif'],
  );
  assert.deepEqual(
    filterFoldersByPrefix(folders, 'k').map(f => f.name),
    ['ktdif', 'KotlinApp'],
  );
  assert.deepEqual(
    filterFoldersByPrefix(folders, '').map(f => f.name),
    ['ktdif', 'KotlinApp', 'my-ktdif'],
  );
});
