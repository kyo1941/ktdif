import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  KotlinDefinitions,
  parseHoverContents,
  parseIdleTimeoutMs,
  parseMaxSessions,
  parseStandbyIdleTimeoutMs,
  parseWarmMode,
} from '../src/infrastructure/kotlin.ts';
import type { Session, SessionFactory } from '../src/infrastructure/kotlin.ts';
import { LspExpiredError } from '../src/infrastructure/rpc.ts';

const revA = 'a'.repeat(40);
const revB = 'b'.repeat(40);
const revC = 'c'.repeat(40);
const revD = 'd'.repeat(40);
const revE = 'e'.repeat(40);
const revF = 'f'.repeat(40);

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function fakeSession(root: string, readyGate: Promise<void>, signal: AbortSignal, onDispose?: () => void): Promise<Session> {
  await readyGate;
  signal.throwIfAborted();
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
    async dispose() {
      disposed = true;
      onDispose?.();
    },
  };
}

test('warm pipelines revisions (starts next once import finishes), tracks 4 steps monotonically, and find reuses in-flight session', async () => {
  const started: string[] = [];
  const gates = new Map<string, ReturnType<typeof deferred>>();
  const finishImport = new Map<string, () => void>();
  const factory: SessionFactory = async (_repo, commit, signal, onProgress, onImportFinished) => {
    started.push(commit);
    onProgress({ step: 3, totalSteps: 4, stage: 'Gradle取込', detail: 'Gradle 取り込み中: ' + commit.slice(0, 4) });
    // Out-of-order lower step must never move step backwards.
    onProgress({ step: 2, totalSteps: 4, stage: 'LSP起動', detail: 'Gradle 取り込み中: ' + commit.slice(0, 4) });
    if (onImportFinished) {
      finishImport.set(commit, () => {
        onProgress({ step: 4, totalSteps: 4, stage: 'インデックス', detail: 'インデックスを構築中…' });
        onImportFinished();
      });
    }
    const gate = deferred();
    gates.set(commit, gate);
    return fakeSession('/tmp/fake-' + commit.slice(0, 4), gate.promise, signal);
  };

  const defs = new KotlinDefinitions(factory);
  try {
    defs.warm('/repo', [revA, revB]);
    await new Promise(resolve => setImmediate(resolve));

    // In default pipeline mode, revB stays queued while revA is still importing Gradle (step 3).
    assert.deepEqual(started, [revA]);
    const mid = defs.status('/repo', [revA, revB]);
    assert.equal(mid[0].status, 'preparing');
    assert.equal(mid[0].step, 3);
    assert.equal(mid[0].totalSteps, 4);
    assert.equal(mid[0].stage, 'Gradle取込');
    assert.match(mid[0].detail ?? '', /Gradle/);
    assert.equal(mid[1].status, 'queued');
    assert.equal(mid[1].step, 0);

    // As soon as revA finishes Gradle import and enters indexing (step 4), revB starts immediately!
    finishImport.get(revA)!();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, [revA, revB]);
    const overlapped = defs.status('/repo', [revA, revB]);
    assert.equal(overlapped[0].status, 'preparing');
    assert.equal(overlapped[0].step, 4);
    assert.equal(overlapped[0].stage, 'インデックス');
    assert.equal(overlapped[1].status, 'preparing');
    assert.equal(overlapped[1].step, 3);

    // Explicit find() on revA must join the in-flight warm without creating a second session.
    const lookup = defs.find('/repo', { revision: revA, path: 'src/Main.kt' }, { line: 0, character: 0 }, 'fun main() {}');
    gates.get(revA)!.resolve();
    const targets = await lookup;
    assert.deepEqual(targets, [{ revision: revA, path: 'src/Target.kt', line: 2, character: 4 }]);
    assert.equal(started.filter(rev => rev === revA).length, 1);

    gates.get(revB)!.resolve();
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(defs.status('/repo', [revA, revB]), [
      { revision: revA, status: 'ready', step: 4, totalSteps: 4 },
      { revision: revB, status: 'ready', step: 4, totalSteps: 4 },
    ]);
  } finally {
    await defs.close();
  }
});

