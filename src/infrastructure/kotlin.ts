import { access, mkdtemp, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { DefinitionPort } from '../application/service.ts';
import type { Position, Revision, Target } from '../application/review.ts';
import { ReviewError } from '../application/review.ts';
import { git } from './git.ts';
import { RpcClient } from './rpc.ts';

type Session = {
  root: string;
  client: RpcClient;
  opened: Set<string>;
  ready(): Promise<void>;
  dispose(): Promise<void>;
};

type Entry = { session: Promise<Session>; users: number };
type ImportPhase = 'IN_PROGRESS' | 'FINISHED' | 'FAILED' | 'CANCELLED';

const bundled = fileURLToPath(new URL('../../.local/kotlin-lsp/bin/intellij-server', import.meta.url));

async function executable() {
  if (process.env.KTDIF_KOTLIN_LSP) return process.env.KTDIF_KOTLIN_LSP;
  return await access(bundled).then(() => bundled, () => 'kotlin-lsp');
}

async function androidSdk() {
  for (const path of [join(homedir(), 'Library', 'Android', 'sdk'), join(homedir(), 'Android', 'Sdk')]) {
    if (await access(path).then(() => true, () => false)) return path;
  }
}

async function createSession(repo: string, commit: string, signal: AbortSignal): Promise<Session> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'ktdif-')));
  let client: RpcClient | undefined;
  const closeClient = () => { void client?.close(); };
  signal.addEventListener('abort', closeClient, { once: true });
  try {
    const clone = join(directory, 'repo');
    const root = join(directory, 'worktree');
    await git(directory, ['clone', '--quiet', '--shared', '--no-checkout', '--', repo, clone], signal);
    await git(clone, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet', '--detach', root, commit], signal);
    const uri = pathToFileURL(root).href;
    const env = { ...process.env };
    env.ANDROID_HOME ||= env.ANDROID_SDK_ROOT || await androidSdk();
    delete env.IJ_LAUNCHER_DEBUG;
    delete env.JETBRAINS_LICENSE_SERVER;

    let phase: ImportPhase | undefined;
    let failure = '';
    let lastActivity = Date.now();
    const progress = new Set<string>();
    const command = await executable();
    signal.throwIfAborted();
    const connection = new RpcClient(command,
      ['--stdio', '--system-path=' + join(directory, 'system'), '--data-sharing=none'], root, env, (method, params) => {
        if (method === 'intellij/workspaceImportState') phase = params?.phase;
        if (method === 'intellij/importLog') {
          lastActivity = Date.now();
          if (params?.failed) failure = params.message || 'Gradle project import failed.';
          if (params?.succeeded) failure = '';
        }
        if (method === '$/progress') {
          lastActivity = Date.now();
          if (params?.value?.kind === 'begin') progress.add(String(params.token));
          if (params?.value?.kind === 'end') progress.delete(String(params.token));
        }
        if (process.env.KTDIF_LSP_TRACE && /import|progress|logMessage/i.test(method)) {
          process.stderr.write(method + ' ' + JSON.stringify(params) + '\n');
        }
        if (method === 'workspace/configuration') return params?.items?.map(() => null) ?? [];
        if (method === 'workspace/workspaceFolders') return [{ uri, name: 'ktdif' }];
        if (method === 'workspace/applyEdit') return { applied: false };
        return null;
      });
    client = connection;
    await connection.request('initialize', {
      processId: process.pid,
      clientInfo: { name: 'ktdif' },
      rootUri: uri,
      workspaceFolders: [{ uri, name: 'ktdif' }],
      capabilities: {
        general: { positionEncodings: ['utf-16'] },
        workspace: { workspaceFolders: true, configuration: true },
        window: { workDoneProgress: true },
        textDocument: { definition: { linkSupport: true } },
      },
      initializationOptions: { indexDir: join(directory, 'index') },
    }, 120_000);
    connection.notify('initialized', {});
    let stateRequestSupported = true;
    const ready = async () => {
      const deadline = Date.now() + 600_000;
      for (;;) {
        signal.throwIfAborted();
        if (!connection.alive) throw new ReviewError('Kotlin LSP closed before the project was ready.', 503);
        if (phase === 'FAILED' || phase === 'CANCELLED') {
          throw new ReviewError(failure || 'Kotlin LSP could not import this commit.', 422);
        }
        if (phase === 'FINISHED' && progress.size === 0) return;
        if (Date.now() >= deadline || Date.now() - lastActivity >= 180_000) {
          throw new ReviewError('Kotlin LSP did not finish preparing this commit.', 504);
        }
        if (stateRequestSupported) {
          try {
            const state = await connection.request('intellij/workspaceImportState', {}, 5_000);
            if (state?.phase !== 'FINISHED' || Date.now() - lastActivity > 3_000) phase = state?.phase ?? phase;
          } catch (error) {
            if (!connection.alive) throw error;
            stateRequestSupported = false;
          }
        } else if (phase !== 'IN_PROGRESS' && progress.size === 0 && Date.now() - lastActivity > 4_000) {
          if (failure) throw new ReviewError(failure, 422);
          return;
        }
        await delay(900, undefined, { signal });
      }
    };

    return {
      root,
      client: connection,
      opened: new Set(),
      ready,
      async dispose() {
        signal.removeEventListener('abort', closeClient);
        await connection.close();
        await rm(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    signal.removeEventListener('abort', closeClient);
    await client?.close();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

type Location = { uri?: string; targetUri?: string; range?: { start: Position }; targetSelectionRange?: { start: Position } };

function targetFromLocation(root: string, revision: string, location: Location): Target | null {
  const uri = location.targetUri ?? location.uri;
  const position = (location.targetSelectionRange ?? location.range)?.start;
  if (!uri?.startsWith('file:') || !position) return null;
  const path = relative(root, fileURLToPath(uri));
  if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) return null;
  return { revision, path: path.split(sep).join('/'), ...position };
}

export class KotlinDefinitions implements DefinitionPort {
  private entries = new Map<string, Entry>();
  private shutdown = new AbortController();
  private retired = new Set<Promise<void>>();
  private preparation = Promise.resolve();

  private prepare(repo: string, revision: string) {
    // Reuse both diff sides while avoiding two simultaneous cold Gradle imports.
    const result = this.preparation.then(async () => {
      if (this.shutdown.signal.aborted) throw new ReviewError('Kotlin analysis is shutting down.', 503);
      const session = await createSession(repo, revision, this.shutdown.signal);
      try {
        await session.ready();
        return session;
      } catch (error) {
        await session.dispose();
        throw error;
      }
    });
    this.preparation = result.then(() => undefined, () => undefined);
    return result;
  }

  async find(repo: string, source: Revision, position: Position, text: string): Promise<Target[]> {
    if (this.shutdown.signal.aborted) throw new ReviewError('Kotlin analysis is shutting down.', 503);
    const key = JSON.stringify([repo, source.revision]);
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= 2) {
        const idle = [...this.entries].find(([, value]) => value.users === 0);
        if (!idle) throw new ReviewError('Two revisions are already being analyzed. Try again shortly.', 503);
        this.entries.delete(idle[0]);
        this.retire(idle[1]);
      }
      entry = { session: this.prepare(repo, source.revision), users: 0 };
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    entry.users++;
    let session: Session | undefined;
    try {
      session = await entry.session;
      const uri = pathToFileURL(join(session.root, source.path)).href;
      const textDocument = { uri };
      if (!session.opened.has(uri)) {
        session.client.notify('textDocument/didOpen', {
          textDocument: { uri, text, version: 1, languageId: 'kotlin' },
        });
        session.opened.add(uri);
      }
      const result = await session.client.request('textDocument/definition', { textDocument, position }, 40_000);
      const locations: Location[] = Array.isArray(result) ? result : result ? [result] : [];
      const targets = locations.map(location => targetFromLocation(session!.root, source.revision, location));
      return targets.filter(target => target !== null);
    } catch (error) {
      if (!session?.client.alive && this.entries.get(key) === entry) {
        this.entries.delete(key);
        this.retire(entry);
      }
      throw error;
    } finally {
      entry.users--;
    }
  }

  private retire(entry: Entry) {
    const disposal = entry.session.then(session => session.dispose()).catch(error => {
      if (process.env.KTDIF_LSP_TRACE) console.error(error.message);
    });
    this.retired.add(disposal);
    void disposal.then(() => this.retired.delete(disposal));
  }

  async close() {
    this.shutdown.abort(new ReviewError('Kotlin analysis is shutting down.', 503));
    for (const entry of this.entries.values()) this.retire(entry);
    this.entries.clear();
    await Promise.all(this.retired);
  }
}
