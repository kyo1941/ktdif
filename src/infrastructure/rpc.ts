import { spawn } from 'node:child_process';
import { Socket } from 'node:net';
import type { Writable } from 'node:stream';
import { ReviewError } from '../application/review.ts';

type Message = { id?: number | string; method?: string; params?: any; result?: any; error?: { message: string } };
type Pending = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  cleanup?: () => void;
};
type Endpoint = { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv } | { socket: Socket };

const EXPIRED_BUILD_NOTICE = 'This build of kotlin-server has expired';

export class LspExpiredError extends ReviewError {
  server: string;

  constructor(server: string) {
    super('Kotlin LSP の使用期限が切れています。最新版に更新してください。', 503);
    this.server = server;
  }
}

export class LspUpdateFailedError extends LspExpiredError {
  detail: string;

  constructor(server: string, detail: string) {
    super(server);
    this.detail = detail;
  }
}

export class RpcClient {
  private input: Writable;
  private terminate: (signal: NodeJS.Signals) => void;
  private buffer = Buffer.alloc(0);
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private failure: Error | undefined;
  private stderr = '';
  private exited: Promise<unknown>;
  private closing?: Promise<boolean>;
  private receive: (method: string, params: any) => unknown;

  constructor(endpoint: Endpoint, receive: (method: string, params: any) => unknown) {
    this.receive = receive;
    const connection = 'socket' in endpoint ? endpoint.socket
      : spawn(endpoint.command, endpoint.args, { cwd: endpoint.cwd, env: endpoint.env, stdio: 'pipe', detached: true });
    const socket = connection instanceof Socket;
    this.input = socket ? connection : connection.stdin;
    this.terminate = signal => {
      if (socket) connection.destroy();
      else if (connection.pid) connection.kill(signal);
    };
    this.exited = new Promise(resolve => connection.once('close', resolve));
    const output = socket ? connection : connection.stdout;
    output.on('data', (data: Buffer) => {
      try {
        this.read(data);
      } catch (error) {
        this.fail(error as Error);
        this.terminate('SIGTERM');
      }
    });
    if (!socket) {
      connection.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        this.stderr = (this.stderr + text).slice(-4_000);
        if (process.env.KTDIF_LSP_TRACE) process.stderr.write(text);
      });
      this.input.on('error', error => this.fail(this.exitError(error.message)));
    }
    connection.on('error', (error: Error) => {
      const message = (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? 'Kotlin LSP が見つかりません。ktdif のフォルダで npm run update-lsp を実行すると入ります。環境変数 KTDIF_KOTLIN_LSP を設定している場合は、パスを確かめてください。'
        : error.message;
      this.fail(this.exitError(message));
    });
    if ('socket' in endpoint) connection.on('close', () => this.fail(this.exitError('Kotlin LSP との接続が切れました。')));
    else connection.on('close', (code: number | null) => this.fail(this.stderr.includes(EXPIRED_BUILD_NOTICE)
      ? new LspExpiredError(endpoint.command)
      : this.exitError('Kotlin LSP が終了しました（終了コード: ' + (code ?? 'なし') + '）。')));
  }

  get alive() {
    return !this.failure && !this.closing;
  }

  private exitError(message: string) {
    return new ReviewError([message, this.stderr.trim().split('\n').slice(-4).join('\n')].filter(Boolean).join('\n'), 503);
  }

  private fail(error: Error) {
    this.failure ??= error;
    for (const { reject, timer, cleanup } of this.pending.values()) {
      clearTimeout(timer);
      cleanup?.();
      reject(this.failure);
    }
    this.pending.clear();
  }

  private write(message: Message) {
    if (this.failure) throw this.failure;
    const content = JSON.stringify({ jsonrpc: '2.0', ...message });
    this.input.write('Content-Length: ' + Buffer.byteLength(content) + '\r\n\r\n' + content);
  }

  request(method: string, params?: unknown, timeout = 30_000, signal?: AbortSignal): Promise<any> {
    if (signal?.aborted) {
      return Promise.reject(new ReviewError('Kotlin LSP request was cancelled.', 499));
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      let onAbort: (() => void) | undefined;
      const cleanup = () => {
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
          onAbort = undefined;
        }
      };
      const timer = setTimeout(() => {
        this.pending.delete(id);
        cleanup();
        reject(new ReviewError('Kotlin LSP から時間内に応答がありませんでした（' + method + '）。', 504, 'warning'));
        if (this.alive) this.notify('$/cancelRequest', { id });
      }, timeout);
      if (signal) {
        onAbort = () => {
          if (!this.pending.delete(id)) return;
          clearTimeout(timer);
          cleanup();
          if (this.alive) this.notify('$/cancelRequest', { id });
          reject(new ReviewError('Kotlin LSP request was cancelled.', 499));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.pending.set(id, { resolve, reject, timer, cleanup });
      try {
        this.write({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        cleanup();
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method: string, params?: unknown) {
    this.write({ method, params });
  }

  private read(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length) {
      const separator = this.buffer.indexOf('\r\n\r\n');
      if (separator < 0 && this.buffer.length <= 8_192) return;
      const header = this.buffer.subarray(0, separator).toString('ascii');
      const length = Number(/^Content-Length: (\d+)$/im.exec(header)?.[1]);
      if (!Number.isSafeInteger(length) || length > 32 * 1024 * 1024) {
        throw new ReviewError('Kotlin LSP の応答を読み取れませんでした。', 502);
      }
      const end = separator + 4 + length;
      if (this.buffer.length < end) return;
      const message: Message = JSON.parse(this.buffer.subarray(separator + 4, end).toString());
      this.buffer = this.buffer.subarray(end);
      this.dispatch(message);
    }
  }

  private dispatch(message: Message) {
    if (message.method) {
      const result = this.receive(message.method, message.params);
      if (message.id !== undefined) this.write({ id: message.id, result: result ?? null });
      return;
    }
    const id = Number(message.id);
    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.cleanup?.();
    this.pending.delete(id);
    if (message.error) pending.reject(new ReviewError('Kotlin LSP でエラーが起きました: ' + message.error.message, 502));
    else pending.resolve(message.result);
  }

  close(): Promise<boolean> {
    return this.closing ??= this.stop();
  }

  private async stop(): Promise<boolean> {
    let acknowledged = false;
    let forced = false;
    if (!this.failure) {
      try {
        await this.request('shutdown', undefined, 1_000);
        this.notify('exit');
        acknowledged = true;
      } catch {
        // The process is terminated below if it does not shut down.
      }
    }
    this.input.end();
    const terminate = setTimeout(() => {
      forced = true;
      this.terminate('SIGTERM');
    }, 1_000);
    const kill = setTimeout(() => {
      forced = true;
      this.terminate('SIGKILL');
    }, 3_000);
    await this.exited;
    clearTimeout(terminate);
    clearTimeout(kill);
    return acknowledged && !forced;
  }
}
