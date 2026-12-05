import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { KotlinDefinitions, parseHoverContents, parseIdleTimeoutMs, parseParallelWarm } from '../src/infrastructure/kotlin.ts';
import type { Session, SessionFactory } from '../src/infrastructure/kotlin.ts';

const revA = 'a'.repeat(40);
const revB = 'b'.repeat(40);
const revC = 'c'.repeat(40);

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeSession(root: string, readyGate: Promise<void>, signal: AbortSignal, onDispose?: () => void): Session {
  let disposed = false;
  return {
    root,
    client: {
      get alive() { return !disposed && !signal.aborted; },
      notify() {},
      async request() {
        return { uri: pathToFileURL(root + '/src/Target.kt').href, range: { start: { line: 2, character: 4 } } };
      },
    },
    opened: new Set(),
    async ready() {
      await readyGate;
      signal.throwIfAborted();
    },
    async dispose() {
      disposed = true;
      onDispose?.();
    },
  };
}

test('warm prepares revisions in parallel by default and find reuses the in-flight session', async () => {
  const started: string[] = [];
  const gates = new Map<string, ReturnType<typeof deferred>>();
  const factory: SessionFactory = async (_repo, commit, signal, onProgress) => {
    started.push(commit);
    onProgress('Gradle 取り込み中: ' + commit.slice(0, 4), 45);
    // Out-of-order lower progress must never move the progress bar backwards.
    onProgress('Gradle 取り込み中: ' + commit.slice(0, 4), 20);
    const gate = deferred();
    gates.set(commit, gate);
    return fakeSession('/tmp/fake-' + commit.slice(0, 4), gate.promise, signal);
  };

  const defs = new KotlinDefinitions(factory);
  try {
    defs.warm('/repo', [revA, revB]);
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(started, [revA, revB]);
    const mid = defs.status('/repo', [revA, revB]);
    assert.equal(mid[0].status, 'preparing');
    assert.equal(mid[0].progress, 45);
    assert.match(mid[0].detail ?? '', /Gradle/);
    assert.equal(mid[1].status, 'preparing');
    assert.equal(mid[1].progress, 45);

    // Explicit find() on revA must join the in-flight warm without creating a second session.
    const lookup = defs.find('/repo', { revision: revA, path: 'src/Main.kt' }, { line: 0, character: 0 }, 'fun main() {}');
    gates.get(revA)!.resolve();
    const targets = await lookup;
    assert.deepEqual(targets, [{ revision: revA, path: 'src/Target.kt', line: 2, character: 4 }]);
    assert.equal(started.filter(rev => rev === revA).length, 1);

    gates.get(revB)!.resolve();
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(defs.status('/repo', [revA, revB]), [
      { revision: revA, status: 'ready', progress: 100 },
      { revision: revB, status: 'ready', progress: 100 },
    ]);
  } finally {
    await defs.close();
  }
});

test('warm prepares revisions serially when parallel is disabled (KTDIF_LSP_PARALLEL=0)', async () => {
  assert.equal(parseParallelWarm({}), true);
  assert.equal(parseParallelWarm({ KTDIF_LSP_PARALLEL: '1' }), true);
  assert.equal(parseParallelWarm({ KTDIF_LSP_PARALLEL: '0' }), false);
  assert.equal(parseParallelWarm({ KTDIF_LSP_PARALLEL: 'false' }), false);

  const started: string[] = [];
  const gates = new Map<string, ReturnType<typeof deferred>>();
  const factory: SessionFactory = async (_repo, commit, signal) => {
    started.push(commit);
    const gate = deferred();
    gates.set(commit, gate);
    return fakeSession('/tmp/fake-' + commit.slice(0, 4), gate.promise, signal);
  };

  const defs = new KotlinDefinitions(factory, { parallel: false });
  try {
    defs.warm('/repo', [revA, revB]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, [revA]);
    assert.equal(defs.status('/repo', [revA, revB])[1].status, 'queued');

    gates.get(revA)!.resolve();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, [revA, revB]);
    gates.get(revB)!.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(defs.status('/repo', [revB])[0].status, 'ready');
  } finally {
    await defs.close();
  }
});

