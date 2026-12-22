import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, rename, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RpcClient } from './rpc.ts';

type Initialization = { capabilities?: { experimental?: { indexDir?: string } } };
type WorkspaceOptions = { workspaceId: string; fromWorkspaceId?: string; fromWorkspace?: string };

export type KotlinWorkspace = {
  server: KotlinWorkspaceServer;
  client: RpcClient;
  uri: string;
  id: string;
  index: string;
};

export class KotlinWorkspaceServer {
  private directory: string;
  private home: string;
  private socket: string;
  private process;
  private exited: Promise<unknown>;
  private stopping?: Promise<void>;
  private workspaces = new Set<KotlinWorkspace>();
  private serial = Promise.resolve();

  private constructor(command: string, directory: string, env: NodeJS.ProcessEnv) {
    this.directory = directory;
    this.home = join(directory, 'home');
    this.socket = join(directory, 'lsp.sock');
    const log = process.env.KTDIF_LSP_TRACE ? process.stderr : 'ignore';
    this.process = spawn(command, [
      '--unix-socket=' + this.socket, '--multi-client', '--data-sharing=none', '--system-path=' + join(directory, 'system'),
    ], {
      cwd: directory,
      env: {
        ...env,
        GRADLE_USER_HOME: env.GRADLE_USER_HOME ?? join(homedir(), '.gradle'),
        KONAN_DATA_DIR: env.KONAN_DATA_DIR ?? join(homedir(), '.konan'),
        // The LSP resolves fork sources through its default cache layout, so isolate that layout in the session's temporary home.
        IJ_JAVA_OPTIONS: [env.IJ_JAVA_OPTIONS, '-Duser.home=' + this.home].filter(Boolean).join(' '),
      },
      stdio: ['ignore', log, log],
      detached: true,
    });
    this.exited = new Promise(resolve => this.process.once('close', resolve));
    this.process.on('error', () => {});
  }

  static async start(command: string, directory: string, env: NodeJS.ProcessEnv) {
    if (/\s/.test(directory)) throw new Error('Kotlin workspace server requires a temporary path without spaces.');
    await mkdir(join(directory, 'home'));
    return new KotlinWorkspaceServer(command, directory, env);
  }

  open(
    uri: string,
    source: KotlinWorkspace | undefined,
    signal: AbortSignal,
    onMessage: (method: string, params: any) => unknown,
    initialize: (client: RpcClient, options: WorkspaceOptions) => Promise<Initialization>,
  ): Promise<KotlinWorkspace> {
    return this.schedule(async () => {
      let client: RpcClient | undefined;
      try {
        if (this.stopping || (source && (!this.workspaces.has(source) || !source.client.alive))) {
          throw new Error('Kotlin workspace source closed before it could be forked.');
        }
        client = new RpcClient({ socket: await this.connect(signal) }, onMessage);
        const id = randomUUID();
        const result = await initialize(client, {
          workspaceId: id,
          ...(source ? { fromWorkspace: source.uri, fromWorkspaceId: source.id } : {}),
        });
        const index = result.capabilities?.experimental?.indexDir;
        const path = index ? relative(this.home, index) : '';
        if (!index || !path || path.startsWith('..') || isAbsolute(path)) {
          throw new Error('Kotlin workspace server did not put its index in the temporary directory.');
        }
        const workspace = { server: this, client, uri, id, index };
        this.workspaces.add(workspace);
        return workspace;
      } catch (error) {
        await client?.close();
        if (!this.workspaces.size) await this.stop();
        throw error;
      }
    });
  }

  private async connect(signal: AbortSignal) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && this.process.exitCode === null && this.process.signalCode === null && this.process.pid) {
      signal.throwIfAborted();
      const socket = createConnection(this.socket);
      try {
        await once(socket, 'connect', { signal });
        return socket;
      } catch (error) {
        socket.destroy();
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'ECONNREFUSED') throw error;
      }
      await delay(50, undefined, { signal });
    }
    throw new Error('Kotlin workspace server did not open its socket.');
  }

  release(workspace: KotlinWorkspace, archive?: string): Promise<void> {
    return this.schedule(async () => {
      try {
        // A lost socket does not confirm that the shared server has released the database lock.
        if (!await workspace.client.close()) return;
        if (archive) await rename(workspace.index, archive);
        else await rm(workspace.index, { recursive: true, force: true, maxRetries: 3 });
      } finally {
        this.workspaces.delete(workspace);
        if (!this.workspaces.size) await this.stop();
      }
    });
  }

  private schedule<T>(action: () => Promise<T>): Promise<T> {
    const next = this.serial.then(action);
    this.serial = next.then(() => {}, () => {});
    return next;
  }

  // 起動に失敗したプロセスは pid がなく、kill すると ktdif 自身を含むプロセスグループへ届く。
  private signal(signal: NodeJS.Signals) {
    if (this.process.pid) this.process.kill(signal);
  }

  private stop(): Promise<void> {
    return this.stopping ??= (async () => {
      this.signal('SIGTERM');
      const force = setTimeout(() => this.signal('SIGKILL'), 3_000);
      try {
        await this.exited;
      } finally {
        clearTimeout(force);
      }
      await rm(this.directory, { recursive: true, force: true, maxRetries: 3 });
    })();
  }
}
