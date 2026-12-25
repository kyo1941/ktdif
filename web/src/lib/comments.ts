import type { StorageLike } from './storage.ts';

export type CommentSide = 'before' | 'after';
export type ReviewDecision = 'comment' | 'request_changes';
export type QuoteLineKind = 'addition' | 'deletion' | 'context';

export interface CommentMessage {
  id: string;
  body: string;
  createdAt: string;
  pending: boolean;
}

export interface ReviewThreadOrigin {
  scopeKey: string;
  label: string;
  leftRevision?: string | null;
  rightRevision?: string | null;
  mode?: 'pr' | 'commit';
  commitRev?: string;
  commitFrom?: string;
  commitTo?: string;
  baseRef?: string;
  headRef?: string;
}

export interface ReviewThread {
  id: string;
  path: string;
  side: CommentSide;
  startLine: number;
  endLine: number;
  codeLines: string[];
  codeLineKinds?: QuoteLineKind[];
  origin?: ReviewThreadOrigin;
  status: 'open' | 'closed';
  messages: CommentMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface DiffViewContext {
  scopeKey: string;
  leftRevision: string | null;
  rightRevision: string | null;
}

export interface EnumerableStorageLike extends StorageLike {
  readonly length?: number;
  key?: (index: number) => string | null;
  removeItem?: (key: string) => void;
}

const commentsPrefix = 'ktdif.comments:';
export const REPO_COMMENTS_SCOPE = '__repo__';

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function commentsStorageKey(repoRoot: string, scopeKey: string): string {
  return repoRoot && scopeKey ? `${commentsPrefix}${repoRoot}:${scopeKey}` : '';
}

export function formatLineRange(startLine: number, endLine: number): string {
  return startLine === endLine ? `L${startLine}` : `L${startLine}-L${endLine}`;
}

function parseOrigin(raw: unknown): ReviewThreadOrigin | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.scopeKey !== 'string' || !obj.scopeKey) return undefined;
  const label = typeof obj.label === 'string' ? obj.label : inferOriginLabel(obj.scopeKey);
  return {
    scopeKey: obj.scopeKey,
    label,
    ...(typeof obj.leftRevision === 'string' || obj.leftRevision === null ? { leftRevision: obj.leftRevision } : {}),
    ...(typeof obj.rightRevision === 'string' || obj.rightRevision === null ? { rightRevision: obj.rightRevision } : {}),
    ...(obj.mode === 'pr' || obj.mode === 'commit' ? { mode: obj.mode } : {}),
    ...(typeof obj.commitRev === 'string' ? { commitRev: obj.commitRev } : {}),
    ...(typeof obj.commitFrom === 'string' ? { commitFrom: obj.commitFrom } : {}),
    ...(typeof obj.commitTo === 'string' ? { commitTo: obj.commitTo } : {}),
    ...(typeof obj.baseRef === 'string' ? { baseRef: obj.baseRef } : {}),
    ...(typeof obj.headRef === 'string' ? { headRef: obj.headRef } : {}),
  };
}

function inferOriginLabel(scopeKey: string): string {
  if (scopeKey.startsWith('commit:')) {
    return scopeKey.slice('commit:'.length).slice(0, 7);
  }
  if (scopeKey.startsWith('range:')) {
    const rest = scopeKey.slice('range:'.length);
    const [from, to] = rest.split('..');
    if (from && to) return `${from.slice(0, 7)}…${to.slice(0, 7)}`;
    return rest;
  }
  if (scopeKey.startsWith('pr:')) {
    const rest = scopeKey.slice('pr:'.length);
    const [base, head] = rest.split('..');
    if (base && head) return `${base} ← ${head}`;
    return rest;
  }
  return scopeKey;
}