test('switching PR cancels stale background warms and cancelWarm respects active find', async () => {
  const aborted: string[] = [];
  const gates = new Map<string, ReturnType<typeof deferred>>();
  const factory: SessionFactory = async (_repo, commit, signal) => {
    const gate = deferred();
    gates.set(commit, gate);
    signal.addEventListener('abort', () => {
      aborted.push(commit);
      gate.reject(new Error('aborted'));
    }, { once: true });
    return fakeSession('/tmp/fake-' + commit.slice(0, 4), gate.promise, signal);
  };

  const defs = new KotlinDefinitions(factory);
  try {
    defs.warm('/repo', [revA, revB]);
    await new Promise(resolve => setImmediate(resolve));

    // Switch to revC before revA/revB finish: both stale background warms are aborted.
    defs.warm('/repo', [revC]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(aborted.sort(), [revA, revB].sort());
    assert.equal(defs.status('/repo', [revC])[0].status, 'preparing');

    // Promote revC to user find(); cancelWarm must NOT abort it.
    const lookup = defs.find('/repo', { revision: revC, path: 'src/Main.kt' }, { line: 0, character: 0 }, 'fun main() {}');
    defs.cancelWarm('/repo');
    assert.deepEqual(aborted.sort(), [revA, revB].sort());
    gates.get(revC)!.resolve();
    const targets = await lookup;
    assert.equal(targets.length, 1);
  } finally {
    await defs.close();
  }
});

test('failed warm reports error status and recovers on retry', async () => {
  let attempt = 0;
  const factory: SessionFactory = async (_repo, commit, signal) => {
    attempt++;
    if (attempt === 1) throw new Error('Gradle daemon failed');
    return fakeSession('/tmp/fake-' + commit.slice(0, 4), Promise.resolve(), signal);
  };

  const defs = new KotlinDefinitions(factory);
  try {
    defs.warm('/repo', [revA]);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    const failed = defs.status('/repo', [revA]);
    assert.equal(failed[0].status, 'error');
    assert.match(failed[0].detail ?? '', /Gradle daemon failed/);

    // Retry via warm().
    defs.warm('/repo', [revA]);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(defs.status('/repo', [revA]), [{ revision: revA, status: 'ready', progress: 100 }]);
  } finally {
    await defs.close();
  }
});

test('references queries textDocument/references with includeDeclaration false', async () => {
  const requests: Array<{ method: string; params: unknown }> = [];
  const factory: SessionFactory = async (_repo, commit, signal) => ({
    root: '/tmp/fake-' + commit.slice(0, 4),
    client: {
      get alive() { return !signal.aborted; },
      notify() {},
      async request(method: string, params: unknown) {
        requests.push({ method, params });
        return [
          { uri: pathToFileURL('/tmp/fake-' + commit.slice(0, 4) + '/src/Caller.kt').href, range: { start: { line: 5, character: 8 } } },
        ];
      },
    },
    opened: new Set(),
    async ready() {},
    async dispose() {},
  });

  const defs = new KotlinDefinitions(factory);
  try {
    const refs = await defs.references('/repo', { revision: revA, path: 'src/Service.kt' }, { line: 2, character: 4 }, 'fun foo() {}');
    assert.equal(requests[0].method, 'textDocument/references');
    assert.deepEqual((requests[0].params as { context?: unknown }).context, { includeDeclaration: false });
    assert.deepEqual(refs, [{ revision: revA, path: 'src/Caller.kt', line: 5, character: 8 }]);
  } finally {
    await defs.close();
  }
});

test('implementations falls back to typeHierarchy/subtypes and supertypes queries prepare+supertypes', async () => {
  const methods: string[] = [];
  const root = '/tmp/fake-' + revA.slice(0, 4);
  const factory: SessionFactory = async (_repo, _commit, signal) => ({
    root,
    client: {
      get alive() { return !signal.aborted; },
      notify() {},
      async request(method: string) {
        methods.push(method);
        if (method === 'textDocument/implementation') return [];
        if (method === 'textDocument/prepareTypeHierarchy') {
          return [{ name: 'Repo', uri: pathToFileURL(root + '/src/Repo.kt').href, selectionRange: { start: { line: 2, character: 10 } } }];
        }
        if (method === 'typeHierarchy/subtypes') {
          return [{ name: 'RoomRepo', uri: pathToFileURL(root + '/src/RoomRepo.kt').href, selectionRange: { start: { line: 2, character: 6 } } }];
        }
        if (method === 'typeHierarchy/supertypes') {
          return [{ name: 'BaseRepo', uri: pathToFileURL(root + '/src/BaseRepo.kt').href, selectionRange: { start: { line: 1, character: 10 } } }];
        }
        return null;
      },
    },
    opened: new Set(),
    async ready() {},
    async dispose() {},
  });

  const defs = new KotlinDefinitions(factory);
  try {
    const impls = await defs.implementations('/repo', { revision: revA, path: 'src/Repo.kt' }, { line: 2, character: 10 }, 'interface Repo');
    assert.deepEqual(impls, [{ revision: revA, path: 'src/RoomRepo.kt', line: 2, character: 6 }]);

    const supers = await defs.supertypes('/repo', { revision: revA, path: 'src/Repo.kt' }, { line: 2, character: 10 }, 'interface Repo');
    assert.deepEqual(supers, [{ revision: revA, path: 'src/BaseRepo.kt', line: 1, character: 10 }]);

    assert.deepEqual(methods, [
      'textDocument/implementation',
      'textDocument/prepareTypeHierarchy',
      'typeHierarchy/subtypes',
      'textDocument/prepareTypeHierarchy',
      'typeHierarchy/supertypes',
    ]);
  } finally {
    await defs.close();
  }
});

test('parseHoverContents extracts Kotlin signature and optional docs from LSP hover formats', () => {
  assert.deepEqual(
    parseHoverContents({
      kind: 'markdown',
      value: '```kotlin\nval items: List<Recipe>\n```\n---\nLoaded recipes in session.',
    }),
    {
      signature: 'val items: List<Recipe>',
      docs: 'Loaded recipes in session.',
    },
  );
  assert.deepEqual(
    parseHoverContents({
      kind: 'markdown',
      value: '倍率を掛けた数量。\n````kotlin\nfun toInput(): SessionIngredientInput\n````',
    }),
    {
      signature: 'fun toInput(): SessionIngredientInput',
      docs: '倍率を掛けた数量。',
    },
  );
  assert.deepEqual(
    parseHoverContents([{ language: 'kotlin', value: 'fun greet(name: String): Unit' }, 'Prints greeting']),
    {
      signature: 'fun greet(name: String): Unit',
      docs: 'Prints greeting',
    },
  );
  assert.equal(parseHoverContents(null), null);
  assert.equal(parseHoverContents({ kind: 'markdown', value: '   ' }), null);
});

test('hover returns null when revision is not ready and queries textDocument/hover once warm', async () => {
  let startCount = 0;
  const root = '/tmp/fake-hover';
  const factory: SessionFactory = async (_repo, _commit, signal) => {
    startCount++;
    return {
      root,
      client: {
        get alive() { return !signal.aborted; },
        notify() {},
        async request(method: string) {
          if (method === 'textDocument/hover') {
            return { contents: { kind: 'markdown', value: '```kotlin\nval count: Int\n```' } };
          }
          return null;
        },
      },
      opened: new Set(),
      async ready() {},
      async dispose() {},
    };
  };

  const defs = new KotlinDefinitions(factory);
  try {
    // Cold revision: hover must NOT trigger session start
    const cold = await defs.hover('/repo', { revision: revA, path: 'src/A.kt' }, { line: 0, character: 4 }, 'val count = 1');
    assert.equal(cold, null);
    assert.equal(startCount, 0);

    // Warm revision: once ready, hover returns parsed type signature
    defs.warm('/repo', [revA]);
    await new Promise(resolve => setTimeout(resolve, 20));
    const warm = await defs.hover('/repo', { revision: revA, path: 'src/A.kt' }, { line: 0, character: 4 }, 'val count = 1');
    assert.deepEqual(warm, { signature: 'val count: Int' });
  } finally {
    await defs.close();
  }
});

test('parseIdleTimeoutMs defaults to 60 minutes, honors custom minutes and 0 disables', () => {
  assert.equal(parseIdleTimeoutMs({}), 60 * 60_000);
  assert.equal(parseIdleTimeoutMs({ KTDIF_LSP_IDLE_MINUTES: '' }), 60 * 60_000);
  assert.equal(parseIdleTimeoutMs({ KTDIF_LSP_IDLE_MINUTES: '5' }), 5 * 60_000);
  assert.equal(parseIdleTimeoutMs({ KTDIF_LSP_IDLE_MINUTES: '0' }), 0);
  assert.equal(parseIdleTimeoutMs({ KTDIF_LSP_IDLE_MINUTES: 'abc' }), 60 * 60_000);
  assert.equal(parseIdleTimeoutMs({ KTDIF_LSP_IDLE_MINUTES: '-1' }), 60 * 60_000);
});

test('idle sessions are released after the idle timeout and touch postpones release', async () => {
  let disposed = 0;
  const factory: SessionFactory = async (_repo, commit, signal) =>
    fakeSession('/tmp/fake-' + commit.slice(0, 4), Promise.resolve(), signal, () => { disposed++; });
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  const defs = new KotlinDefinitions(factory, { idleTimeoutMs: 120 });
  try {
    defs.warm('/repo', [revA]);
    await wait(20);
    assert.equal(defs.status('/repo', [revA])[0].status, 'ready');

    // Keep touching for longer than the timeout: the session must survive.
    for (let i = 0; i < 4; i++) {
      await wait(60);
      defs.touch();
    }
    assert.equal(defs.status('/repo', [revA])[0].status, 'ready');
    assert.equal(disposed, 0);

    await wait(250);
    assert.equal(defs.status('/repo', [revA])[0].status, 'idle');
    assert.equal(disposed, 1);
  } finally {
    await defs.close();
  }
});

test('idle release is disabled when the timeout is 0', async () => {
  let disposed = 0;
  const factory: SessionFactory = async (_repo, commit, signal) =>
    fakeSession('/tmp/fake-' + commit.slice(0, 4), Promise.resolve(), signal, () => { disposed++; });
  const defs = new KotlinDefinitions(factory, { idleTimeoutMs: 0 });
  try {
    defs.warm('/repo', [revA]);
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(defs.status('/repo', [revA])[0].status, 'ready');
    assert.equal(disposed, 0);
  } finally {
    await defs.close();
  }
});

test('warm preloads diff Kotlin files via didOpen and exposes worktreeRoot once ready', async () => {
  const wt = await mkdtemp(join(tmpdir(), 'ktdif-preload-'));
  try {
    await mkdir(join(wt, 'src'));
    await writeFile(join(wt, 'src/Main.kt'), 'fun main() {}\n');

    const openedUris: string[] = [];
    const requests: Array<{ method: string; params: unknown }> = [];
    const factory: SessionFactory = async (_repo, _commit, signal) => ({
      root: wt,
      client: {
        get alive() { return !signal.aborted; },
        notify(method, params) {
          if (method === 'textDocument/didOpen') {
            const doc = (params as { textDocument: { uri: string } }).textDocument;
            openedUris.push(doc.uri);
          }
        },
        async request(method, params) {
          requests.push({ method, params });
          return null;
        },
      },
      opened: new Set(),
      async ready() {},
      async dispose() {},
    });

    const defs = new KotlinDefinitions(factory);
    try {
      assert.equal(defs.worktreeRoot('/repo', revA), null);
      defs.warm('/repo', [revA], { [revA]: ['src/Main.kt', 'README.md'] });
      await new Promise(resolve => setTimeout(resolve, 40));

      assert.equal(defs.worktreeRoot('/repo', revA), wt);
      assert.deepEqual(openedUris, [pathToFileURL(join(wt, 'src/Main.kt')).href]);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].method, 'textDocument/hover');
    } finally {
      await defs.close();
    }
  } finally {
    await rm(wt, { recursive: true, force: true });
  }
});

