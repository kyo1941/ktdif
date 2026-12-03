import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { review } from '../src/application/service.ts';
import { git } from '../src/infrastructure/git.ts';
import { repository } from '../src/infrastructure/repository.ts';

test('diff sides retain their commit, path, and line through a rename', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ktdif-test-'));
  const run = (...args: string[]) => git(root, args);
  async function commit(subject: string) {
    await run('add', '--all');
    await run('-c', 'user.name=ktdif fixture', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', subject,
      '-m', 'Co-authored-by: Codex <codex@openai.com>');
    return (await run('rev-parse', 'HEAD')).toString().trim();
  }

  try {
    await run('init', '-q');
    await mkdir(join(root, 'src'));
    const before = 'src/Old Name.kt';
    const after = 'src/新しい名前.kt';
    const unchanged = 'src/Library.kt';
    const lines = ['package demo', '', 'class Name(val word: String)', '', 'fun greeting() = oldName()', '',
      'fun oldName() = Name("old value")', 'fun newName() = Name("new value")', ''];
    await writeFile(join(root, before), lines.join('\n'));
    await writeFile(join(root, unchanged), 'package demo\n\nfun library() = "stable"\n');
    const parent = await commit('Initial files');
    await rename(join(root, before), join(root, after));
    lines[4] = 'fun greeting() = newName()';
    await writeFile(join(root, after), lines.join('\n'));
    const revision = await commit('Rename Kotlin file');
    await writeFile(join(root, after), '// Uncommitted text\n');

    const app = review(repository, {
      async find(_root, source) {
        return [
          { revision: source.revision, path: unchanged, line: 2, character: 4 },
          { revision: source.revision === parent ? revision : parent, path: unchanged, line: 2, character: 4 },
          { revision: source.revision, path: 'missing.kt', line: 0, character: 0 },
        ];
      },
    });
    const commits = await repository.commits(root, 0);
    assert.deepEqual(commits.entries.map(entry => entry.revision), [revision, parent]);
    await run('branch', 'old-review', parent);
    await run('tag', 'initial', parent);
    const refs = await app.refs(root);
    assert.ok(refs.some(ref => ref.id === 'refs/heads/old-review' && ref.kind === 'local'));
    assert.ok(refs.some(ref => ref.id === 'refs/tags/initial' && ref.kind === 'tag'));
    const filtered = await app.commits(root, 0, 'refs/heads/old-review');
    assert.deepEqual(filtered.entries.map(entry => entry.revision), [parent]);
    const snapshot = await app.commit(root, revision);
    assert.deepEqual(snapshot.files, [{ status: 'R', before, after }]);

    const diff = await app.diff(root, revision, 0);
    assert.deepEqual(diff.left, { revision: parent, path: before });
    assert.deepEqual(diff.right, { revision, path: after });
    const changed = diff.hunks.flatMap(hunk => hunk.rows).find(row => row.left?.kind === 'deletion');
    assert.deepEqual(changed, {
      left: { number: 5, text: 'fun greeting() = oldName()', kind: 'deletion' },
      right: { number: 5, text: 'fun greeting() = newName()', kind: 'addition' },
    });
    for (const source of [diff.left, diff.right]) {
      assert.ok(source);
      const result = await app.definition(root, source, { line: 4, character: 17 });
      assert.deepEqual(result, [{ revision: source.revision, path: unchanged, line: 2, character: 4 }]);
    }
    const initial = await app.commit(root, parent);
    const index = initial.files.findIndex(change => change.after === before);
    const added = await app.diff(root, parent, index);
    assert.equal(added.left, null);
    assert.deepEqual(added.right, { revision: parent, path: before });
    assert.equal(added.hunks[0].rows[4].right?.text, 'fun greeting() = oldName()');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
