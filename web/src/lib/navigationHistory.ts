import type { PrTab, ReviewMode } from '../api.ts';

export interface AppRouteState {
  repoPath: string;
  mode: ReviewMode;
  baseRef: string;
  headRef: string;
  prTab: PrTab;
  prCommitFrom: string | null;
  prCommitRev: string | null;
  historyRef: string;
  commitFrom: string | null;
  commitRev: string | null;
  inspectorOpen: boolean;
  inspectorIndex: number;
}

export type BrowserHistoryPayload =
  | { __ktdif: true; kind: 'sentinel' }
  | { __ktdif: true; kind: 'route'; route: AppRouteState };

export function isSentinelPayload(value: unknown): boolean {
  return Boolean(
    value &&
    typeof value === 'object' &&
    (value as Record<string, unknown>).__ktdif === true &&
    (value as Record<string, unknown>).kind === 'sentinel',
  );
}

export function extractRoutePayload(value: unknown): AppRouteState | null {
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;
  if (obj.__ktdif !== true || obj.kind !== 'route') return null;
  const route = obj.route as Record<string, unknown> | undefined;
  if (!route || typeof route !== 'object') return null;
  if (typeof route.repoPath !== 'string') return null;
  if (route.mode !== 'pr' && route.mode !== 'commit') return null;
  return {
    repoPath: route.repoPath,
    mode: route.mode,
    baseRef: typeof route.baseRef === 'string' ? route.baseRef : '',
    headRef: typeof route.headRef === 'string' ? route.headRef : '',
    prTab: route.prTab === 'commits' ? 'commits' : route.prTab === 'diagram' ? 'diagram' : 'files',
    prCommitFrom: typeof route.prCommitFrom === 'string' ? route.prCommitFrom : null,
    prCommitRev: typeof route.prCommitRev === 'string' ? route.prCommitRev : null,
    historyRef: typeof route.historyRef === 'string' ? route.historyRef : '',
    commitFrom: typeof route.commitFrom === 'string' ? route.commitFrom : null,
    commitRev: typeof route.commitRev === 'string' ? route.commitRev : null,
    inspectorOpen: Boolean(route.inspectorOpen),
    inspectorIndex: typeof route.inspectorIndex === 'number' ? route.inspectorIndex : -1,
  };
}

export function routeStateEquals(a: AppRouteState | null, b: AppRouteState | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.repoPath === b.repoPath &&
    a.mode === b.mode &&
    a.baseRef === b.baseRef &&
    a.headRef === b.headRef &&
    a.prTab === b.prTab &&
    a.prCommitFrom === b.prCommitFrom &&
    a.prCommitRev === b.prCommitRev &&
    a.historyRef === b.historyRef &&
    a.commitFrom === b.commitFrom &&
    a.commitRev === b.commitRev &&
    a.inspectorOpen === b.inspectorOpen &&
    a.inspectorIndex === b.inspectorIndex
  );
}

export function buildRouteUrl(route: AppRouteState): string {
  const params = new URLSearchParams();
  if (route.mode === 'pr') {
    params.set('mode', 'pr');
    if (route.baseRef) params.set('base', route.baseRef);
    if (route.headRef) params.set('head', route.headRef);
    if (route.prTab === 'commits') params.set('tab', 'commits');
    else if (route.prTab === 'diagram') params.set('tab', 'diagram');
    if (route.prCommitFrom) params.set('prCommitFrom', route.prCommitFrom);
    if (route.prCommitRev) params.set('prCommit', route.prCommitRev);
  } else {
    params.set('mode', 'commit');
    if (route.historyRef) params.set('ref', route.historyRef);
    if (route.commitFrom) params.set('commitFrom', route.commitFrom);
    if (route.commitRev) params.set('commit', route.commitRev);
    if (route.prTab === 'diagram') params.set('tab', 'diagram');
  }
  const qs = params.toString();
  return qs ? `/?${qs}` : '/';
}

export interface ParsedRouteUrl {
  mode?: ReviewMode;
  baseRef?: string;
  headRef?: string;
  prTab?: PrTab;
  prCommitFrom?: string;
  prCommitRev?: string;
  historyRef?: string;
  commitFrom?: string;
  commitRev?: string;
}

export function parseRouteUrl(search: string): ParsedRouteUrl {
  const params = new URLSearchParams(search);
  const modeParam = params.get('mode');
  const tabParam = params.get('tab');
  const result: ParsedRouteUrl = {};
  if (modeParam === 'pr' || modeParam === 'commit') result.mode = modeParam;
  const base = params.get('base');
  if (base) result.baseRef = base;
  const head = params.get('head');
  if (head) result.headRef = head;
  if (tabParam === 'files' || tabParam === 'commits' || tabParam === 'diagram') result.prTab = tabParam;
  const prCommitFrom = params.get('prCommitFrom');
  if (prCommitFrom) result.prCommitFrom = prCommitFrom;
  const prCommit = params.get('prCommit');
  if (prCommit) result.prCommitRev = prCommit;
  const ref = params.get('ref');
  if (ref) result.historyRef = ref;
  const commitFrom = params.get('commitFrom');
  if (commitFrom) result.commitFrom = commitFrom;
  const commit = params.get('commit');
  if (commit) result.commitRev = commit;
  return result;
}
