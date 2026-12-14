import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { extractKotlinDeclarations, looksLikeKotlinDeclaration, review } from '../src/application/service.ts';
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
    assert.equal(snapshot.files.length, 1);
    assert.deepEqual(
      { status: snapshot.files[0].status, before: snapshot.files[0].before, after: snapshot.files[0].after, additions: snapshot.files[0].additions, deletions: snapshot.files[0].deletions },
      { status: 'R', before, after, additions: 1, deletions: 1 },
    );
    assert.ok(snapshot.files[0].diffHash?.startsWith('R:'));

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

test('PR comparison uses merge-base for three-dot diff, commits, stats, and defaults', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ktdif-compare-'));
  const run = (...args: string[]) => git(root, args);
  async function commit(subject: string) {
    await run('add', '--all');
    await run('-c', 'user.name=ktdif fixture', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', subject);
    return (await run('rev-parse', 'HEAD')).toString().trim();
  }

  try {
    await run('init', '-q', '-b', 'main');
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'src/Base.kt'), 'package demo\nfun base() = 1\n');
    await writeFile(join(root, 'src/Feature.kt'), 'package demo\nfun feat() = "v1"\n');
    const mergeBase = await commit('Base commit');

    await run('checkout', '-qb', 'feature/pr-view');
    await writeFile(join(root, 'src/Feature.kt'), 'package demo\nfun feat() = "v2"\nfun extra() = true\n');
    const prCommit1 = await commit('Update feature');
    await writeFile(join(root, 'src/Added.kt'), 'package demo\nval added = 42\n');
    const prCommit2 = await commit('Add file');

    // Advance main independently after branching; three-dot diff must ignore this change.
    await run('checkout', '-q', 'main');
    await writeFile(join(root, 'src/Base.kt'), 'package demo\nfun base() = 2\n');
    await commit('Advance main');

    await run('checkout', '-q', 'feature/pr-view');

    const app = review(repository, { async find() { return []; } });
    const defaults = await app.defaults(root);
    assert.equal(defaults.defaultBase, 'refs/heads/main');
    assert.equal(defaults.currentRef, 'refs/heads/feature/pr-view');

    const comparison = await app.compare(root, 'refs/heads/main', 'refs/heads/feature/pr-view');
    assert.equal(comparison.mergeBase, mergeBase);
    assert.equal(comparison.head.revision, prCommit2);
    assert.deepEqual(comparison.commits.map(c => c.revision), [prCommit2, prCommit1]);
    assert.deepEqual(
      comparison.files.map(({ status, before, after, additions, deletions }) => ({ status, before, after, additions, deletions })),
      [
        { status: 'A', before: null, after: 'src/Added.kt', additions: 2, deletions: 0 },
        { status: 'M', before: 'src/Feature.kt', after: 'src/Feature.kt', additions: 2, deletions: 1 },
      ],
    );
    assert.ok(comparison.files.every(file => typeof file.diffHash === 'string' && file.diffHash.length > 0));

    const fileDiff = await app.fileDiff(
      root,
      { revision: comparison.mergeBase, path: 'src/Feature.kt' },
      { revision: comparison.head.revision, path: 'src/Feature.kt' },
    );
    assert.equal(fileDiff.left?.revision, mergeBase);
    assert.equal(fileDiff.right?.revision, prCommit2);
    assert.equal(fileDiff.binary, false);
    assert.ok(fileDiff.hunks.length > 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('navigate switches between definition on usages and references on declarations', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ktdif-nav-'));
  const run = (...args: string[]) => git(root, args);
  async function commit(subject: string) {
    await run('add', '--all');
    await run('-c', 'user.name=ktdif fixture', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', subject);
    return (await run('rev-parse', 'HEAD')).toString().trim();
  }

  try {
    await run('init', '-q', '-b', 'main');
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'src/Service.kt'), 'package demo\n\nfun greet() = "hello"\n');
    await writeFile(join(root, 'src/Caller.kt'), 'package demo\n\nfun run() = greet()\n');
    const rev = await commit('Add service and caller');

    const app = review(repository, {
      async find(_root, source) {
        // Clicking either usage or declaration resolves to Service.kt:2:4
        return [{ revision: source.revision, path: 'src/Service.kt', line: 2, character: 4 }];
      },
      async references(_root, source) {
        // Include both declaration (must be filtered out) and caller usage
        return [
          { revision: source.revision, path: 'src/Service.kt', line: 2, character: 4 },
          { revision: source.revision, path: 'src/Caller.kt', line: 2, character: 12 },
        ];
      },
    });

    // Clicking on usage in Caller.kt jumps to definition in Service.kt
    const fromUsage = await app.navigate(root, { revision: rev, path: 'src/Caller.kt' }, { line: 2, character: 12 }, 'auto');
    assert.equal(fromUsage.kind, 'definition');
    assert.deepEqual(fromUsage.targets, [
      { revision: rev, path: 'src/Service.kt', line: 2, character: 4, preview: 'fun greet() = "hello"' },
    ]);

    // Clicking on declaration in Service.kt switches to references (excluding self)
    const fromDecl = await app.navigate(root, { revision: rev, path: 'src/Service.kt' }, { line: 2, character: 4 }, 'auto');
    assert.equal(fromDecl.kind, 'references');
    assert.deepEqual(fromDecl.targets, [
      { revision: rev, path: 'src/Caller.kt', line: 2, character: 12, preview: 'fun run() = greet()', access: 'read' },
    ]);

    // Explicit references mode works from any position
    const explicitRefs = await app.navigate(root, { revision: rev, path: 'src/Service.kt' }, { line: 2, character: 4 }, 'references');
    assert.equal(explicitRefs.kind, 'references');
    assert.equal(explicitRefs.targets.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('navigate resolves implementations, class supertypes, overridden member supertypes, and typeDefinition', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ktdif-hier-'));
  const run = (...args: string[]) => git(root, args);
  async function commit(subject: string) {
    await run('add', '--all');
    await run('-c', 'user.name=ktdif fixture', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', subject);
    return (await run('rev-parse', 'HEAD')).toString().trim();
  }

  try {
    await run('init', '-q', '-b', 'main');
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'src/Repo.kt'), [
      'package demo',
      '',
      'interface RecipeRepo {',
      '  fun save(id: String)',
      '}',
      '',
    ].join('\n'));
    await writeFile(join(root, 'src/RoomRepo.kt'), [
      'package demo',
      '',
      'class RoomRecipeRepo : RecipeRepo {',
      '  override fun save(id: String) {}',
      '}',
      '',
    ].join('\n'));
    const rev = await commit('Add interface and implementation');

    const app = review(repository, {
      async find() { return []; },
      async implementations(_root, source) {
        return source.path === 'src/Repo.kt'
          ? [{ revision: source.revision, path: 'src/RoomRepo.kt', line: 2, character: 6 }]
          : [];
      },
      async supertypes(_root, source, position) {
        // Only return supertype when queried on the class header (line 2), not on the method (line 3)
        if (source.path === 'src/RoomRepo.kt' && position.line === 2) {
          return [{ revision: source.revision, path: 'src/Repo.kt', line: 2, character: 10 }];
        }
        return [];
      },
      async typeDefinition(_root, source) {
        return [{ revision: source.revision, path: 'src/Repo.kt', line: 2, character: 10 }];
      },
    });

    const impls = await app.navigate(root, { revision: rev, path: 'src/Repo.kt' }, { line: 2, character: 10 }, 'implementations');
    assert.equal(impls.kind, 'implementations');
    assert.deepEqual(impls.targets, [
      { revision: rev, path: 'src/RoomRepo.kt', line: 2, character: 6, preview: 'class RoomRecipeRepo : RecipeRepo {' },
    ]);

    const classSuper = await app.navigate(root, { revision: rev, path: 'src/RoomRepo.kt' }, { line: 2, character: 6 }, 'supertypes');
    assert.equal(classSuper.kind, 'supertypes');
    assert.deepEqual(classSuper.targets, [
      { revision: rev, path: 'src/Repo.kt', line: 2, character: 10, preview: 'interface RecipeRepo {' },
    ]);

    // Overridden method fallback finds `fun save` inside parent interface RecipeRepo
    const methodSuper = await app.navigate(root, { revision: rev, path: 'src/RoomRepo.kt' }, { line: 3, character: 15 }, 'supertypes');
    assert.equal(methodSuper.kind, 'supertypes');
    assert.deepEqual(methodSuper.targets, [
      { revision: rev, path: 'src/Repo.kt', line: 3, character: 6, preview: 'fun save(id: String)' },
    ]);

    // Auto hierarchy mode: interface -> concrete, concrete class/override -> abstract
    const autoDown = await app.navigate(root, { revision: rev, path: 'src/Repo.kt' }, { line: 2, character: 10 }, 'hierarchy');
    assert.equal(autoDown.kind, 'implementations');
    assert.equal(autoDown.targets[0].path, 'src/RoomRepo.kt');

    const autoUpClass = await app.navigate(root, { revision: rev, path: 'src/RoomRepo.kt' }, { line: 2, character: 6 }, 'hierarchy');
    assert.equal(autoUpClass.kind, 'supertypes');
    assert.equal(autoUpClass.targets[0].path, 'src/Repo.kt');

    const autoUpMethod = await app.navigate(root, { revision: rev, path: 'src/RoomRepo.kt' }, { line: 3, character: 15 }, 'hierarchy');
    assert.equal(autoUpMethod.kind, 'supertypes');
    assert.equal(autoUpMethod.targets[0].line, 3);

    const typeDef = await app.navigate(root, { revision: rev, path: 'src/RoomRepo.kt' }, { line: 2, character: 6 }, 'typeDefinition');
    assert.equal(typeDef.kind, 'typeDefinition');
    assert.equal(typeDef.targets[0].path, 'src/Repo.kt');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('repository state fingerprint changes when a new commit is created', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ktdif-state-'));
  const run = (...args: string[]) => git(root, args);
  async function commit(subject: string) {
    await run('add', '--all');
    await run('-c', 'user.name=ktdif fixture', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', subject);
  }

  try {
    await run('init', '-q', '-b', 'main');
    await writeFile(join(root, 'a.txt'), 'one\n');
    await commit('First commit');

    const app = review(repository, { async find() { return []; } });
    const first = await app.state(root);
    assert.ok(first.fingerprint.length > 0);
    const same = await app.state(root);
    assert.equal(same.fingerprint, first.fingerprint);

    await writeFile(join(root, 'a.txt'), 'two\n');
    await commit('Second commit');
    const second = await app.state(root);
    assert.notEqual(second.fingerprint, first.fingerprint);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('commitRange returns inclusive cumulative diff across linear commits, root commits, and disjoint branches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ktdif-range-'));
  const run = (...args: string[]) => git(root, args);
  async function commit(subject: string) {
    await run('add', '--all');
    await run('-c', 'user.name=ktdif fixture', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', subject);
    return (await run('rev-parse', 'HEAD')).toString('utf8').trim();
  }

  try {
    await run('init', '-q', '-b', 'main');
    await writeFile(join(root, 'base.txt'), 'v1\n');
    const c1 = await commit('C1 root');

    await writeFile(join(root, 'a.txt'), 'alpha\n');
    const c2 = await commit('C2 add a');

    await writeFile(join(root, 'b.txt'), 'beta\n');
    const c3 = await commit('C3 add b');

    await writeFile(join(root, 'a.txt'), 'alpha-updated\n');
    const c4 = await commit('C4 update a');

    // Create a sibling branch diverging from c2.
    await run('checkout', '-q', '-b', 'side', c2);
    await writeFile(join(root, 'side.txt'), 'side\n');
    const f1 = await commit('F1 side branch');

    const app = review(repository, { async find() { return []; } });

    // Inclusive range C2..C4 (passed in reverse order as well to verify auto-normalization).
    const rangeForward = await app.commitRange(root, c2, c4);
    const rangeReversed = await app.commitRange(root, c4, c2);
    for (const range of [rangeForward, rangeReversed]) {
      assert.equal(range.from.revision, c2);
      assert.equal(range.to.revision, c4);
      assert.equal(range.parent, c1);
      assert.equal(range.direct, undefined);
      assert.deepEqual(range.commits.map(c => c.revision), [c4, c3, c2]);
      assert.deepEqual(range.files.map(f => f.after), ['a.txt', 'b.txt']);
    }

    // Range starting from root commit (no parent -> diff-tree --root).
    const fromRoot = await app.commitRange(root, c1, c3);
    assert.equal(fromRoot.from.revision, c1);
    assert.equal(fromRoot.to.revision, c3);
    assert.equal(fromRoot.parent, null);
    assert.deepEqual(fromRoot.commits.map(c => c.revision), [c3, c2, c1]);
    assert.deepEqual(fromRoot.files.map(f => f.after), ['a.txt', 'b.txt', 'base.txt']);

    // Disjoint branches fall back to direct two-commit comparison (f1 -> c4).
    const disjoint = await app.commitRange(root, f1, c4);
    assert.equal(disjoint.direct, true);
    assert.equal(disjoint.from.revision, f1);
    assert.equal(disjoint.to.revision, c4);
    assert.equal(disjoint.parent, f1);
    assert.deepEqual(
      disjoint.files.map(f => `${f.status}:${f.after ?? f.before}`),
      ['M:a.txt', 'A:b.txt', 'D:side.txt'],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('looksLikeKotlinDeclaration identifies Kotlin declarations without matching usages', () => {
  assert.equal(looksLikeKotlinDeclaration('fun greet() = 1', 4), true);
  assert.equal(looksLikeKotlinDeclaration('  override suspend fun <T> Repo.save(x: T)', 32), true);
  assert.equal(looksLikeKotlinDeclaration('  private val userId: String = ""', 14), true);
  assert.equal(looksLikeKotlinDeclaration('data class User(val name: String)', 11), true);
  assert.equal(looksLikeKotlinDeclaration('data class User(val name: String)', 20), true);
  assert.equal(looksLikeKotlinDeclaration('sealed interface Result', 17), true);
  assert.equal(looksLikeKotlinDeclaration('typealias Handler = () -> Unit', 10), true);

  assert.equal(looksLikeKotlinDeclaration('val x = greet()', 8), false);
  assert.equal(looksLikeKotlinDeclaration('val user: User', 10), false);
  assert.equal(looksLikeKotlinDeclaration('class Impl : Base', 13), false);
  assert.equal(looksLikeKotlinDeclaration('fun run() = repo.save()', 17), false);
});

test('navigate reads from warm worktree, caches blobs, fires declaration refs in parallel, and bundles initialFile', async () => {
  const worktree = await mkdtemp(join(tmpdir(), 'ktdif-wt-'));
  const rev = '1'.repeat(40);
  try {
    await mkdir(join(worktree, 'src'));
    await writeFile(join(worktree, 'src/Service.kt'), 'package demo\n\nfun greet() = "hi"\n');
    await writeFile(join(worktree, 'src/Caller.kt'), 'package demo\n\nfun run() = greet()\n');

    let gitBlobCalls = 0;
    const events: string[] = [];
    const fakeRepo = {
      ...repository,
      async blob() {
        gitBlobCalls++;
        throw new Error('git blob should not be called when worktree has the file');
      },
    };
    const app = review(fakeRepo, {
      worktreeRoot(_root, revision) {
        return revision === rev ? worktree : null;
      },
      async find(_root, source, position) {
        events.push('find:start');
        await new Promise(resolve => setTimeout(resolve, 25));
        events.push('find:end');
        return [{ revision: source.revision, path: source.path, ...position }];
      },
      async references(_root, source) {
        events.push('refs:start');
        await new Promise(resolve => setTimeout(resolve, 25));
        events.push('refs:end');
        return [{ revision: source.revision, path: 'src/Caller.kt', line: 2, character: 12 }];
      },
    });

    const result = await app.navigate('/repo', { revision: rev, path: 'src/Service.kt' }, { line: 2, character: 4 }, 'auto');
    assert.equal(result.kind, 'references');
    assert.equal(gitBlobCalls, 0);
    // Both find and references must start before either finishes (parallel execution on declaration).
    assert.deepEqual(events.slice(0, 2).sort(), ['find:start', 'refs:start']);
    assert.equal(result.targets.length, 1);
    assert.deepEqual(result.initialFile, {
      revision: rev,
      path: 'src/Caller.kt',
      text: 'package demo\n\nfun run() = greet()\n',
    });

    // Second lookup of the exact same symbol must be served from the navigation cache without hitting LSP again.
    events.length = 0;
    const cachedResult = await app.navigate('/repo', { revision: rev, path: 'src/Service.kt' }, { line: 2, character: 4 }, 'auto');
    assert.deepEqual(events, []);
    assert.deepEqual(cachedResult, result);
  } finally {
    await rm(worktree, { recursive: true, force: true });
  }
});

test('extractKotlinDeclarations finds Kotlin declarations on changed lines while ignoring comments', () => {
  const lines = [
    'package demo',
    '// fun commentedOut() = 0',
    'class Repo(val name: String) {',
    '  suspend fun save(id: String) = id',
    '}',
  ];
  assert.deepEqual(extractKotlinDeclarations(lines, undefined, 10), [
    { line: 2, character: 6 },
    { line: 2, character: 15 },
    { line: 3, character: 14 },
  ]);
  assert.deepEqual(extractKotlinDeclarations(lines, new Set([3]), 10), [
    { line: 3, character: 14 },
  ]);
});

test('hover on declaration prefetches references, click joins in-flight prefetch, and different click aborts batch prefetch', async () => {
  const worktree = await mkdtemp(join(tmpdir(), 'ktdif-prefetch-'));
  const rev = '2'.repeat(40);
  try {
    await mkdir(join(worktree, 'src'));
    await writeFile(join(worktree, 'src/Service.kt'), 'package demo\n\nfun greet() = "hi"\nfun other() = "yo"\n');
    await writeFile(join(worktree, 'src/Caller.kt'), 'package demo\n\nfun run() = greet()\n');

    let refsCalls = 0;
    let firstRefsSignal: AbortSignal | undefined;
    let releaseFirstRefs!: () => void;
    const firstRefsGate = new Promise<void>(resolve => { releaseFirstRefs = resolve; });

    let batchSignal: AbortSignal | undefined;
    let releaseBatch!: () => void;
    const batchGate = new Promise<void>(resolve => { releaseBatch = resolve; });

    const fakeRepo = {
      ...repository,
      async blob() {
        throw new Error('worktree should serve files');
      },
    };
    const app = review(fakeRepo, {
      worktreeRoot: (_root, revision) => (revision === rev ? worktree : null),
      status: (_root, revisions) => revisions.map(revision => ({ revision, status: 'ready' })),
      async find(_root, source, position) {
        return [{ revision: source.revision, path: source.path, ...position }];
      },
      async hover() {
        return { signature: 'fun greet(): String' };
      },
      async references(_root, _source, position, _text, signal) {
        refsCalls++;
        if (position.line === 2) {
          firstRefsSignal = signal;
          await firstRefsGate;
          return [{ revision: rev, path: 'src/Caller.kt', line: 2, character: 12 }];
        }
        batchSignal = signal;
        await batchGate;
        return [];
      },
    });

    // Hover on `fun greet()` triggers background reference prefetch immediately.
    const hoverInfo = await app.hover('/repo', { revision: rev, path: 'src/Service.kt' }, { line: 2, character: 4 });
    assert.equal(hoverInfo?.signature, 'fun greet(): String');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(refsCalls, 1);
    assert.equal(firstRefsSignal?.aborted, false);

    // Clicking the same declaration while prefetch is in-flight joins it without issuing a second LSP references call.
    const navPromise = app.navigate('/repo', { revision: rev, path: 'src/Service.kt' }, { line: 2, character: 4 }, 'auto');
    releaseFirstRefs();
    const navResult = await navPromise;
    assert.equal(refsCalls, 1);
    assert.equal(navResult.kind, 'references');
    assert.equal(navResult.targets.length, 1);
    assert.equal(navResult.initialFile?.path, 'src/Caller.kt');

    // Batch prefetch starts `other()` (since `greet()` is already cached); navigating elsewhere aborts it immediately.
    const queued = await app.prefetch('/repo', rev, [{ before: null, after: 'src/Service.kt' }]);
    assert.equal(queued.queued, 1);
    await new Promise(resolve => setTimeout(resolve, 180));
    assert.equal(batchSignal?.aborted, false);

    const defLookup = await app.navigate('/repo', { revision: rev, path: 'src/Caller.kt' }, { line: 2, character: 12 }, 'definition');
    assert.equal(defLookup.kind, 'definition');
    assert.equal(batchSignal?.aborted, true);

    releaseBatch();
    app.cancelWarm('/repo');
  } finally {
    await rm(worktree, { recursive: true, force: true });
  }
});

test('definition jump automatically prefetches references of the target declaration', async () => {
  const worktree = await mkdtemp(join(tmpdir(), 'ktdif-def-prefetch-'));
  const rev = '3'.repeat(40);
  try {
    await mkdir(join(worktree, 'src'));
    await writeFile(join(worktree, 'src/Service.kt'), 'package demo\n\nfun greet() = "hi"\n');
    await writeFile(join(worktree, 'src/Caller.kt'), 'package demo\n\nfun run() = greet()\n');

    let refsCalls = 0;
    const fakeRepo = {
      ...repository,
      async blob() {
        throw new Error('worktree should serve files');
      },
    };
    const app = review(fakeRepo, {
      worktreeRoot: (_root, revision) => (revision === rev ? worktree : null),
      status: (_root, revisions) => revisions.map(revision => ({ revision, status: 'ready' })),
      async find(_root, source) {
        if (source.path === 'src/Caller.kt') {
          return [{ revision: rev, path: 'src/Service.kt', line: 2, character: 4 }];
        }
        return [{ revision: rev, path: 'src/Service.kt', line: 2, character: 4 }];
      },
      async references() {
        refsCalls++;
        return [{ revision: rev, path: 'src/Caller.kt', line: 2, character: 12 }];
      },
    });

    // Jumping from usage to definition immediately triggers background reference prefetch for Service.kt:2:4.
    const defResult = await app.navigate('/repo', { revision: rev, path: 'src/Caller.kt' }, { line: 2, character: 12 }, 'auto');
    assert.equal(defResult.kind, 'definition');
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(refsCalls, 1);

    // Subsequent click on the target declaration in the inspector hits the cache without calling LSP again.
    const refResult = await app.navigate('/repo', { revision: rev, path: 'src/Service.kt' }, { line: 2, character: 4 }, 'auto');
    assert.equal(refResult.kind, 'references');
    assert.equal(refResult.targets.length, 1);
    assert.equal(refsCalls, 1);
  } finally {
    await rm(worktree, { recursive: true, force: true });
  }
});

test('stacked branch inference selects nearest parent in linear, pre-rebase, and post-merge stacks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ktdif-stack-'));
  const run = (...args: string[]) => git(root, args);
  async function commit(file: string, content: string, subject: string) {
    await writeFile(join(root, file), content);
    await run('add', '--all');
    await run('-c', 'user.name=ktdif fixture', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', subject);
    return (await run('rev-parse', 'HEAD')).toString().trim();
  }

  try {
    await run('init', '-q', '-b', 'main');
    await commit('base.txt', 'v0\n', 'Init main');

    await run('checkout', '-qb', 'feat/a');
    await commit('a.txt', 'a1\n', 'Feat A 1');
    const featATip = await commit('a.txt', 'a2\n', 'Feat A 2');

    await run('checkout', '-qb', 'feat/b');
    await commit('b.txt', 'b1\n', 'Feat B 1');

    await run('checkout', '-qb', 'feat/c');
    await commit('c.txt', 'c1\n', 'Feat C 1');

    const app = review(repository, { async find() { return []; } });

    const defaultsC = await app.defaults(root);
    assert.equal(defaultsC.currentRef, 'refs/heads/feat/c');
    assert.equal(defaultsC.defaultBase, 'refs/heads/feat/b');

    const cmpMainToC = await app.compare(root, 'refs/heads/main', 'refs/heads/feat/c');
    assert.equal(cmpMainToC.suggestedBase, 'refs/heads/feat/b');

    await run('checkout', '-q', 'feat/b');
    const defaultsB = await app.defaults(root);
    assert.equal(defaultsB.defaultBase, 'refs/heads/feat/a');

    // Same-ref comparison must still report the inferred parent so the UI can jump back to it.
    const cmpSameA = await app.compare(root, 'refs/heads/feat/a', 'refs/heads/feat/a');
    assert.equal(cmpSameA.suggestedBase, 'refs/heads/main');

    const cmpToMain = await app.compare(root, 'refs/heads/feat/a', 'refs/heads/main');
    assert.equal(cmpToMain.suggestedBase, null);

    // Advance parent feat/a without rebasing feat/b (pre-rebase stack): feat/b must still infer feat/a.
    await run('checkout', '-q', 'feat/a');
    await commit('a.txt', 'a3\n', 'Feat A review fix');
    await run('checkout', '-q', 'feat/b');
    assert.equal((await app.defaults(root)).defaultBase, 'refs/heads/feat/a');

    // Once feat/a is merged into main, feat/b's parent falls back to main instead of stale feat/a.
    await run('checkout', '-q', 'main');
    await run('-c', 'user.name=ktdif fixture', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'merge', '--no-ff', '-qm', 'Merge feat/a', featATip);
    await run('checkout', '-q', 'feat/b');
    assert.equal((await app.defaults(root)).defaultBase, 'refs/heads/main');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('stacked branch inference ignores own remote tracking refs, sibling branches, same-commit children, and tags', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ktdif-stack-edge-'));
  const run = (...args: string[]) => git(root, args);
  async function commit(file: string, content: string, subject: string) {
    await writeFile(join(root, file), content);
    await run('add', '--all');
    await run('-c', 'user.name=ktdif fixture', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', subject);
    return (await run('rev-parse', 'HEAD')).toString().trim();
  }

  try {
    await run('init', '-q', '-b', 'main');
    const baseSha = await commit('base.txt', 'v0\n', 'Init main');

    // Sibling branch branched from old main commit before main advances.
    await run('checkout', '-qb', 'feat/old');
    await commit('old.txt', 'old\n', 'Old sibling');

    // Main advances independently.
    await run('checkout', '-q', 'main');
    await commit('main.txt', 'main2\n', 'Advance main');

    // New branch from old baseSha: must infer main, not sibling feat/old.
    await run('checkout', '-qb', 'feat/new', baseSha);
    const firstNewSha = await commit('new.txt', 'n1\n', 'New 1');
    // Simulate own remote tracking branch lagging 1 commit behind local feat/new.
    await run('update-ref', 'refs/remotes/origin/feat/new', firstNewSha);
    const secondNewSha = await commit('new.txt', 'n2\n', 'New 2');
    // Simulate a child branch created at the exact same commit as feat/new.
    await run('branch', 'feat/child-same-sha', secondNewSha);
    // Simulate both local and remote refs on feat/new for a child stacked on top.
    await run('update-ref', 'refs/remotes/origin/feat/parent-mirror', secondNewSha);
    await run('tag', 'v1.0', secondNewSha);

    const app = review(repository, { async find() { return []; } });
    const defaultsNew = await app.defaults(root);
    assert.equal(defaultsNew.currentRef, 'refs/heads/feat/new');
    assert.equal(defaultsNew.defaultBase, 'refs/heads/main');

    // Tag as head should not suggest a parent branch.
    const tagCmp = await app.compare(root, 'refs/heads/main', 'refs/tags/v1.0');
    assert.equal(tagCmp.suggestedBase, null);

    // Local parent branch is preferred over remote mirror pointing at the same commit.
    await run('checkout', '-qb', 'feat/grandchild', secondNewSha);
    await commit('grandchild.txt', 'g1\n', 'Grandchild');
    await run('branch', '-D', 'feat/child-same-sha');
    const defaultsGrandchild = await app.defaults(root);
    assert.equal(defaultsGrandchild.defaultBase, 'refs/heads/feat/new');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('hoverType resolves nested types via typeDefinition, declaration tokens, and workspace symbols', async () => {
  const worktree = await mkdtemp(join(tmpdir(), 'ktdif-hover-type-'));
  const rev = '4'.repeat(40);
  try {
    await mkdir(join(worktree, 'src'));
    await writeFile(
      join(worktree, 'src/Usage.kt'),
      'package demo\n\nfun demo(s: State) {\n  val p = s.page\n  start(p)\n}\n',
    );
    await writeFile(
      join(worktree, 'src/Types.kt'),
      [
        'package demo',
        '',
        'data class State(val page: Page.Cart)',
        'sealed interface Page {',
        '  data class Cart(val count: Int) : Page',
        '}',
        'fun start(editor: Editor): State = TODO()',
        'interface Editor',
      ].join('\n') + '\n',
    );

    const fakeRepo = {
      ...repository,
      async blob() {
        throw new Error('worktree should serve files');
      },
    };
    const app = review(fakeRepo, {
      worktreeRoot: (_root, revision) => (revision === rev ? worktree : null),
      status: (_root, revisions) => revisions.map(revision => ({ revision, status: 'ready' })),
      async find(_root, source, position) {
        if (source.path === 'src/Usage.kt' && position.line === 4) {
          return [{ revision: rev, path: 'src/Types.kt', line: 6, character: 4 }];
        }
        if (source.path === 'src/Types.kt' && position.line === 6 && position.character >= 18 && position.character <= 24) {
          return [{ revision: rev, path: 'src/Types.kt', line: 7, character: 10 }];
        }
        return [];
      },
      async typeDefinition(_root, source, position) {
        if (source.path === 'src/Usage.kt' && position.line === 3) {
          return [{ revision: rev, path: 'src/Types.kt', line: 4, character: 13 }];
        }
        return [];
      },
      async workspaceSymbols(_root, revision, query) {
        if (query === 'Page') {
          return [{ revision, path: 'src/Types.kt', line: 3, character: 17, name: 'Page', kind: 11 }];
        }
        return [];
      },
      async hover(_root, source, position) {
        if (source.path === 'src/Types.kt' && position.line === 4) {
          return { signature: 'data class Cart(val count: Int) : Page' };
        }
        if (source.path === 'src/Types.kt' && position.line === 6 && position.character >= 18) {
          return { signature: 'interface Editor' };
        }
        if (source.path === 'src/Types.kt' && position.line === 3) {
          return { signature: 'sealed interface Page' };
        }
        return null;
      },
    });

    // 1. Inferred variable `val p = s.page` -> typeDefinition resolves Cart directly.
    const cart = await app.hoverType('/repo', {
      revision: rev,
      typeName: 'Cart',
      qualifier: 'Page.Cart',
      origin: { path: 'src/Usage.kt', line: 3, character: 6 },
    });
    assert.deepEqual(cart.hover, { signature: 'data class Cart(val count: Int) : Page' });
    assert.deepEqual(cart.target, { revision: rev, path: 'src/Types.kt', line: 4, character: 13 });

    // 2. Call site `start(p)` -> definition finds `fun start(editor: Editor)` -> hovers `Editor` token.
    const editor = await app.hoverType('/repo', {
      revision: rev,
      typeName: 'Editor',
      qualifier: 'Editor',
      origin: { path: 'src/Usage.kt', line: 4, character: 2 },
    });
    assert.deepEqual(editor.hover, { signature: 'interface Editor' });
    assert.deepEqual(editor.target, { revision: rev, path: 'src/Types.kt', line: 7, character: 10 });

    // 3. Outer qualifier `Page` (not direct typeDefinition of `p`) -> workspace/symbol resolves Page.
    const page = await app.hoverType('/repo', {
      revision: rev,
      typeName: 'Page',
      qualifier: 'Page',
      origin: { path: 'src/Usage.kt', line: 3, character: 6 },
    });
    assert.deepEqual(page.hover, { signature: 'sealed interface Page' });
    assert.deepEqual(page.target, { revision: rev, path: 'src/Types.kt', line: 3, character: 17 });
  } finally {
    await rm(worktree, { recursive: true, force: true });
  }
});

test('stacked branch inference prefers matching remote refs when comparing remote branches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ktdif-stack-remote-'));
  const run = (...args: string[]) => git(root, args);
  async function commit(file: string, content: string, subject: string) {
    await writeFile(join(root, file), content);
    await run('add', '--all');
    await run('-c', 'user.name=ktdif fixture', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', subject);
    return (await run('rev-parse', 'HEAD')).toString().trim();
  }

  try {
    await run('init', '-q', '-b', 'main');
    const mainSha = await commit('base.txt', 'v0\n', 'Init main');
    await run('update-ref', 'refs/remotes/origin/main', mainSha);

    await run('checkout', '-qb', 'feat/a');
    const featASha = await commit('a.txt', 'a1\n', 'Feat A');
    await run('update-ref', 'refs/remotes/origin/feat/a', featASha);

    await run('checkout', '-qb', 'feat/b');
    const featBSha = await commit('b.txt', 'b1\n', 'Feat B');
    await run('update-ref', 'refs/remotes/origin/feat/b', featBSha);

    const app = review(repository, { async find() { return []; } });

    // Local compare prefers local parent & local trunk.
    assert.equal(
      (await app.compare(root, 'refs/heads/main', 'refs/heads/feat/b')).suggestedBase,
      'refs/heads/feat/a',
    );
    assert.equal(
      (await app.compare(root, 'refs/heads/feat/b', 'refs/heads/feat/a')).suggestedBase,
      'refs/heads/main',
    );

    // Remote compare (origin/...) prefers same-remote parent & same-remote trunk.
    assert.equal(
      (await app.compare(root, 'refs/remotes/origin/main', 'refs/remotes/origin/feat/b')).suggestedBase,
      'refs/remotes/origin/feat/a',
    );
    assert.equal(
      (await app.compare(root, 'refs/remotes/origin/feat/b', 'refs/remotes/origin/feat/a')).suggestedBase,
      'refs/remotes/origin/main',
    );
    assert.equal(
      (await app.compare(root, 'refs/remotes/origin/feat/a', 'refs/remotes/origin/main')).suggestedBase,
      null,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