function inferOriginFromLegacyScope(scopeKey: string): ReviewThreadOrigin {
  const label = inferOriginLabel(scopeKey);
  if (scopeKey.startsWith('commit:')) {
    const commitRev = scopeKey.slice('commit:'.length);
    return { scopeKey, label, mode: 'pr', commitRev, rightRevision: commitRev };
  }
  if (scopeKey.startsWith('range:')) {
    const [commitFrom, commitTo] = scopeKey.slice('range:'.length).split('..');
    return {
      scopeKey,
      label,
      mode: 'pr',
      ...(commitFrom ? { commitFrom } : {}),
      ...(commitTo ? { commitTo, rightRevision: commitTo } : {}),
    };
  }
  if (scopeKey.startsWith('pr:')) {
    const [baseRef, headRef] = scopeKey.slice('pr:'.length).split('..');
    return {
      scopeKey,
      label,
      mode: 'pr',
      ...(baseRef ? { baseRef } : {}),
      ...(headRef ? { headRef } : {}),
    };
  }
  return { scopeKey, label };
}

function parseRawThreads(rawText: string | null | undefined, fallbackOrigin?: ReviewThreadOrigin): ReviewThread[] {
  try {
    const raw = JSON.parse(rawText || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.flatMap(item => {
      if (!item || typeof item !== 'object') return [];
      const startLine = typeof item.startLine === 'number' ? item.startLine : item.line;
      const endLine = typeof item.endLine === 'number' ? item.endLine : startLine;
      if (
        typeof item.id !== 'string' ||
        typeof item.path !== 'string' ||
        (item.side !== 'before' && item.side !== 'after') ||
        typeof startLine !== 'number' ||
        typeof endLine !== 'number' ||
        (item.status !== 'open' && item.status !== 'closed') ||
        !Array.isArray(item.messages) ||
        !item.messages.length
      ) {
        return [];
      }
      const codeLines: string[] = Array.isArray(item.codeLines)
        ? item.codeLines.filter((l: unknown): l is string => typeof l === 'string')
        : typeof item.codeLine === 'string'
          ? [item.codeLine]
          : [];
      const codeLineKinds: QuoteLineKind[] | undefined = Array.isArray(item.codeLineKinds)
        ? item.codeLineKinds.map((k: unknown): QuoteLineKind =>
          k === 'addition' || k === 'deletion' || k === 'context' ? k : 'context')
        : undefined;
      const messages: CommentMessage[] = item.messages
        .filter((m: unknown): m is Record<string, unknown> =>
          Boolean(m) && typeof m === 'object' &&
          typeof (m as Record<string, unknown>).id === 'string' &&
          typeof (m as Record<string, unknown>).body === 'string')
        .map((m: Record<string, unknown>) => ({
          id: m.id as string,
          body: m.body as string,
          createdAt: typeof m.createdAt === 'string' ? m.createdAt : new Date().toISOString(),
          pending: Boolean(m.pending),
        }));
      if (!messages.length) return [];
      const origin = parseOrigin(item.origin) ?? fallbackOrigin;
      return [{
        id: item.id,
        path: item.path,
        side: item.side,
        startLine: Math.min(startLine, endLine),
        endLine: Math.max(startLine, endLine),
        codeLines,
        ...(codeLineKinds ? { codeLineKinds } : {}),
        ...(origin ? { origin } : {}),
        status: item.status,
        messages,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : messages[0].createdAt,
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : messages[0].createdAt,
      }];
    });
  } catch {
    return [];
  }
}

export function loadReviewThreads(
  repoRoot: string,
  scopeKey: string,
  storage: StorageLike = localStorage,
): ReviewThread[] {
  const key = commentsStorageKey(repoRoot, scopeKey);
  if (!key) return [];
  return parseRawThreads(storage.getItem(key));
}

export function saveReviewThreads(
  repoRoot: string,
  scopeKey: string,
  threads: ReviewThread[],
  storage: StorageLike = localStorage,
): void {
  const key = commentsStorageKey(repoRoot, scopeKey);
  if (!key) return;
  storage.setItem(key, JSON.stringify(threads));
}

export function loadRepoReviewThreads(
  repoRoot: string,
  storage: EnumerableStorageLike = localStorage,
): ReviewThread[] {
  if (!repoRoot) return [];
  const repoKey = commentsStorageKey(repoRoot, REPO_COMMENTS_SCOPE);
  const existing = parseRawThreads(storage.getItem(repoKey));

  // Migrate any legacy per-scope comment buckets into the unified repo bucket.
  const prefix = `${commentsPrefix}${repoRoot}:`;
  const legacyKeys: string[] = [];
  if (typeof storage.length === 'number' && typeof storage.key === 'function') {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && k.startsWith(prefix) && k !== repoKey) {
        legacyKeys.push(k);
      }
    }
  }
  if (!legacyKeys.length) return existing;

  const seenIds = new Set(existing.map(t => t.id));
  const merged = [...existing];
  let migrated = false;
  for (const legacyKey of legacyKeys) {
    const legacyScope = legacyKey.slice(prefix.length);
    const fallbackOrigin = legacyScope ? inferOriginFromLegacyScope(legacyScope) : undefined;
    const legacyThreads = parseRawThreads(storage.getItem(legacyKey), fallbackOrigin);
    for (const thread of legacyThreads) {
      if (!seenIds.has(thread.id)) {
        seenIds.add(thread.id);
        merged.push(thread);
        migrated = true;
      }
    }
  }
  if (migrated) {
    storage.setItem(repoKey, JSON.stringify(merged));
  }
  if (typeof storage.removeItem === 'function') {
    for (const legacyKey of legacyKeys) {
      storage.removeItem(legacyKey);
    }
  }
  return merged;
}

