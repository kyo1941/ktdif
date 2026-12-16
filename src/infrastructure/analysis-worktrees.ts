import { lstat, mkdtemp, opendir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX_RETAINED_BYTES = 2_000_000_000;

async function workspaceBytes(path: string, limit: number): Promise<number> {
  const info = await lstat(path);
  let bytes = Math.max(info.size, (info.blocks || 0) * 512);
  if (info.isDirectory() && bytes <= limit) {
    for await (const entry of await opendir(path)) {
      bytes += await workspaceBytes(join(path, entry.name), limit - bytes);
      if (bytes > limit) break;
    }
  }
  return bytes;
}

type RetainedWorktree = { directory: string; bytes: number };

export class AnalysisWorktrees {
  private root?: Promise<string>;
  private retained = new Map<string, RetainedWorktree>();
  private changes = Promise.resolve();
  private maxBytes: number;

  constructor(maxBytes = MAX_RETAINED_BYTES) {
    this.maxBytes = maxBytes;
  }

  async create(): Promise<string> {
    const root = this.root ??= mkdtemp(join(tmpdir(), 'ktdif-')).then(path => realpath(path)).catch(error => {
      this.root = undefined;
      throw error;
    });
    return mkdtemp(join(await root, 'analysis-'));
  }

  async take(key: string): Promise<string | undefined> {
    await this.changes;
    const worktree = this.retained.get(key);
    this.retained.delete(key);
    return worktree?.directory;
  }

  async discard(directory: string) {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }

  retain(key: string, directory: string): Promise<void> {
    const change = this.changes.then(async () => {
      const bytes = await workspaceBytes(directory, this.maxBytes);
      if (bytes > this.maxBytes) {
        await this.discard(directory);
        return;
      }

      let totalBytes = bytes;
      for (const worktree of this.retained.values()) totalBytes += worktree.bytes;
      for (const [oldKey, worktree] of this.retained) {
        if (totalBytes <= this.maxBytes) break;
        await this.discard(worktree.directory);
        this.retained.delete(oldKey);
        totalBytes -= worktree.bytes;
      }
      this.retained.set(key, { directory, bytes });
    }).catch(async error => {
      await this.discard(directory);
      throw error;
    });
    this.changes = change.catch(() => {});
    return change;
  }

  async close() {
    await this.changes;
    if (this.root) await this.discard(await this.root);
    this.retained.clear();
  }
}