test('navigation cancels in-flight hover and propagates caller AbortSignal to LSP client', async () => {
  let hoverSignal: AbortSignal | undefined;
  let refsSignal: AbortSignal | undefined;
  const hoverGate = deferred<unknown>();
  const refsGate = deferred<unknown>();

  const factory: SessionFactory = async (_repo, _commit, signal) => ({
    root: '/tmp/fake-cancel',
    client: {
      get alive() { return !signal.aborted; },
      notify() {},
      request(method, _params, _timeout, reqSignal) {
        if (method === 'textDocument/hover') {
          hoverSignal = reqSignal;
          return hoverGate.promise;
        }
        if (method === 'textDocument/references') {
          refsSignal = reqSignal;
          return refsGate.promise;
        }
        return Promise.resolve([]);
      },
    },
    opened: new Set(),
    async ready() {},
    async dispose() {},
  });

  const defs = new KotlinDefinitions(factory);
  try {
    defs.warm('/repo', [revA]);
    await new Promise(resolve => setTimeout(resolve, 20));

    const hoverPromise = defs.hover('/repo', { revision: revA, path: 'src/A.kt' }, { line: 0, character: 0 }, 'fun a() {}');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(hoverSignal?.aborted, false);

    // Starting a user navigation must immediately abort the in-flight hover.
    const callerAbort = new AbortController();
    const refsPromise = defs.references(
      '/repo',
      { revision: revA, path: 'src/A.kt' },
      { line: 0, character: 0 },
      'fun a() {}',
      callerAbort.signal,
    );
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(hoverSignal?.aborted, true);
    assert.equal(refsSignal?.aborted, false);

    callerAbort.abort();
    assert.equal(refsSignal?.aborted, true);

    hoverGate.resolve(null);
    refsGate.resolve([]);
    await Promise.all([hoverPromise, refsPromise]);
  } finally {
    await defs.close();
  }
});