export function saveRepoReviewThreads(
  repoRoot: string,
  threads: ReviewThread[],
  storage: StorageLike = localStorage,
): void {
  saveReviewThreads(repoRoot, REPO_COMMENTS_SCOPE, threads, storage);
}

export function isThreadVisibleInView(thread: ReviewThread, view: DiffViewContext): boolean {
  const origin = thread.origin;
  if (!origin) return true;
  if (view.scopeKey && origin.scopeKey === view.scopeKey) return true;
  const originRev = thread.side === 'before' ? origin.leftRevision : origin.rightRevision;
  const viewRev = thread.side === 'before' ? view.leftRevision : view.rightRevision;
  if (originRev && viewRev && originRev === viewRev) return true;
  return false;
}

export function isThreadCodeOutdated(
  thread: ReviewThread,
  lineLookup: Map<string, { text: string }>,
): boolean {
  if (!lineLookup.has(`${thread.side}:${thread.endLine}`)) {
    return true;
  }
  if (!thread.codeLines.length) return false;
  for (let i = 0; i < thread.codeLines.length; i++) {
    const entry = lineLookup.get(`${thread.side}:${thread.startLine + i}`);
    if (!entry || entry.text !== thread.codeLines[i]) {
      return true;
    }
  }
  return false;
}

export function isThreadOutdatedInView(
  thread: ReviewThread,
  view: DiffViewContext,
  lineLookup?: Map<string, { text: string }> | null,
): boolean {
  const origin = thread.origin;
  const visible = isThreadVisibleInView(thread, view);
  if (visible) {
    if (lineLookup) {
      return isThreadCodeOutdated(thread, lineLookup);
    }
    if (origin && view.scopeKey && origin.scopeKey === view.scopeKey) {
      const originRev = thread.side === 'before' ? origin.leftRevision : origin.rightRevision;
      const viewRev = thread.side === 'before' ? view.leftRevision : view.rightRevision;
      if (originRev && viewRev && originRev !== viewRev) {
        return true;
      }
    }
    return false;
  }

  // Thread belongs to another commit/scope; if the same file's diff is loaded in the current view,
  // check whether the quoted lines were overwritten (or disappeared in PR-wide view).
  if (!lineLookup) return false;
  if (view.scopeKey.startsWith('pr:')) {
    return isThreadCodeOutdated(thread, lineLookup);
  }
  // In a single commit / commit range view, only mark outdated if the exact anchored line
  // is present in this diff and its text has changed.
  if (!thread.codeLines.length) return false;
  for (let i = 0; i < thread.codeLines.length; i++) {
    const entry = lineLookup.get(`${thread.side}:${thread.startLine + i}`);
    if (entry && entry.text !== thread.codeLines[i]) {
      return true;
    }
  }
  return false;
}

