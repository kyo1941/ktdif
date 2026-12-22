import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { cp, lstat, mkdir, opendir, readdir, realpath, rename, rm, stat, utimes } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { git } from './git.ts';

const MAX_STORED_BYTES = 2_000_000_000;
const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;
const TRANSFORMED_LIBRARIES = '.kotlin/metadata';

function cacheDirectory(): string {
  const base = process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Caches')
    : process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
  return join(base, 'ktdif', 'kotlin-indexes');
}

async function bytesOf(path: string, limit = Infinity): Promise<number> {
  const info = await lstat(path);
  let bytes = Math.max(info.size, (info.blocks || 0) * 512);
  if (info.isDirectory() && bytes <= limit) {
    for await (const entry of await opendir(path)) {
      bytes += await bytesOf(join(path, entry.name), limit - bytes);
      if (bytes > limit) break;
    }
  }
  return bytes;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function copyTree(from: string, to: string): Promise<void> {
  return cp(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE });
}

function affectsProjectModel(path: string): boolean {
  const isKotlinSource = /^(?!.*(?:^|\/)(?:buildSrc|build-logic)\/)(?:.*\/)?src\/[^/]+\/(?:kotlin\/.*\.kt|composeResources\/values(?:-[^/]+)?\/strings\.xml)$/.test(path);
  const isDocument = /^(?:docs\/.*|README)\.md$/.test(path);
  return !isKotlinSource && !isDocument;
}

/** 同じ値になるリビジョンどうしは Gradle の取り込み結果が変わらないので、索引を引き継げる。 */
export async function projectModelKey(repo: string, revision: string, signal: AbortSignal): Promise<string> {
  const tree = await git(repo, ['ls-tree', '-r', '-z', '--full-tree', revision], signal);
  const hash = createHash('sha256');
  for (const entry of tree.toString('utf8').split('\0')) {
    if (entry && affectsProjectModel(entry.slice(entry.indexOf('\t') + 1))) hash.update(entry + '\0');
  }
  return hash.digest('hex');
}

async function composeResourceDirectories(worktree: string, signal: AbortSignal): Promise<string[]> {
  const files = await git(worktree, ['ls-files', '-z', '--', ':(glob)**/src/*/composeResources/**'], signal);
  const directories = new Set<string>();
  for (const path of files.toString('utf8').split('\0')) {
    const module = /^(?:(.*)\/)?src\/[^/]+\/composeResources\//.exec(path);
    if (module) directories.add(join(module[1] ?? '', 'build/generated/compose/resourceGenerator/kotlin'));
  }

  const generated = await Promise.all([...directories].map(async directory => {
    const root = join(worktree, directory);
    if (!await isOwnDirectory(root)) return [];
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    return [directory, ...entries.filter(entry => entry.isDirectory()).map(entry =>
      relative(worktree, join(entry.parentPath, entry.name)))];
  }));
  return generated.flat();
}

async function isOwnDirectory(path: string): Promise<boolean> {
  return await realpath(path).catch(error => {
    if (!isMissing(error)) throw error;
  }) === path;
}

/**
 * Gradle が worktree に生成し、索引が参照しているものを写す。
 * LSP は起動時に見つからないライブラリを「無い」と覚え、取り込み後に生成されても解決しない。
 */
export async function copyGeneratedInputs(worktree: string, to: string, signal: AbortSignal): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const directory of await composeResourceDirectories(worktree, signal)) {
    await mkdir(join(to, directory), { recursive: true });
  }
  const libraries = join(worktree, TRANSFORMED_LIBRARIES);
  if (await isOwnDirectory(libraries)) await copyTree(libraries, join(to, TRANSFORMED_LIBRARIES));
  signal.throwIfAborted();
}

export type StoredIndex = { index: string; generated: string };

export class KotlinIndexes {
  private root: string;
  private maxBytes: number;
  private saving = Promise.resolve();

  constructor(root = cacheDirectory(), maxBytes = MAX_STORED_BYTES) {
    this.root = root;
    this.maxBytes = maxBytes;
  }

  async restore(key: string, to: StoredIndex): Promise<boolean> {
    await this.saving;
    const stored = join(this.root, key);
    const now = new Date();
    try {
      await utimes(stored, now, now);
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
    await copyTree(join(stored, 'index'), to.index);
    await copyTree(join(stored, 'generated'), to.generated);
    return true;
  }

  save(key: string, index: string, worktree: string): Promise<void> {
    const saved = this.saving.then(() => this.store(key, index, worktree));
    this.saving = saved.catch(() => {});
    return saved;
  }

  async forget(key: string): Promise<void> {
    await rm(join(this.root, key), { recursive: true, force: true, maxRetries: 3 });
  }

  private async store(key: string, index: string, worktree: string): Promise<void> {
    const stored = join(this.root, key);
    if (await stat(stored).then(() => true, () => false)) return;
    const incoming = join(this.root, '.' + randomUUID());
    try {
      await mkdir(incoming, { recursive: true });
      await copyGeneratedInputs(worktree, join(incoming, 'generated'), AbortSignal.timeout(10_000));
      await rename(index, join(incoming, 'index')).catch(error => {
        if (error.code !== 'EXDEV') throw error;
        return copyTree(index, join(incoming, 'index'));
      });
      const bytes = await bytesOf(incoming, this.maxBytes);
      if (bytes > this.maxBytes) return;
      await this.makeRoom(this.maxBytes - bytes);
      await rename(incoming, stored).catch(error => {
        if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
      });
    } finally {
      await rm(incoming, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  private async makeRoom(available: number): Promise<void> {
    const names = await readdir(this.root);
    const entries = (await Promise.all(names.map(async name => {
      const path = join(this.root, name);
      try {
        return { path, isIncoming: name.startsWith('.'), usedAt: (await stat(path)).mtimeMs, bytes: await bytesOf(path) };
      } catch (error) {
        if (isMissing(error)) return;
        throw error;
      }
    }))).filter(entry => entry !== undefined);

    let remaining = available;
    for (const { path, isIncoming, usedAt, bytes } of entries.sort((a, b) => b.usedAt - a.usedAt)) {
      if (isIncoming) {
        if (Date.now() - usedAt > ABANDONED_AFTER_MS) await rm(path, { recursive: true, force: true, maxRetries: 3 });
        continue;
      }
      remaining -= bytes;
      if (remaining < 0) await rm(path, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