test('warm keeps shared in-flight revision on adjacent commit switch and does not abort when all targets are already ready', async () => {
  const aborted: string[] = [];
  const gates = new Map<string, ReturnType<typeof deferred>>();
  const factory: SessionFactory = async (_repo, commit, signal) => {
    const gate = deferred();
    gates.set(commit, gate);
    signal.addEventListener('abort', () => {
      aborted.push(commit);
      gate.reject(new Error('aborted'));
    }, { once: true });
    return fakeSession('/tmp/fake-' + commit.slice(0, 4), gate.promise, signal);
  };

  const defs = new KotlinDefinitions(factory);
  try {
    // Start warming [revA, revB]: both enter preparing in parallel.
    defs.warm('/repo', [revA, revB]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(defs.status('/repo', [revA, revB])[0].status, 'preparing');
    assert.equal(defs.status('/repo', [revA, revB])[1].status, 'preparing');

    // Switch to adjacent commit [revC, revA]: revA stays preparing, revB is aborted, revC starts preparing.
    defs.warm('/repo', [revC, revA]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(aborted, [revB]);
    assert.equal(defs.status('/repo', [revC, revA])[0].status, 'preparing');
    assert.equal(defs.status('/repo', [revC, revA])[1].status, 'preparing');
    assert.equal(defs.status('/repo', [revB])[0].status, 'idle');

    // Finish revA while revC is still preparing.
    gates.get(revA)!.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(defs.status('/repo', [revA])[0].status, 'ready');
    assert.equal(defs.status('/repo', [revC])[0].status, 'preparing');

    // Preload-only warm on already-ready [revA] must NOT abort preparing revC.
    defs.warm('/repo', [revA], { [revA]: ['src/Main.kt'] });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(aborted, [revB]);
    assert.equal(defs.status('/repo', [revC])[0].status, 'preparing');

    gates.get(revC)!.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(defs.status('/repo', [revC])[0].status, 'ready');
  } finally {
    await defs.close();
  }
});