export function addThreadComment(
  threads: ReviewThread[],
  input: {
    path: string;
    side: CommentSide;
    startLine: number;
    endLine: number;
    codeLines: string[];
    codeLineKinds?: QuoteLineKind[];
    origin?: ReviewThreadOrigin;
    body: string;
  },
  now = new Date().toISOString(),
): ReviewThread[] {
  const trimmed = input.body.trim();
  if (!trimmed) return threads;

  const startLine = Math.min(input.startLine, input.endLine);
  const endLine = Math.max(input.startLine, input.endLine);
  const inputScope = input.origin?.scopeKey ?? '';
  const existing = threads.find(t =>
    t.path === input.path &&
    t.side === input.side &&
    t.startLine === startLine &&
    t.endLine === endLine &&
    (t.origin?.scopeKey ?? '') === inputScope &&
    t.status === 'open');
  if (existing) {
    return appendReplyToThread(threads, existing.id, trimmed, now);
  }

  const thread: ReviewThread = {
    id: makeId(),
    path: input.path,
    side: input.side,
    startLine,
    endLine,
    codeLines: input.codeLines,
    ...(input.codeLineKinds ? { codeLineKinds: input.codeLineKinds } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    status: 'open',
    messages: [{ id: makeId(), body: trimmed, createdAt: now, pending: true }],
    createdAt: now,
    updatedAt: now,
  };
  return [...threads, thread];
}

export function appendReplyToThread(
  threads: ReviewThread[],
  threadId: string,
  body: string,
  now = new Date().toISOString(),
): ReviewThread[] {
  const trimmed = body.trim();
  if (!trimmed) return threads;
  return threads.map(thread =>
    thread.id === threadId
      ? {
        ...thread,
        status: 'open',
        messages: [...thread.messages, { id: makeId(), body: trimmed, createdAt: now, pending: true }],
        updatedAt: now,
      }
      : thread);
}

export function editMessageInThread(
  threads: ReviewThread[],
  threadId: string,
  messageId: string,
  body: string,
  now = new Date().toISOString(),
): ReviewThread[] {
  const trimmed = body.trim();
  if (!trimmed) return threads;
  return threads.map(thread => {
    if (thread.id !== threadId) return thread;
    let changed = false;
    const messages = thread.messages.map(message => {
      if (message.id !== messageId || !message.pending) return message;
      changed = true;
      return { ...message, body: trimmed };
    });
    return changed ? { ...thread, messages, updatedAt: now } : thread;
  });
}

export function setThreadStatus(
  threads: ReviewThread[],
  threadId: string,
  status: 'open' | 'closed',
  now = new Date().toISOString(),
): ReviewThread[] {
  return threads.map(thread =>
    thread.id === threadId ? { ...thread, status, updatedAt: now } : thread);
}

export function deleteThread(threads: ReviewThread[], threadId: string): ReviewThread[] {
  return threads.filter(thread => thread.id !== threadId);
}

export function deleteMessageFromThread(
  threads: ReviewThread[],
  threadId: string,
  messageId: string,
  now = new Date().toISOString(),
): ReviewThread[] {
  return threads.flatMap(thread => {
    if (thread.id !== threadId) return [thread];
    const remaining = thread.messages.filter(m => m.id !== messageId);
    if (!remaining.length) return [];
    return [{ ...thread, messages: remaining, updatedAt: now }];
  });
}

export function isPendingThread(thread: ReviewThread): boolean {
  return thread.status === 'open' && thread.messages.some(message => message.pending);
}

function isBulkClosable(thread: ReviewThread): boolean {
  return thread.status === 'open' && !isPendingThread(thread);
}

export function countBulkClosableThreads(threads: ReviewThread[]): number {
  return threads.filter(isBulkClosable).length;
}

export function countBulkDeletableThreads(threads: ReviewThread[]): number {
  return threads.filter(thread => !isPendingThread(thread)).length;
}

export function closeAllExceptPending(threads: ReviewThread[], now = new Date().toISOString()): ReviewThread[] {
  return threads.map(thread =>
    isBulkClosable(thread) ? { ...thread, status: 'closed', updatedAt: now } : thread);
}

export function deleteAllExceptPending(threads: ReviewThread[]): ReviewThread[] {
  return threads.filter(isPendingThread);
}

export function submitPendingComments(threads: ReviewThread[], now = new Date().toISOString()): ReviewThread[] {
  return threads.map(thread => {
    if (!isPendingThread(thread)) return thread;
    return {
      ...thread,
      messages: thread.messages.map(m => (m.pending ? { ...m, pending: false } : m)),
      updatedAt: now,
    };
  });
}

export function countPendingMessages(threads: ReviewThread[]): number {
  let count = 0;
  for (const thread of threads) {
    if (thread.status !== 'open') continue;
    for (const message of thread.messages) {
      if (message.pending) count++;
    }
  }
  return count;
}

function codeFenceLanguage(path: string): string {
  const ext = path.split('.').at(-1)?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    kt: 'kotlin',
    kts: 'kotlin',
    java: 'java',
    ts: 'ts',
    tsx: 'tsx',
    js: 'js',
    jsx: 'jsx',
    json: 'json',
    xml: 'xml',
    yaml: 'yaml',
    yml: 'yaml',
    css: 'css',
    html: 'html',
    sh: 'sh',
    md: 'md',
    gradle: 'groovy',
  };
  return map[ext] ?? '';
}

