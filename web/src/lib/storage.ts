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
  historyRef?: string;
  commit?: string;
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

export function loadViewedFiles(repoRoot: string, scopeKey: string, storage: StorageLike = localStorage): Set<string> {
  if (!repoRoot || !scopeKey) return new Set();
  try {
    const parsed = JSON.parse(storage.getItem(viewedPrefix + repoRoot + ':' + scopeKey) || '[]');
    if (Array.isArray(parsed)) return new Set(parsed.filter((v): v is string => typeof v === 'string'));
  } catch {
    // Ignore corrupted viewed data.
  }
  return new Set();
}

export function saveViewedFiles(repoRoot: string, scopeKey: string, viewed: Set<string>, storage: StorageLike = localStorage) {
  if (!repoRoot || !scopeKey) return;
  storage.setItem(viewedPrefix + repoRoot + ':' + scopeKey, JSON.stringify([...viewed]));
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