test('parseWarmMode supports pipeline default, serial (0), and full parallel (1)', async () => {
  assert.equal(parseWarmMode({}), 'pipeline');
  assert.equal(parseWarmMode({ KTDIF_LSP_PARALLEL: '1' }), 'parallel');
  assert.equal(parseWarmMode({ KTDIF_LSP_PARALLEL: 'parallel' }), 'parallel');
  assert.equal(parseWarmMode({ KTDIF_LSP_PARALLEL: '0' }), 'serial');
  assert.equal(parseWarmMode({ KTDIF_LSP_PARALLEL: 'false' }), 'serial');

  const started: string[] = [];
  const gates = new Map<string, ReturnType<typeof deferred>>();
  const factory: SessionFactory = async (_repo, commit, signal) => {
    started.push(commit);
    const gate = deferred();
    gates.set(commit, gate);
    return fakeSession('/tmp/fake-' + commit.slice(0, 4), gate.promise, signal);
  };

  const defs = new KotlinDefinitions(factory, { warmMode: 'parallel' });
  try {
    defs.warm('/repo', [revA, revB]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, [revA, revB]);
    gates.get(revA)!.resolve();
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

    // Switch to revC before revA finishes: revA is aborted, revB never even starts.
    defs.warm('/repo', [revC]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(aborted, [revA]);
    assert.equal(gates.has(revB), false);
    assert.equal(defs.status('/repo', [revC])[0].status, 'preparing');

    // Promote revC to user find(); cancelWarm must NOT abort it.
    const lookup = defs.find('/repo', { revision: revC, path: 'src/Main.kt' }, { line: 0, character: 0 }, 'fun main() {}');
    defs.cancelWarm('/repo');
    assert.deepEqual(aborted, [revA]);
    gates.get(revC)!.resolve();
    const targets = await lookup;
    assert.equal(targets.length, 1);
  } finally {
    await defs.close();
  }
});

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

test('an expired LSP is updated once in the background and the analysis then continues', async () => {
  let expired = true;
  let updates = 0;
  const update = deferred();
  const factory: SessionFactory = async (_repo, commit, signal) => {
    if (expired) throw new LspExpiredError('/opt/kotlin-lsp');
    return fakeSession('/tmp/fake-' + commit.slice(0, 4), Promise.resolve(), signal);
  };
  const defs = new KotlinDefinitions(factory, {
    warmMode: 'parallel',
    updateLsp: async report => {
      updates++;
      report('ダウンロード中 42%');
      await update.promise;
      expired = false;
    },
  });
  try {
    defs.warm('/repo', [revA, revB]);
    await settle();
    assert.deepEqual(defs.status('/repo', [revA, revB]), [
      { revision: revA, status: 'updating', detail: 'ダウンロード中 42%' },
      { revision: revB, status: 'updating', detail: 'ダウンロード中 42%' },
    ]);

    update.resolve();
    await settle();
    assert.deepEqual(defs.status('/repo', [revA, revB]).map(state => state.status), ['ready', 'ready']);
    assert.equal(updates, 1);
  } finally {
    await defs.close();
  }
});

test('a failed LSP update is not repeated until the user retries', async () => {
  let expired = true;
  let updates = 0;
  const factory: SessionFactory = async (_repo, commit, signal) => {
    if (expired) throw new LspExpiredError('/opt/kotlin-lsp');
    return fakeSession('/tmp/fake-' + commit.slice(0, 4), Promise.resolve(), signal);
  };
  const defs = new KotlinDefinitions(factory, {
    updateLsp: async () => {
      if (++updates === 1) throw new Error('offline');
      expired = false;
    },
  });
  try {
    defs.warm('/repo', [revA]);
    await settle();
    defs.warm('/repo', [revB]);
    await settle();
    for (const state of defs.status('/repo', [revA, revB])) {
      assert.equal(state.status, 'error');
      assert.equal(state.failure.server, '/opt/kotlin-lsp');
      assert.deepEqual(state.failure.cause, { kind: 'update-failed', detail: 'offline' });
    }
    assert.equal(updates, 1);

    defs.warm('/repo', [revB], undefined, true);
    await settle();
    assert.equal(defs.status('/repo', [revB])[0].status, 'ready');
    assert.equal(updates, 2);
  } finally {
    await defs.close();
  }
});

test('an update that leaves the LSP expired ends as a failure instead of looping', async () => {
  let updates = 0;
  const defs = new KotlinDefinitions(async () => { throw new LspExpiredError('/opt/kotlin-lsp'); }, {
    updateLsp: async () => { updates++; },
  });
  try {
    defs.warm('/repo', [revA]);
    await settle();
    const [state] = defs.status('/repo', [revA]);
    assert.equal(state.status, 'error');
    assert.equal(state.failure.cause.kind, 'update-failed');
    assert.equal(updates, 1);
  } finally {
    await defs.close();
  }
});

test('an expired LSP chosen by the user is left for the user to change', async () => {
  const chosen = process.env.KTDIF_KOTLIN_LSP;
  process.env.KTDIF_KOTLIN_LSP = '/opt/kotlin-lsp';
  let updates = 0;
  const defs = new KotlinDefinitions(async () => { throw new LspExpiredError('/opt/kotlin-lsp'); }, {
    updateLsp: async () => { updates++; },
  });
  try {
    defs.warm('/repo', [revA]);
    await settle();
    const [state] = defs.status('/repo', [revA]);
    assert.equal(state.status, 'error');
    assert.deepEqual(state.failure.cause, { kind: 'pinned' });
    assert.equal(updates, 0);
  } finally {
    if (chosen === undefined) delete process.env.KTDIF_KOTLIN_LSP;
    else process.env.KTDIF_KOTLIN_LSP = chosen;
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
    assert.deepEqual(failed[0].failure, { kind: 'other', message: 'Gradle daemon failed' });

    // Retry via warm().
    defs.warm('/repo', [revA]);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(defs.status('/repo', [revA]), [{ revision: revA, status: 'ready', step: 4, totalSteps: 4 }]);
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

test('variable occurrences keep reads and writes, and leave out functions and types', async () => {
  const range = (line: number, start: number, end: number, endLine = line) => ({
    start: { line, character: start }, end: { line: endLine, character: end },
  });
  const factory: SessionFactory = async (_repo, _commit, signal) => ({
    root: '/tmp/fake-occurrences',
    client: {
      get alive() { return !signal.aborted; },
      notify() {},
      async request(method: string) {
        return method === 'textDocument/documentHighlight'
          ? [{ kind: 3, range: range(0, 4, 9) }, { kind: 2, range: range(2, 8, 13) }, { kind: 1, range: range(3, 0, 5) }, { kind: 2, range: range(4, 0, 1, 5) }]
          : null;
      },
    },
    opened: new Set(),
    async dispose() {},
  });
  const defs = new KotlinDefinitions(factory);
  const ask = () => defs.variableOccurrences('/repo', { revision: revA, path: 'src/A.kt' }, { line: 0, character: 4 }, 'val count = 1');
  try {
    assert.equal(await ask(), null);
    defs.warm('/repo', [revA]);
    while (defs.status('/repo', [revA])[0].status !== 'ready') await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(await ask(), [{ line: 0, start: 4, end: 9 }, { line: 2, start: 8, end: 13 }]);
  } finally {
    await defs.close();
  }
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
    // Start warming [revA, revB] in pipeline mode: revA is preparing, revB is queued.
    defs.warm('/repo', [revA, revB]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(defs.status('/repo', [revA, revB])[0].status, 'preparing');
    assert.equal(defs.status('/repo', [revA, revB])[1].status, 'queued');

    // Switch to adjacent commit [revC, revA]: revA stays preparing, revB is cancelled, revC is queued.
    defs.warm('/repo', [revC, revA]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(aborted, []);
    assert.equal(defs.status('/repo', [revC, revA])[0].status, 'queued');
    assert.equal(defs.status('/repo', [revC, revA])[1].status, 'preparing');
    assert.equal(defs.status('/repo', [revB])[0].status, 'idle');

    // Finish revA -> revC starts preparing.
    gates.get(revA)!.resolve();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(defs.status('/repo', [revA])[0].status, 'ready');
    assert.equal(defs.status('/repo', [revC])[0].status, 'preparing');

    // Preload-only warm on already-ready [revA] must NOT abort preparing revC.
    defs.warm('/repo', [revA], { [revA]: ['src/Main.kt'] });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(aborted, []);
    assert.equal(defs.status('/repo', [revC])[0].status, 'preparing');

    gates.get(revC)!.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(defs.status('/repo', [revC])[0].status, 'ready');
  } finally {
    await defs.close();
  }
});

test('parseMaxSessions defaults to 3, clamps to 2..8, and ignores invalid values', () => {
  assert.equal(parseMaxSessions({}), 3);
  assert.equal(parseMaxSessions({ KTDIF_LSP_MAX_SESSIONS: '' }), 3);
  assert.equal(parseMaxSessions({ KTDIF_LSP_MAX_SESSIONS: '2' }), 2);
  assert.equal(parseMaxSessions({ KTDIF_LSP_MAX_SESSIONS: '4' }), 4);
  assert.equal(parseMaxSessions({ KTDIF_LSP_MAX_SESSIONS: '1' }), 2);
  assert.equal(parseMaxSessions({ KTDIF_LSP_MAX_SESSIONS: '20' }), 8);
  assert.equal(parseMaxSessions({ KTDIF_LSP_MAX_SESSIONS: '0' }), 3);
  assert.equal(parseMaxSessions({ KTDIF_LSP_MAX_SESSIONS: '-1' }), 3);
  assert.equal(parseMaxSessions({ KTDIF_LSP_MAX_SESSIONS: 'abc' }), 3);
});

test('parseStandbyIdleTimeoutMs defaults to 10 minutes, honors custom minutes and 0 disables', () => {
  assert.equal(parseStandbyIdleTimeoutMs({}), 10 * 60_000);
  assert.equal(parseStandbyIdleTimeoutMs({ KTDIF_LSP_STANDBY_MINUTES: '' }), 10 * 60_000);
  assert.equal(parseStandbyIdleTimeoutMs({ KTDIF_LSP_STANDBY_MINUTES: '5' }), 5 * 60_000);
  assert.equal(parseStandbyIdleTimeoutMs({ KTDIF_LSP_STANDBY_MINUTES: '0' }), 0);
  assert.equal(parseStandbyIdleTimeoutMs({ KTDIF_LSP_STANDBY_MINUTES: 'abc' }), 10 * 60_000);
  assert.equal(parseStandbyIdleTimeoutMs({ KTDIF_LSP_STANDBY_MINUTES: '-2' }), 10 * 60_000);
});

test('default 3-session buffer keeps previous primary revision across full switches and keeps both on adjacent switch', async () => {
  const started: string[] = [];
  const disposed: string[] = [];
  const factory: SessionFactory = async (_repo, commit, signal) => {
    started.push(commit);
    return fakeSession('/tmp/fake-' + commit.slice(0, 4), Promise.resolve(), signal, () => {
      disposed.push(commit);
    });
  };
  const flush = () => new Promise(resolve => setTimeout(resolve, 20));

  const defs = new KotlinDefinitions(factory, { warmMode: 'parallel' });
  try {
    // View 1: PR comparison [after=revA, before=revB]
    defs.warm('/repo', [revA, revB]);
    await flush();
    assert.deepEqual(defs.status('/repo', [revA, revB]).map(s => s.status), ['ready', 'ready']);

    // Switch to disjoint commit [after=revC, before=revD]:
    // revB (secondary) is evicted while revA (primary) stays warm in the 3rd slot.
    defs.warm('/repo', [revC, revD]);
    await flush();
    assert.deepEqual(disposed, [revB]);
    assert.deepEqual(defs.status('/repo', [revA, revB, revC, revD]).map(s => s.status), ['ready', 'idle', 'ready', 'ready']);

    // Return to PR comparison [revA, revB]:
    // revA is reused without restarting; revD (secondary) is evicted while revC (primary) stays warm.
    defs.warm('/repo', [revA, revB]);
    await flush();
    assert.equal(started.filter(rev => rev === revA).length, 1);
    assert.deepEqual(disposed, [revB, revD]);
    assert.deepEqual(defs.status('/repo', [revA, revB, revC, revD]).map(s => s.status), ['ready', 'ready', 'ready', 'idle']);

    // Switch to another disjoint commit [revE, revF]:
    // revB (secondary) is evicted first, then the older standby primary revC is evicted, keeping revA.
    defs.warm('/repo', [revE, revF]);
    await flush();
    assert.deepEqual(defs.status('/repo', [revA, revB, revC, revE, revF]).map(s => s.status), ['ready', 'idle', 'idle', 'ready', 'ready']);
  } finally {
    await defs.close();
  }

  // Adjacent switch sharing 1 revision fits all 3 revisions with zero evictions.
  const adjacentDisposed: string[] = [];
  const defsAdjacent = new KotlinDefinitions(
    async (_repo, commit, signal) =>
      fakeSession('/tmp/fake-' + commit.slice(0, 4), Promise.resolve(), signal, () => { adjacentDisposed.push(commit); }),
    { warmMode: 'parallel' },
  );
  try {
    defsAdjacent.warm('/repo', [revA, revB]);
    await flush();
    defsAdjacent.warm('/repo', [revC, revA]);
    await flush();
    assert.deepEqual(adjacentDisposed, []);
    assert.deepEqual(defsAdjacent.status('/repo', [revA, revB, revC]).map(s => s.status), ['ready', 'ready', 'ready']);
  } finally {
    await defsAdjacent.close();
  }
});

test('returning to an evicted revision waits for its index to be saved', async () => {
  const saved = deferred();
  const started: string[] = [];
  const disposed: { revision: string; keepIndex: boolean | undefined }[] = [];
  const defs = new KotlinDefinitions(async (_repo, revision, signal) => {
    started.push(revision);
    const session = await fakeSession('/tmp/fake-' + revision.slice(0, 4), Promise.resolve(), signal);
    return {
      ...session,
      async dispose(keepIndex) {
        disposed.push({ revision, keepIndex });
        if (revision === revB) await saved.promise;
        await session.dispose();
      },
    };
  }, { warmMode: 'parallel' });
  const flush = () => new Promise(resolve => setImmediate(resolve));

  try {
    defs.warm('/repo', [revA, revB]);
    await flush();
    defs.warm('/repo', [revC, revD]);
    await flush();
    assert.deepEqual(disposed[0], { revision: revB, keepIndex: true });

    defs.warm('/repo', [revA, revB]);
    await flush();
    assert.equal(started.filter(revision => revision === revB).length, 1);

    saved.resolve();
    await flush();
    assert.equal(started.filter(revision => revision === revB).length, 2);
  } finally {
    saved.resolve();
    await defs.close();
  }
  assert.deepEqual(disposed.filter(entry => entry.revision === revB).map(entry => entry.keepIndex), [true, false]);
});

test('standby sessions expire on standbyIdleTimeoutMs while active sessions stay alive, and returning promotes standby back to active', async () => {
  const disposed: string[] = [];
  const factory: SessionFactory = async (_repo, commit, signal) =>
    fakeSession('/tmp/fake-' + commit.slice(0, 4), Promise.resolve(), signal, () => {
      disposed.push(commit);
    });
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  const defs = new KotlinDefinitions(factory, {
    idleTimeoutMs: 60_000,
    standbyIdleTimeoutMs: 100,
    warmMode: 'parallel',
  });
  try {
    defs.warm('/repo', [revA, revB]);
    await wait(20);
    defs.warm('/repo', [revC, revD]);
    await wait(20);
    assert.deepEqual(defs.status('/repo', [revA, revC, revD]).map(s => s.status), ['ready', 'ready', 'ready']);

    // Touching the active view keeps active sessions alive, but does NOT reset revA's standby timer.
    await wait(45);
    defs.touch();
    await wait(90);

    assert.equal(defs.status('/repo', [revA])[0].status, 'idle');
    assert.deepEqual(defs.status('/repo', [revC, revD]).map(s => s.status), ['ready', 'ready']);
    assert.ok(disposed.includes(revA));
  } finally {
    await defs.close();
  }

  // Returning to a standby session before timeout promotes it back to active and prevents expiration.
  const defsReturn = new KotlinDefinitions(factory, {
    idleTimeoutMs: 60_000,
    standbyIdleTimeoutMs: 120,
    warmMode: 'parallel',
  });
  try {
    defsReturn.warm('/repo', [revA, revB]);
    await wait(20);
    defsReturn.warm('/repo', [revC, revD]);
    await wait(50);
    defsReturn.warm('/repo', [revA, revB]);
    await wait(160);

    // revA and revB are now active (kept), while revC became standby and expired.
    assert.deepEqual(defsReturn.status('/repo', [revA, revB, revC]).map(s => s.status), ['ready', 'ready', 'idle']);
  } finally {
    await defsReturn.close();
  }

  // standbyIdleTimeoutMs: 0 disables standby expiration.
  const defsNoStandbyExpire = new KotlinDefinitions(factory, {
    idleTimeoutMs: 60_000,
    standbyIdleTimeoutMs: 0,
    warmMode: 'parallel',
  });
  try {
    defsNoStandbyExpire.warm('/repo', [revA, revB]);
    await wait(20);
    defsNoStandbyExpire.warm('/repo', [revC, revD]);
    await wait(120);
    assert.deepEqual(defsNoStandbyExpire.status('/repo', [revA, revC, revD]).map(s => s.status), ['ready', 'ready', 'ready']);
  } finally {
    await defsNoStandbyExpire.close();
  }
});
