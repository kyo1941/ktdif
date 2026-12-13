import type { DiffLayout, ReviewMode, ThemeChoice } from '../api.ts';

export interface StorageLike {
  getItem(key: string): string | null | undefined;
  setItem(key: string, value: string): void;
}

export interface SavedReviewState {
  path?: string;
  mode?: ReviewMode;
  baseRef?: string;
  headRef?: string;
  repoCurrentRef?: string | null;
  historyRef?: string;
  commit?: string;
  commitFrom?: string;
}

const recentKey = 'ktdif.recentRepositories';
const previousKey = 'ktdif.repo';
const reviewKey = 'ktdif.lastReview';
const layoutKey = 'ktdif.diffLayout';
const autoWarmKey = 'ktdif.autoWarm';
const themeKey = 'ktdif.theme';
const viewedPrefix = 'ktdif.viewed:';
const recentLimit = 5;

export function recentRepositories(storage: StorageLike = localStorage): string[] {
  const saved = storage.getItem(recentKey);
  if (saved) {
    try {
      const paths = JSON.parse(saved);
      if (Array.isArray(paths)) {
        return [...new Set(paths.filter((p): p is string => typeof p === 'string' && Boolean(p)))].slice(0, recentLimit);
      }
    } catch {
      // Recover from legacy single-repo storage format.
    }
  }
  const previous = storage.getItem(previousKey);
  return previous ? [previous] : [];
}

export function rememberRepository(path: string, storage: StorageLike = localStorage): string[] {
  const paths = [path, ...recentRepositories(storage).filter(previous => previous !== path)].slice(0, recentLimit);
  storage.setItem(recentKey, JSON.stringify(paths));
  return paths;
}

export function loadLastReview(storage: StorageLike = localStorage): SavedReviewState | null {
  try {
    const parsed = JSON.parse(storage.getItem(reviewKey) || 'null');
    return parsed && typeof parsed === 'object' ? (parsed as SavedReviewState) : null;
  } catch {
    return null;
  }
}

export function saveLastReview(state: SavedReviewState, storage: StorageLike = localStorage) {
  storage.setItem(reviewKey, JSON.stringify(state));
}

export interface ViewedFileLike {
  status: string;
  before: string | null;
  after: string | null;
  additions?: number | null;
  deletions?: number | null;
  diffHash?: string;
}

export function fileDiffSignature(file: ViewedFileLike): string {
  if (file.diffHash) return file.diffHash;
  return `${file.status}:${file.additions ?? ''}:${file.deletions ?? ''}:${file.before ?? ''}:${file.after ?? ''}`;
}

export function loadViewedFiles(
  repoRoot: string,
  scopeKey: string,
  files: ReadonlyArray<ViewedFileLike>,
  storage: StorageLike = localStorage,
): { viewed: Set<string>; invalidatedCount: number } {
  if (!repoRoot || !scopeKey) return { viewed: new Set(), invalidatedCount: 0 };
  const key = viewedPrefix + repoRoot + ':' + scopeKey;
  try {
    const parsed = JSON.parse(storage.getItem(key) || 'null');
    if (!parsed) return { viewed: new Set(), invalidatedCount: 0 };

    const sigByPath = new Map<string, string>();
    for (const file of files) {
      const path = file.after ?? file.before ?? '';
      if (path) sigByPath.set(path, fileDiffSignature(file));
    }

    // Legacy array format: migrate to signature map on read.
    if (Array.isArray(parsed)) {
      const viewed = new Set<string>();
      const migrated: Record<string, string> = {};
      for (const item of parsed) {
        if (typeof item === 'string' && sigByPath.has(item)) {
          viewed.add(item);
          migrated[item] = sigByPath.get(item)!;
        }
      }
      storage.setItem(key, JSON.stringify(migrated));
      return { viewed, invalidatedCount: 0 };
    }

    if (typeof parsed === 'object') {
      const viewed = new Set<string>();
      const nextMap: Record<string, string> = {};
      let invalidatedCount = 0;
      let changed = false;

      for (const [path, savedSig] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof savedSig !== 'string') {
          changed = true;
          continue;
        }
        const currentSig = sigByPath.get(path);
        if (currentSig === undefined) {
          // File is no longer part of this diff.
          changed = true;
          continue;
        }
        if (currentSig === savedSig) {
          viewed.add(path);
          nextMap[path] = savedSig;
        } else {
          // File's diff changed in a newer commit -> uncheck automatically.
          invalidatedCount++;
          changed = true;
        }
      }

      if (changed) {
        storage.setItem(key, JSON.stringify(nextMap));
      }
      return { viewed, invalidatedCount };
    }
  } catch {
    // Ignore corrupted viewed data.
  }
  return { viewed: new Set(), invalidatedCount: 0 };
}

export function saveViewedFiles(
  repoRoot: string,
  scopeKey: string,
  viewed: Set<string>,
  files: ReadonlyArray<ViewedFileLike>,
  storage: StorageLike = localStorage,
) {
  if (!repoRoot || !scopeKey) return;
  const sigByPath = new Map<string, string>();
  for (const file of files) {
    const path = file.after ?? file.before ?? '';
    if (path) sigByPath.set(path, fileDiffSignature(file));
  }
  const map: Record<string, string> = {};
  for (const path of viewed) {
    const sig = sigByPath.get(path);
    if (sig !== undefined) map[path] = sig;
  }
  storage.setItem(viewedPrefix + repoRoot + ':' + scopeKey, JSON.stringify(map));
}

export function loadTheme(storage: StorageLike = localStorage): ThemeChoice {
  const value = storage.getItem(themeKey);
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
}

export function saveTheme(theme: ThemeChoice, storage: StorageLike = localStorage) {
  storage.setItem(themeKey, theme);
}

export function loadDiffLayout(storage: StorageLike = localStorage): DiffLayout {
  return storage.getItem(layoutKey) === 'unified' ? 'unified' : 'split';
}

export function saveDiffLayout(layout: DiffLayout, storage: StorageLike = localStorage) {
  storage.setItem(layoutKey, layout);
}

export function loadAutoWarm(storage: StorageLike = localStorage): boolean {
  return storage.getItem(autoWarmKey) !== 'false';
}

export function saveAutoWarm(enabled: boolean, storage: StorageLike = localStorage) {
  storage.setItem(autoWarmKey, String(enabled));
}
