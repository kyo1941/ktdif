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

export interface ReviewThread {
  id: string;
  path: string;
  side: CommentSide;
  startLine: number;
  endLine: number;
  codeLines: string[];
  codeLineKinds?: QuoteLineKind[];
  status: 'open' | 'closed';
  messages: CommentMessage[];
  createdAt: string;
  updatedAt: string;
}

const commentsPrefix = 'ktdif.comments:';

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

export function loadReviewThreads(
  repoRoot: string,
  scopeKey: string,
  storage: StorageLike = localStorage,
): ReviewThread[] {
  const key = commentsStorageKey(repoRoot, scopeKey);
  if (!key) return [];
  try {
    const raw = JSON.parse(storage.getItem(key) || '[]');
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
      return [{
        id: item.id,
        path: item.path,
        side: item.side,
        startLine: Math.min(startLine, endLine),
        endLine: Math.max(startLine, endLine),
        codeLines,
        ...(codeLineKinds ? { codeLineKinds } : {}),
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

export function addThreadComment(
  threads: ReviewThread[],
  input: {
    path: string;
    side: CommentSide;
    startLine: number;
    endLine: number;
    codeLines: string[];
    codeLineKinds?: QuoteLineKind[];
    body: string;
  },
  now = new Date().toISOString(),
): ReviewThread[] {
  const trimmed = input.body.trim();
  if (!trimmed) return threads;

  const startLine = Math.min(input.startLine, input.endLine);
  const endLine = Math.max(input.startLine, input.endLine);
  const existing = threads.find(t =>
    t.path === input.path &&
    t.side === input.side &&
    t.startLine === startLine &&
    t.endLine === endLine &&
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

export function closeAllThreads(threads: ReviewThread[], now = new Date().toISOString()): ReviewThread[] {
  return threads.map(thread =>
    thread.status === 'open' ? { ...thread, status: 'closed', updatedAt: now } : thread);
}

export function submitPendingComments(threads: ReviewThread[], now = new Date().toISOString()): ReviewThread[] {
  return threads.map(thread => {
    if (thread.status !== 'open' || !thread.messages.some(m => m.pending)) return thread;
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
    .filter(thread => thread.status === 'open')
    .map(thread => ({
      thread,
      messages: thread.messages.filter(message => message.pending),
    }))
    .filter(item => item.messages.length > 0)
    .sort((a, b) =>
      a.thread.path.localeCompare(b.thread.path) ||
      a.thread.startLine - b.thread.startLine ||
      a.thread.endLine - b.thread.endLine ||
      a.thread.side.localeCompare(b.thread.side) ||
      a.thread.createdAt.localeCompare(b.thread.createdAt));
}

export function formatReviewForAI(
  threads: ReviewThread[],
  options: { decision: ReviewDecision; summary?: string; scopeLabel?: string },
): string {
  const pendingThreads = collectPendingReviewGroups(threads);

  const decisionLabel = options.decision === 'request_changes' ? 'Request changes' : 'Comment';
  const summary = options.summary?.trim() ?? '';
  const sections: string[] = [`## Review: ${decisionLabel}`];

  if (options.scopeLabel) {
    sections.push('', `対象: ${options.scopeLabel}`);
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
      sections.push('', `### \`${thread.path}\` ${range} (${sideLabel})`);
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
