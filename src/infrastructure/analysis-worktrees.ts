import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export class AnalysisWorktrees {
  private root?: Promise<string>;

  async create(): Promise<string> {
    const root = this.root ??= mkdtemp(join(tmpdir(), 'ktdif-')).then(path => realpath(path)).catch(error => {
      this.root = undefined;
      throw error;
    });
    return mkdtemp(join(await root, 'analysis-'));
  }

  async discard(directory: string) {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }

  async close() {
    if (this.root) await this.discard(await this.root);
  }
}
