import { constants } from 'node:fs';
import { cp, lstat, mkdtemp, opendir, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { git } from './git.ts';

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

type RetainedWorktree = { repo: string; revision: string; directory: string; bytes: number };
export type AnalysisSeed = { revision: string; generatedDirectories: string[] };

export function analysisKey(repo: string, revision: string): string {
  return JSON.stringify([repo, revision]);
}

export async function canReuseAnalysis(repo: string, source: string, target: string, signal: AbortSignal): Promise<boolean> {
  const changes = await git(repo, ['diff', '--name-only', '-z', '--no-renames', source, target, '--'], signal);
  return changes.toString('utf8').split('\0').filter(Boolean).every(path =>
    /^(?!.*(?:^|\/)(?:buildSrc|build-logic)\/)(?:.*\/)?src\/[^/]+\/(?:kotlin\/.*\.kt|composeResources\/values(?:-[^/]+)?\/strings\.xml)$/.test(path) ||
    /^(?:docs\/.*|README)\.md$/.test(path));
}

export async function composeResourceDirectories(worktree: string, signal: AbortSignal): Promise<string[]> {
  const files = await git(worktree, ['ls-files', '-z', '--', ':(glob)**/src/*/composeResources/**'], signal);
  const directories = new Set<string>();
  for (const path of files.toString('utf8').split('\0')) {
    const module = /^(?:(.*)\/)?src\/[^/]+\/composeResources\//.exec(path);
    if (module) directories.add(join(module[1] ?? '', 'build/generated/compose/resourceGenerator/kotlin'));
  }

  const generated = await Promise.all([...directories].map(async directory => {
    const root = join(worktree, directory);
    const canonical = await realpath(root).catch(error => {
      if (error.code === 'ENOENT') return;
      throw error;
    });
    if (canonical !== root) return [];
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    return [directory, ...entries.filter(entry => entry.isDirectory()).map(entry =>
      relative(worktree, join(entry.parentPath, entry.name)))];
  }));
  signal.throwIfAborted();
  return generated.flat();
}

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

  async take(repo: string, revision: string): Promise<string | undefined> {
    await this.changes;
    const key = analysisKey(repo, revision);
    const worktree = this.retained.get(key);
    this.retained.delete(key);
    return worktree?.directory;
  }

  async discard(directory: string) {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }

  async copyAdjacentIndex(repo: string, revision: string, directory: string, signal: AbortSignal): Promise<AnalysisSeed | undefined> {
    const candidates = [...this.retained.values()].filter(worktree => worktree.repo === repo);
    if (!candidates.length) return;
    const revisions = candidates.map(worktree => worktree.revision);
    const ancestry = await git(repo, ['rev-list', '--no-walk', '--parents', revision, ...revisions, '--'], signal);
    const parentsByRevision = new Map(ancestry.toString('utf8').trim().split('\n').map(line => {
      const [commit, ...parents] = line.split(' ');
      return [commit, parents];
    }));
    const parent = parentsByRevision.get(revision)?.[0];
    const source = candidates.toReversed().find(worktree => worktree.revision === parent ||
      parentsByRevision.get(worktree.revision)?.[0] === revision);
    if (!source || !await canReuseAnalysis(repo, source.revision, revision, signal)) return;

    return this.change(async () => {
      if (this.retained.get(analysisKey(repo, source.revision)) !== source) return;
      const generatedDirectories = await composeResourceDirectories(join(source.directory, 'worktree'), signal);
      await cp(join(source.directory, 'index'), join(directory, 'index'), {
        recursive: true, force: false, errorOnExist: true, mode: constants.COPYFILE_FICLONE,
      });
      return { revision: source.revision, generatedDirectories };
    });
  }

  retain(repo: string, revision: string, directory: string): Promise<void> {
    return this.change(async () => {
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
      this.retained.set(analysisKey(repo, revision), { repo, revision, directory, bytes });
    }).catch(async error => {
      await this.discard(directory);
      throw error;
    });
  }

  private change<T>(work: () => Promise<T>): Promise<T> {
    const change = this.changes.then(work);
    this.changes = change.then(() => {}, () => {});
    return change;
  }

  async close() {
    await this.changes;
    if (this.root) await this.discard(await this.root);
    this.retained.clear();
  }
}