export interface PendingReviewGroup {
  thread: ReviewThread;
  messages: CommentMessage[];
}

export function collectPendingReviewGroups(threads: ReviewThread[]): PendingReviewGroup[] {
  return threads
    .filter(isPendingThread)
    .map(thread => ({
      thread,
      messages: thread.messages.filter(message => message.pending),
    }))
    .sort((a, b) =>
      a.thread.path.localeCompare(b.thread.path) ||
      a.thread.startLine - b.thread.startLine ||
      a.thread.endLine - b.thread.endLine ||
      a.thread.side.localeCompare(b.thread.side) ||
      a.thread.createdAt.localeCompare(b.thread.createdAt));
}

export function formatReviewForAI(
  threads: ReviewThread[],
  options: {
    decision: ReviewDecision;
    summary?: string;
    scopeLabel?: string;
    outdatedThreadIds?: ReadonlySet<string>;
  },
): string {
  const pendingThreads = collectPendingReviewGroups(threads);

  const decisionLabel = options.decision === 'request_changes' ? 'Request changes' : 'Comment';
  const summary = options.summary?.trim() ?? '';
  const sections: string[] = [`## Review: ${decisionLabel}`];

  const distinctOriginLabels = [
    ...new Set(
      pendingThreads
        .map(({ thread }) => thread.origin?.label)
        .filter((label): label is string => Boolean(label)),
    ),
  ];
  const effectiveScopeLabel = distinctOriginLabels.length > 1
    ? `複数コミット (${distinctOriginLabels.map(label => `\`${label}\``).join(', ')})`
    : options.scopeLabel || (distinctOriginLabels[0] ? `\`${distinctOriginLabels[0]}\`` : '');

  if (effectiveScopeLabel) {
    sections.push('', `対象: ${effectiveScopeLabel}`);
  }
  if (summary) {
    sections.push('', summary);
  }

  if (pendingThreads.length) {
    sections.push('', '---');
    for (const { thread, messages } of pendingThreads) {
      const sideLabel = thread.side === 'before' ? '変更前' : '変更後';
      const range = formatLineRange(thread.startLine, thread.endLine);
      const lang = codeFenceLanguage(thread.path);
      const metaParts = [sideLabel];
      if (thread.origin?.label) {
        metaParts.push(`\`${thread.origin.label}\``);
      }
      if (options.outdatedThreadIds?.has(thread.id)) {
        metaParts.push('Outdated');
      }
      sections.push('', `### \`${thread.path}\` ${range} (${metaParts.join(' · ')})`);
      if (thread.codeLines.some(line => line.trim())) {
        sections.push('```' + lang, ...thread.codeLines, '```');
      }
      for (const message of messages) {
        const lines = message.body.split(/\r?\n/);
        sections.push(`- ${lines[0]}`);
        for (const continuation of lines.slice(1)) {
          sections.push(`  ${continuation}`);
        }
      }
    }
  }

  return sections.join('\n') + '\n';
}
