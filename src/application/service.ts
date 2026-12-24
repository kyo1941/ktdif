import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { classifyReferenceAccess } from './access.ts';
import type { ReferenceAccess } from './access.ts';
import {
  buildClassDiagram,
  normalizeDiagramRevision,
} from './diagrams.ts';
import type {
  ClassDiagram,
  DiagramFileInput,
  DiagramKind,
  DiagramSide,
} from './diagrams.ts';
import { decodeText, extractTypeScopes, oneSided, parseHunks, textLines } from './diff.ts';
import type { ScopeSpan } from './diff.ts';
import { requirePath, requirePosition, requireRevision, ReviewError } from './review.ts';
import type { Position, Revision, Target } from './review.ts';

export type Change = {
  status: string;
  before: string | null;
  after: string | null;
  additions: number | null;
  deletions: number | null;
  diffHash?: string;
};
export type CommitDecoration = {
  name: string;
  kind: 'head' | 'local' | 'remote' | 'tag';
  head?: boolean;
};

export type CommitEntry = {
  revision: string;
  parents: string[];
  author: string;
  date: string;
  subject: string;
  refs?: CommitDecoration[];
};

export type GitRef = { id: string; name: string; kind: 'local' | 'remote' | 'tag' | 'pull'; current?: boolean };

export type Commit = CommitEntry & { parent: string | null; files: Change[] };

export type RepoDefaults = { currentRef: string | null; defaultBase: string | null };

export type Comparison = {
  base: { ref: string; revision: string };
  head: { ref: string; revision: string };
  mergeBase: string;
  suggestedBase?: string | null;
  commits: CommitEntry[];
  moreCommits: boolean;
  files: Change[];
};

export type CommitRange = {
  from: CommitEntry;
  to: CommitEntry;
  parent: string | null;
  commits: CommitEntry[];
  moreCommits: boolean;
  files: Change[];
  direct?: boolean;
};

export interface RepositoryPort {
  open(root: string): Promise<string>;
  defaults(root: string): Promise<RepoDefaults>;
  refs(root: string): Promise<GitRef[]>;
  fingerprint?(root: string): Promise<string>;
  commits(root: string, offset: number, ref?: string): Promise<{ entries: CommitEntry[]; more: boolean }>;
  commit(root: string, ref: string): Promise<Commit>;
  commitRange?(root: string, from: string, to: string): Promise<CommitRange>;
  compare(root: string, base: string, head: string): Promise<Comparison>;
  blob(root: string, revision: string, path: string): Promise<Buffer>;
  diff(root: string, parent: string, before: string, commit: string, after: string): Promise<string>;
}

export type PullRequestStackEntry = { number: number; position: number; size: number };

export type PullRequest = {
  number: number;
  title: string;
  url: string;
  author: string;
  headBranch: string;
  baseBranch: string;
  headRevision: string;
  fromFork: boolean;
  draft: boolean;
  updatedAt: string;
  stack: PullRequestStackEntry | null;
};

export type PullRequestRefs = { baseRef: string; headRef: string };

export interface PullRequestPort {
  list(root: string): Promise<PullRequest[]>;
  open(root: string, number: number, options: { latest: boolean }): Promise<PullRequestRefs>;
  description(root: string, number: number): Promise<{ html: string }>;
}

export type LspExpiry = {
  kind: 'lsp-expired';
  message: string;
  server: string;
  updateCommand: string;
  cause: { kind: 'pinned' } | { kind: 'update-failed'; detail: string };
};
export type AnalysisFailure = LspExpiry | { kind: 'other'; message: string };

export type AnalysisProgress =
  | { status: 'idle' }
  | { status: 'queued'; detail: string; step: number; totalSteps: number }
  | { status: 'preparing'; detail: string; step: number; totalSteps: number; stage: string }
  | { status: 'updating'; detail: string }
  | { status: 'ready'; step: number; totalSteps: number }
  | { status: 'error'; failure: AnalysisFailure };

export type AnalysisState = { revision: string } & AnalysisProgress;

export type NavigateMode =
  | 'auto'
  | 'hierarchy'
  | 'definition'
  | 'references'
  | 'implementations'
  | 'supertypes'
  | 'typeDefinition';
export type NavigationKind = 'definition' | 'references' | 'implementations' | 'supertypes' | 'typeDefinition';

export type ResolvedTarget = Target & { preview: string; access?: ReferenceAccess };

export type NavigationResult = {
  kind: NavigationKind;
  targets: ResolvedTarget[];
  initialFile?: { revision: string; path: string; text: string | null };
};

export type HoverInfo = {
  signature: string;
  docs?: string;
};

export type Occurrence = { line: number; start: number; end: number };

export type HoverTypeResult = {
  hover: HoverInfo | null;
  target?: Target;
};

export type WorkspaceSymbolTarget = Target & {
  name: string;
  containerName?: string;
  kind: number;
};

export type LspDocumentSymbol = {
  name: string;
  detail?: string;
  kind: number;
  range: { start: Position; end: Position };
  selectionRange: { start: Position; end: Position };
  children: LspDocumentSymbol[];
};

export type LspTypeNode = {
  name: string;
  detail?: string;
  kind: number;
  revision: string;
  path: string;
  line: number;
  character: number;
};

export interface DefinitionPort {
  find(root: string, source: Revision, position: Position, text: string, signal?: AbortSignal): Promise<Target[]>;
  references?(root: string, source: Revision, position: Position, text: string, signal?: AbortSignal): Promise<Target[]>;
  implementations?(root: string, source: Revision, position: Position, text: string, signal?: AbortSignal): Promise<Target[]>;
  supertypes?(root: string, source: Revision, position: Position, text: string, signal?: AbortSignal): Promise<Target[]>;
  typeDefinition?(root: string, source: Revision, position: Position, text: string, signal?: AbortSignal): Promise<Target[]>;
  hover?(root: string, source: Revision, position: Position, text: string, signal?: AbortSignal): Promise<HoverInfo | null>;
  variableOccurrences?(root: string, source: Revision, position: Position, text: string, signal?: AbortSignal): Promise<Occurrence[] | null>;
  workspaceSymbols?(root: string, revision: string, query: string, signal?: AbortSignal): Promise<WorkspaceSymbolTarget[]>;
  documentSymbols?(root: string, source: Revision, text: string, signal?: AbortSignal): Promise<LspDocumentSymbol[]>;
  typeHierarchyGraph?(
    root: string,
    source: Revision,
    position: Position,
    text: string,
    signal?: AbortSignal,
  ): Promise<{ item: LspTypeNode | null; supertypes: LspTypeNode[]; subtypes: LspTypeNode[] }>;
  warm?(root: string, revisions: string[], filesByRevision?: Record<string, string[]>, retry?: boolean): void;
  status?(root: string, revisions: string[]): AnalysisState[];
  cancelWarm?(root?: string): void;
  worktreeRoot?(root: string, revision: string): string | null;
  touch?(): void;
}

export function looksLikeKotlinDeclaration(line: string, character: number): boolean {
  const before = line.slice(0, character);
  return /(?:^|[\s(,])(?:val|var|class|interface|object|typealias)\s+$/.test(before)
    || /(?:^|\s)fun\s+(?:<[^>()]+>\s+)?(?:[^()=:{}]+\.)?$/.test(before);
}

const kotlinDeclInLineRegex =
  /(?:^|[\s(,])(?:(?:val|var|class|interface|object|typealias)\s+|fun\s+(?:<[^>()]+>\s+)?(?:[^()=:{}]+\.)?)(`[^`]+`|[\p{L}_][\p{L}\p{N}_]*)/gu;

export function extractKotlinDeclarations(
  lines: ReadonlyArray<string>,
  targetLines?: ReadonlySet<number>,
  limit = 4,
): Position[] {
  const results: Position[] = [];
  const seen = new Set<string>();
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    if (targetLines && !targetLines.has(lineIdx)) continue;
    const raw = lines[lineIdx];
    const trimmed = raw.trimStart();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
    // Strip trailing line comment so comments don't yield false declarations.
    const commentIdx = raw.indexOf('//');
    const code = commentIdx >= 0 ? raw.slice(0, commentIdx) : raw;
    kotlinDeclInLineRegex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = kotlinDeclInLineRegex.exec(code)) !== null) {
      const ident = match[1];
      const character = match.index + match[0].length - ident.length;
      if (!looksLikeKotlinDeclaration(code, character)) continue;
      const key = `${lineIdx}:${character}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({ line: lineIdx, character });
      if (results.length >= limit) return results;
    }
  }
  return results;
}

type CachedFile = {
  text: string | null;
  lines: string[] | null;
  bytes: number;
};

const MAX_CACHED_FILES = 300;
const MAX_CACHED_BYTES = 16 * 1024 * 1024;
const MAX_CACHED_NAV = 200;
const MAX_CACHED_DIAGRAMS = 40;
const MAX_PREFETCH_TARGETS = 12;
const PREFETCH_GAP_MS = 120;

type PrefetchItem = {
  root: string;
  revision: string;
  path: string;
  position: Position;
  aliasPositions?: Position[];
  priority: 'hover' | 'definition' | 'batch';
};

type InFlightPrefetch = {
  keys: Set<string>;
  item: PrefetchItem;
  controller: AbortController;
  promise: Promise<{ kind: NavigationKind; targets: ResolvedTarget[] } | null>;
};

export function review(repository: RepositoryPort, definitions: DefinitionPort, pullRequests?: PullRequestPort) {
  function requirePullRequests(): PullRequestPort {
    if (!pullRequests) throw new ReviewError('Pull requests are unavailable.', 501);
    return pullRequests;
  }

  const blobCache = new Map<string, CachedFile>();
  const inFlightBlobs = new Map<string, Promise<CachedFile>>();
  const navCache = new Map<string, { kind: NavigationKind; targets: ResolvedTarget[] }>();
  const diagramCache = new Map<string, ClassDiagram>();
  let cachedBytes = 0;

  function diagramCacheSet(key: string, value: ClassDiagram) {
    diagramCache.delete(key);
    diagramCache.set(key, value);
    if (diagramCache.size > MAX_CACHED_DIAGRAMS) {
      const oldest = diagramCache.keys().next().value;
      if (oldest !== undefined) diagramCache.delete(oldest);
    }
  }

  let diagramsInProgress = 0;
  let readerRequests = 0;
  let readerServed = Promise.withResolvers<void>();

  async function servingReader<T>(request: () => Promise<T>): Promise<T> {
    if (readerRequests++ === 0) readerServed = Promise.withResolvers<void>();
    try {
      return await request();
    } finally {
      if (--readerRequests === 0) readerServed.resolve();
    }
  }

  async function waitForReader(): Promise<void> {
    while (readerRequests > 0) await readerServed.promise;
  }

  let prefetchQueue: PrefetchItem[] = [];
  let inFlightPrefetch: InFlightPrefetch | null = null;
  let prefetchTimer: ReturnType<typeof setTimeout> | null = null;
  let prefetchGeneration = 0;

  function makeNavKey(root: string, revision: string, path: string, position: Position, mode: NavigateMode): string {
    return `${root}\0${revision}\0${path}\0${position.line}:${position.character}\0${mode}`;
  }

  function navCacheSet(key: string, value: { kind: NavigationKind; targets: ResolvedTarget[] }) {
    navCache.delete(key);
    navCache.set(key, value);
    if (navCache.size > MAX_CACHED_NAV) {
      const oldest = navCache.keys().next().value;
      if (oldest !== undefined) navCache.delete(oldest);
    }
  }

  function clearPrefetchTimer() {
    if (prefetchTimer !== null) {
      clearTimeout(prefetchTimer);
      prefetchTimer = null;
    }
  }

  function scheduleNextPrefetch(delayMs = PREFETCH_GAP_MS) {
    if (inFlightPrefetch || !prefetchQueue.length || prefetchTimer !== null) return;
    prefetchTimer = setTimeout(() => {
      prefetchTimer = null;
      void runNextPrefetch();
    }, delayMs);
    prefetchTimer.unref();
  }

  function cancelInFlightPrefetch(requeueBatch = false) {
    clearPrefetchTimer();
    const current = inFlightPrefetch;
    if (!current) return;
    inFlightPrefetch = null;
    if (requeueBatch && current.item.priority === 'batch') {
      prefetchQueue.unshift(current.item);
    }
    current.controller.abort();
  }

  function isRevisionReady(root: string, revision: string): boolean {
    if (!definitions.status) return true;
    const states = definitions.status(root, [revision]);
    return states[0]?.status === 'ready';
  }

  function collectPrefetchKeys(item: PrefetchItem): Set<string> {
    const keys = new Set<string>();
    const positions = [item.position, ...(item.aliasPositions ?? [])];
    for (const pos of positions) {
      keys.add(makeNavKey(item.root, item.revision, item.path, pos, 'auto'));
      keys.add(makeNavKey(item.root, item.revision, item.path, pos, 'references'));
    }
    return keys;
  }

  async function runNextPrefetch() {
    if (inFlightPrefetch || !definitions.references) return;
    if (diagramsInProgress > 0 && prefetchQueue[0]?.priority === 'batch') return;
    while (prefetchQueue.length) {
      const item = prefetchQueue.shift()!;
      const keys = collectPrefetchKeys(item);
      if ([...keys].every(key => navCache.has(key))) continue;
      if (!isRevisionReady(item.root, item.revision)) continue;

      const controller = new AbortController();
      const source: Revision = { revision: item.revision, path: item.path };
      const trace = Boolean(process.env.KTDIF_LSP_TRACE);
      const t0 = trace ? performance.now() : 0;

      const promise = (async (): Promise<{ kind: NavigationKind; targets: ResolvedTarget[] } | null> => {
        try {
          const { text } = await readRevisionFile(item.root, item.revision, item.path);
          if (text === null || controller.signal.aborted) return null;
          const rawRefs = await definitions.references!(item.root, source, item.position, text, controller.signal);
          if (controller.signal.aborted) return null;
          const filtered = rawRefs.filter(target => !isSameSymbolLocation(target, source, item.position));
          const refs = sortTargets(await verifyTargets(item.root, item.revision, filtered, true));
          if (controller.signal.aborted) return null;
          const entry = { kind: 'references' as const, targets: refs };
          for (const key of keys) navCacheSet(key, entry);
          if (trace) {
            const ms = Math.round(performance.now() - t0);
            console.log(
              `[ktdif:prefetch] priority=${item.priority} ${item.path}:${item.position.line + 1}:${item.position.character + 1} ` +
              `total=${ms}ms targets=${refs.length}`,
            );
          }
          return entry;
        } catch {
          return null;
        }
      })();

      const active: InFlightPrefetch = { keys, item, controller, promise };
      inFlightPrefetch = active;
      await promise;
      if (inFlightPrefetch === active) {
        inFlightPrefetch = null;
      }
      if (prefetchQueue.length) {
        scheduleNextPrefetch(PREFETCH_GAP_MS);
      }
      return;
    }
  }

  function enqueuePriorityPrefetch(
    root: string,
    source: Revision,
    position: Position,
    priority: 'hover' | 'definition',
    aliasPositions?: Position[],
  ) {
    if (!definitions.references || !isRevisionReady(root, source.revision)) return;
    const item: PrefetchItem = {
      root,
      revision: source.revision,
      path: source.path,
      position,
      aliasPositions,
      priority,
    };
    const keys = collectPrefetchKeys(item);
    if ([...keys].every(key => navCache.has(key))) return;
    if (inFlightPrefetch && [...keys].some(key => inFlightPrefetch!.keys.has(key))) return;
    if (inFlightPrefetch?.item.priority === 'batch') {
      cancelInFlightPrefetch(true);
    }
    prefetchQueue = prefetchQueue.filter(q => {
      const qKey = makeNavKey(q.root, q.revision, q.path, q.position, 'auto');
      return !keys.has(qKey);
    });
    prefetchQueue.unshift(item);
    clearPrefetchTimer();
    void runNextPrefetch();
  }

  async function prefetchDefinitionTarget(root: string, target: ResolvedTarget) {
    if (!definitions.references || !isRevisionReady(root, target.revision)) return;
    if (!target.path.endsWith('.kt') && !target.path.endsWith('.kts')) return;
    let position: Position = { line: target.line, character: target.character };
    const aliases: Position[] = [];
    try {
      const { lines } = await readRevisionFile(root, target.revision, target.path);
      const lineText = lines?.[target.line];
      if (lineText && !looksLikeKotlinDeclaration(lineText, target.character)) {
        const decl = extractKotlinDeclarations([lineText], undefined, 1)[0];
        if (decl && decl.character !== target.character) {
          aliases.push(position);
          position = { line: target.line, character: decl.character };
        }
      }
    } catch {
      // Keep original target position if file lookup fails.
    }
    enqueuePriorityPrefetch(
      root,
      { revision: target.revision, path: target.path },
      position,
      'definition',
      aliases.length ? aliases : undefined,
    );
  }

  async function prefetch(
    root: string,
    revision: string,
    files: ReadonlyArray<{ before: string | null; after: string }>,
    baseRevision?: string | null,
  ): Promise<{ queued: number }> {
    if (!definitions.references) return { queued: 0 };
    const validRev = requireRevision(revision);
    const validBase = baseRevision ? requireRevision(baseRevision) : null;
    if (!isRevisionReady(root, validRev)) return { queued: 0 };

    const gen = ++prefetchGeneration;
    const candidates: PrefetchItem[] = [];
    const seenKeys = new Set<string>();

    for (const change of files) {
      if (candidates.length >= MAX_PREFETCH_TARGETS) break;
      if (!change.after.endsWith('.kt') && !change.after.endsWith('.kts')) continue;
      let validAfter: string;
      try {
        validAfter = requirePath(change.after);
      } catch {
        continue;
      }
      try {
        const { lines } = await readRevisionFile(root, validRev, validAfter);
        if (gen !== prefetchGeneration) return { queued: 0 };
        if (!lines?.length) continue;

        let changedLines: Set<number> | undefined;
        if (validBase && change.before) {
          try {
            const validBefore = requirePath(change.before);
            const rawDiff = await repository.diff(root, validBase, validBefore, validRev, validAfter);
            if (gen !== prefetchGeneration) return { queued: 0 };
            const hunks = parseHunks(rawDiff);
            const added = new Set<number>();
            for (const hunk of hunks) {
              for (const row of hunk.rows) {
                if (row.right?.kind === 'addition') {
                  added.add(row.right.number - 1);
                }
              }
            }
            if (added.size > 0) changedLines = added;
          } catch {
            // Fall back to top declarations in the file if diff lookup fails.
          }
        }

        const remaining = MAX_PREFETCH_TARGETS - candidates.length;
        const perFileLimit = Math.min(3, remaining);
        let decls = extractKotlinDeclarations(lines, changedLines, perFileLimit);
        // If edits happened only inside function bodies, prefetch the top declarations of the file.
        if (!decls.length && changedLines) {
          decls = extractKotlinDeclarations(lines, undefined, Math.min(2, remaining));
        }

        for (const position of decls) {
          const autoKey = makeNavKey(root, validRev, validAfter, position, 'auto');
          if (navCache.has(autoKey) || seenKeys.has(autoKey)) continue;
          seenKeys.add(autoKey);
          candidates.push({
            root,
            revision: validRev,
            path: validAfter,
            position,
            priority: 'batch',
          });
          if (candidates.length >= MAX_PREFETCH_TARGETS) break;
        }
      } catch {
        // Ignore unreadable files during best-effort prefetch.
      }
    }

    if (gen !== prefetchGeneration || !candidates.length) return { queued: 0 };

    // Replace older batch items while preserving any high-priority hover/definition prefetch.
    const priorityItems = prefetchQueue.filter(item => item.priority !== 'batch');
    if (inFlightPrefetch && inFlightPrefetch.item.priority === 'batch' && inFlightPrefetch.item.revision !== validRev) {
      cancelInFlightPrefetch(false);
    }
    prefetchQueue = [...priorityItems, ...candidates];
    scheduleNextPrefetch(150);
    return { queued: candidates.length };
  }

  function cacheSet(key: string, entry: CachedFile) {
    const existing = blobCache.get(key);
    if (existing) {
      cachedBytes -= existing.bytes;
      blobCache.delete(key);
    }
    if (entry.bytes > MAX_CACHED_BYTES / 2) return;
    blobCache.set(key, entry);
    cachedBytes += entry.bytes;
    while (blobCache.size > MAX_CACHED_FILES || cachedBytes > MAX_CACHED_BYTES) {
      const oldest = blobCache.keys().next().value;
      if (oldest === undefined) break;
      const evicted = blobCache.get(oldest)!;
      blobCache.delete(oldest);
      cachedBytes -= evicted.bytes;
    }
  }

  async function readRevisionFile(root: string, revision: string, path: string): Promise<CachedFile> {
    const validRev = requireRevision(revision);
    const validPath = requirePath(path);
    const key = `${root}\0${validRev}\0${validPath}`;

    const hit = blobCache.get(key);
    if (hit) {
      blobCache.delete(key);
      blobCache.set(key, hit);
      return hit;
    }

    const pending = inFlightBlobs.get(key);
    if (pending) return pending;

    const load = (async (): Promise<CachedFile> => {
      let buffer: Buffer | null = null;
      const wt = definitions.worktreeRoot?.(root, validRev);
      if (wt) {
        const fullPath = resolve(wt, validPath);
        const rel = relative(wt, fullPath);
        if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
          buffer = await readFile(fullPath).catch(() => null);
        }
      }
      if (buffer === null) {
        buffer = await repository.blob(root, validRev, validPath);
      }
      const text = decodeText(buffer);
      const entry: CachedFile = {
        text,
        lines: text === null ? null : textLines(text),
        bytes: buffer.length,
      };
      cacheSet(key, entry);
      return entry;
    })();

    inFlightBlobs.set(key, load);
    try {
      return await load;
    } finally {
      inFlightBlobs.delete(key);
    }
  }

  async function file(root: string, source: Revision) {
    const { text } = await readRevisionFile(root, source.revision, source.path);
    return { ...source, text };
  }

  async function fileDiff(root: string, oldSource: Revision | null, newSource: Revision | null) {
    if (!oldSource && !newSource) throw new ReviewError('Specify at least one file revision.');
    const validatedOld = oldSource ? { revision: requireRevision(oldSource.revision), path: requirePath(oldSource.path) } : null;
    const validatedNew = newSource ? { revision: requireRevision(newSource.revision), path: requirePath(newSource.path) } : null;
    const [left, right] = await Promise.all([
      validatedOld ? file(root, validatedOld) : null,
      validatedNew ? file(root, validatedNew) : null,
    ]);
    let hunks = [];
    let scopes: { left: ScopeSpan[]; right: ScopeSpan[] } | undefined;
    const binary = left?.text === null || right?.text === null;
    if (!binary) {
      if (left && right) {
        hunks = parseHunks(await repository.diff(root, left.revision, left.path, right.revision, right.path));
      } else if (left) {
        hunks = oneSided(left.text!, 'left');
      } else if (right) {
        hunks = oneSided(right.text!, 'right');
      }
      const leftScopes = left?.text ? extractTypeScopes(left.text) : [];
      const rightScopes = right?.text ? extractTypeScopes(right.text) : [];
      if (leftScopes.length || rightScopes.length) {
        scopes = { left: leftScopes, right: rightScopes };
      }
    }
    return { left: validatedOld, right: validatedNew, binary, hunks, ...(scopes ? { scopes } : {}) };
  }

  function normalizeRevisions(revisions: string[]): string[] {
    const unique: string[] = [];
    for (const rev of revisions) {
      const valid = requireRevision(rev);
      if (!unique.includes(valid)) unique.push(valid);
      if (unique.length >= 2) break;
    }
    return unique;
  }

  function analysisStatus(root: string, revisions: string[]): AnalysisState[] {
    const unique = normalizeRevisions(revisions);
    if (!unique.length) return [];
    return definitions.status
      ? definitions.status(root, unique)
      : unique.map(revision => ({ revision, status: 'idle' }));
  }

  async function validateKotlinSource(root: string, source: Revision, input: unknown) {
    if (!source.path.endsWith('.kt') && !source.path.endsWith('.kts')) {
      throw new ReviewError('Definition navigation is available for Kotlin files.', 400, 'warning');
    }
    const position = requirePosition(input);
    const { text, lines } = await readRevisionFile(root, source.revision, source.path);
    const resolvedLines = lines ?? [];
    if (resolvedLines[position.line] === undefined || position.character >= resolvedLines[position.line].length) {
      throw new ReviewError('The selected position is outside the Kotlin file.', 400, 'warning');
    }
    return { position, text: text!, lines: resolvedLines };
  }

  async function verifyTargets(
    root: string,
    expectedRevision: string,
    candidates: Target[],
    includeAccess = false,
  ): Promise<ResolvedTarget[]> {
    const fileCache = new Map<string, Promise<string[] | null>>();
    const readLines = (path: string) => {
      let cached = fileCache.get(path);
      if (!cached) {
        cached = readRevisionFile(root, expectedRevision, path)
          .then(({ lines }) => lines)
          .catch(error => {
            if (error instanceof ReviewError) return null;
            throw error;
          });
        fileCache.set(path, cached);
      }
      return cached;
    };

    const seen = new Set<string>();
    const verified = await Promise.all(candidates.map(async target => {
      if (target.revision !== expectedRevision) return null;
      try {
        requirePosition(target);
        const key = `${target.path}:${target.line}:${target.character}`;
        if (seen.has(key)) return null;
        seen.add(key);
        const lines = await readLines(target.path);
        const line = lines?.[target.line];
        if (line === undefined || target.character > line.length) return null;
        return includeAccess
          ? { ...target, preview: line.trim(), access: classifyReferenceAccess(lines!, target.line, target.character) }
          : { ...target, preview: line.trim() };
      } catch (error) {
        if (error instanceof ReviewError) return null;
        throw error;
      }
    }));
    return verified.filter((target): target is ResolvedTarget => target !== null);
  }

  function isSameSymbolLocation(target: Target, source: Revision, position: Position): boolean {
    return target.path === source.path &&
      target.line === position.line &&
      Math.abs(target.character - position.character) <= 1;
  }

  async function definition(root: string, source: Revision, input: unknown): Promise<Target[]> {
    const { position, text } = await validateKotlinSource(root, source, input);
    const candidates = await definitions.find(root, source, position, text);
    const verified = await verifyTargets(root, source.revision, candidates);
    return verified.map(({ revision, path, line, character }) => ({ revision, path, line, character }));
  }

  async function references(root: string, source: Revision, input: unknown): Promise<ResolvedTarget[]> {
    const { position, text } = await validateKotlinSource(root, source, input);
    if (!definitions.references) return [];
    const candidates = await definitions.references(root, source, position, text);
    const filtered = candidates.filter(target => !isSameSymbolLocation(target, source, position));
    const verified = await verifyTargets(root, source.revision, filtered, true);
    return verified.sort((a, b) =>
      a.path.localeCompare(b.path) || a.line - b.line || a.character - b.character);
  }

  function sortTargets(targets: ResolvedTarget[]): ResolvedTarget[] {
    return targets.sort((a, b) =>
      a.path.localeCompare(b.path) || a.line - b.line || a.character - b.character);
  }

  function findEnclosingTypePosition(lines: string[], fromLine: number): Position | null {
    const classDecl = /\b(?:class|interface|object)\s+(`[^`]+`|[\p{L}_][\p{L}\p{N}_\p{M}]*)/u;
    let braceBalance = 0;
    for (let row = fromLine - 1; row >= 0; row--) {
      const line = lines[row];
      for (let i = line.length - 1; i >= 0; i--) {
        if (line[i] === '}') braceBalance++;
        else if (line[i] === '{') braceBalance--;
      }
      if (braceBalance < 0) {
        const match = classDecl.exec(line);
        if (match) {
          const character = match.index + match[0].length - match[1].length;
          return { line: row, character };
        }
        braceBalance = 0;
      }
    }
    return null;
  }

  function extractOverriddenMemberName(line: string, character: number): string | null {
    const token = /^(`[^`]+`|[\p{L}_][\p{L}\p{N}_\p{M}]*)/u.exec(line.slice(character))?.[1];
    if (!token) return null;
    const before = line.slice(0, character);
    if (/\boverride\b.*\b(?:fun|val|var)\s+$/.test(before) || /\b(?:fun|val|var)\s+$/.test(before)) {
      return token;
    }
    return null;
  }

  async function findMemberInTypeTarget(root: string, typeTarget: Target, memberName: string): Promise<Target | null> {
    try {
      const { text } = await file(root, typeTarget);
      if (text === null) return null;
      const lines = textLines(text);
      const escaped = memberName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const memberDecl = new RegExp(`\\b(?:fun|val|var)\\s+(?:<[^>]+>\\s+)?(${escaped})\\b`);
      // Scan inside the type body starting at typeTarget.line
      let started = false;
      let depth = 0;
      for (let row = typeTarget.line; row < lines.length; row++) {
        const line = lines[row];
        if (started && depth === 1) {
          const match = memberDecl.exec(line);
          if (match) {
            return {
              revision: typeTarget.revision,
              path: typeTarget.path,
              line: row,
              character: match.index + match[0].length - match[1].length,
            };
          }
        }
        for (const ch of line) {
          if (ch === '{') {
            depth++;
            started = true;
          } else if (ch === '}') {
            depth--;
            if (started && depth <= 0) return null;
          }
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  async function resolveSupertypes(
    root: string,
    source: Revision,
    position: Position,
    text: string,
    signal?: AbortSignal,
  ): Promise<ResolvedTarget[]> {
    if (!definitions.supertypes) return [];
    const direct = await definitions.supertypes(root, source, position, text, signal);
    const filteredDirect = direct.filter(target => !isSameSymbolLocation(target, source, position));
    if (filteredDirect.length > 0) {
      return sortTargets(await verifyTargets(root, source.revision, filteredDirect));
    }
    // Fallback for overridden methods/properties: find supertypes of the enclosing class and locate the member.
    const lines = textLines(text);
    const memberName = extractOverriddenMemberName(lines[position.line] ?? '', position.character);
    if (!memberName) return [];
    const enclosing = findEnclosingTypePosition(lines, position.line);
    if (!enclosing) return [];
    const parentTypes = await definitions.supertypes(root, source, enclosing, text, signal);
    const memberMatches = (await Promise.all(
      parentTypes.map(typeTarget => findMemberInTypeTarget(root, typeTarget, memberName)),
    )).filter((t): t is Target => t !== null);
    const candidates = memberMatches.length > 0 ? memberMatches : parentTypes;
    return sortTargets(await verifyTargets(root, source.revision, candidates));
  }

  async function resolveImplementations(
    root: string,
    source: Revision,
    position: Position,
    text: string,
    signal?: AbortSignal,
  ): Promise<ResolvedTarget[]> {
    if (!definitions.implementations) return [];
    const raw = await definitions.implementations(root, source, position, text, signal);
    const filtered = raw.filter(target => !isSameSymbolLocation(target, source, position));
    return sortTargets(await verifyTargets(root, source.revision, filtered));
  }

  function preferredInitialTarget(kind: NavigationKind, targets: ResolvedTarget[]): ResolvedTarget | null {
    if (!targets.length) return null;
    if (kind === 'references') {
      return targets.find(t => !/^import\s+/.test(t.preview)) ?? targets[0];
    }
    return targets[0];
  }

  async function finalizeNavigation(
    root: string,
    result: { kind: NavigationKind; targets: ResolvedTarget[] },
  ): Promise<NavigationResult> {
    const first = preferredInitialTarget(result.kind, result.targets);
    if (!first) return result;
    try {
      const { text } = await readRevisionFile(root, first.revision, first.path);
      return { ...result, initialFile: { revision: first.revision, path: first.path, text } };
    } catch {
      return result;
    }
  }

  async function navigate(
    root: string,
    source: Revision,
    input: unknown,
    mode: NavigateMode = 'auto',
    signal?: AbortSignal,
  ): Promise<NavigationResult> {
    const trace = Boolean(process.env.KTDIF_LSP_TRACE);
    const t0 = trace ? performance.now() : 0;
    let tValidated = t0;
    let tLsp = t0;
    let parallel = false;

    const { position, text, lines } = await validateKotlinSource(root, source, input);
    tValidated = trace ? performance.now() : 0;

    const navKey = makeNavKey(root, source.revision, source.path, position, mode);
    const cachedNav = navCache.get(navKey);
    if (cachedNav) {
      navCache.delete(navKey);
      navCache.set(navKey, cachedNav);
      const finalResult = await finalizeNavigation(root, cachedNav);
      if (finalResult.kind === 'definition' && finalResult.targets.length === 1) {
        void prefetchDefinitionTarget(root, finalResult.targets[0]);
      }
      if (trace) {
        const total = Math.round(performance.now() - t0);
        console.log(
          `[ktdif:nav] mode=${mode} kind=${finalResult.kind} total=${total}ms ` +
          `(cached=true targets=${finalResult.targets.length})`,
        );
      }
      return finalResult;
    }

    // If a background prefetch is already querying this exact symbol, join it instead of
    // duplicating work; otherwise cancel any other prefetch so user navigation runs immediately.
    if (inFlightPrefetch && inFlightPrefetch.keys.has(navKey)) {
      const joined = await inFlightPrefetch.promise;
      if (signal?.aborted) throw new ReviewError('Kotlin LSP request was cancelled.', 499);
      if (joined) {
        const finalResult = await finalizeNavigation(root, joined);
        if (trace) {
          const total = Math.round(performance.now() - t0);
          console.log(
            `[ktdif:nav] mode=${mode} kind=${finalResult.kind} total=${total}ms ` +
            `(joinedPrefetch=true targets=${finalResult.targets.length})`,
          );
        }
        return finalResult;
      }
    } else if (inFlightPrefetch) {
      cancelInFlightPrefetch(true);
    } else {
      clearPrefetchTimer();
    }

    try {
      const finish = async (result: { kind: NavigationKind; targets: ResolvedTarget[] }, cacheable = result.targets.length > 0) => {
        if (cacheable) navCacheSet(navKey, result);
        const finalResult = await finalizeNavigation(root, result);
        if (finalResult.kind === 'definition' && finalResult.targets.length === 1) {
          void prefetchDefinitionTarget(root, finalResult.targets[0]);
        }
        if (trace) {
          const now = performance.now();
          const total = Math.round(now - t0);
          const valMs = Math.round(tValidated - t0);
          const lspMs = Math.round(Math.max(0, tLsp - tValidated));
          const verifyMs = Math.round(Math.max(0, now - tLsp));
          console.log(
            `[ktdif:nav] mode=${mode} kind=${finalResult.kind} total=${total}ms ` +
            `(validate=${valMs}ms lsp=${lspMs}ms verify=${verifyMs}ms targets=${finalResult.targets.length}` +
            `${parallel ? ' parallel=true' : ''})`,
          );
        }
        return finalResult;
      };

      if (mode === 'references') {
        if (!definitions.references) return finish({ kind: 'references', targets: [] }, false);
        const candidates = await definitions.references(root, source, position, text, signal);
        tLsp = trace ? performance.now() : 0;
        const filtered = candidates.filter(target => !isSameSymbolLocation(target, source, position));
        const verified = sortTargets(await verifyTargets(root, source.revision, filtered, true));
        return finish({ kind: 'references', targets: verified });
      }
      if (mode === 'implementations') {
        const targets = await resolveImplementations(root, source, position, text, signal);
        tLsp = trace ? performance.now() : 0;
        return finish({ kind: 'implementations', targets });
      }
      if (mode === 'supertypes') {
        const targets = await resolveSupertypes(root, source, position, text, signal);
        tLsp = trace ? performance.now() : 0;
        return finish({ kind: 'supertypes', targets });
      }
      if (mode === 'hierarchy') {
        const line = lines[position.line] ?? '';
        const before = line.slice(0, position.character);
        const isOverrideMember = /\boverride\b/.test(before) && !/\babstract\b/.test(before);
        if (isOverrideMember) {
          const supers = await resolveSupertypes(root, source, position, text, signal);
          tLsp = trace ? performance.now() : 0;
          if (supers.length > 0) return finish({ kind: 'supertypes', targets: supers });
          const impls = await resolveImplementations(root, source, position, text, signal);
          if (impls.length > 0) return finish({ kind: 'implementations', targets: impls });
          return finish({ kind: 'supertypes', targets: [] }, false);
        }
        const impls = await resolveImplementations(root, source, position, text, signal);
        tLsp = trace ? performance.now() : 0;
        if (impls.length > 0) return finish({ kind: 'implementations', targets: impls });
        const supers = await resolveSupertypes(root, source, position, text, signal);
        if (supers.length > 0) return finish({ kind: 'supertypes', targets: supers });
        return finish({ kind: 'implementations', targets: [] }, false);
      }
      if (mode === 'typeDefinition') {
        if (!definitions.typeDefinition) return finish({ kind: 'typeDefinition', targets: [] }, false);
        const raw = await definitions.typeDefinition(root, source, position, text, signal);
        tLsp = trace ? performance.now() : 0;
        return finish({ kind: 'typeDefinition', targets: sortTargets(await verifyTargets(root, source.revision, raw)) });
      }

      if (mode === 'definition') {
        const rawDefs = await definitions.find(root, source, position, text, signal);
        tLsp = trace ? performance.now() : 0;
        const defs = await verifyTargets(root, source.revision, rawDefs);
        return finish({ kind: 'definition', targets: defs });
      }

      // In auto mode, if the cursor is on a Kotlin declaration (fun/val/var/class/etc.),
      // fire definition and references in parallel to avoid two serial LSP roundtrips.
      const line = lines[position.line] ?? '';
      const speculativeRefs = Boolean(definitions.references) && looksLikeKotlinDeclaration(line, position.character);
      parallel = speculativeRefs;
      const refsController = speculativeRefs ? new AbortController() : null;
      const refsSignal = refsController
        ? (signal ? AbortSignal.any([signal, refsController.signal]) : refsController.signal)
        : signal;
      const refsPromise = speculativeRefs
        ? definitions.references!(root, source, position, text, refsSignal).catch(() => null)
        : null;

      const rawDefs = await definitions.find(root, source, position, text, signal);
      const sameRevDefs = rawDefs.filter(target => target.revision === source.revision);
      const clickedDefinition = sameRevDefs.length > 0 && sameRevDefs.every(target => isSameSymbolLocation(target, source, position));
      if ((clickedDefinition || sameRevDefs.length === 0) && definitions.references) {
        const rawRefs = refsPromise
          ? ((await refsPromise) ?? await definitions.references(root, source, position, text, signal))
          : await definitions.references(root, source, position, text, signal);
        tLsp = trace ? performance.now() : 0;
        const filtered = rawRefs.filter(target => !isSameSymbolLocation(target, source, position));
        const refs = sortTargets(await verifyTargets(root, source.revision, filtered, true));
        if (refs.length > 0 || clickedDefinition) {
          return finish({ kind: 'references', targets: refs }, refs.length > 0 || clickedDefinition);
        }
      } else {
        refsController?.abort();
      }
      tLsp = trace ? performance.now() : 0;
      const defs = await verifyTargets(root, source.revision, rawDefs);
      return finish({ kind: 'definition', targets: defs });
    } finally {
      if (prefetchQueue.length) scheduleNextPrefetch(300);
    }
  }

  async function hover(root: string, source: Revision, input: unknown, signal?: AbortSignal): Promise<HoverInfo | null> {
    if (!definitions.hover) return null;
    const { position, text, lines } = await validateKotlinSource(root, source, input);
    const hoverKey = makeNavKey(root, source.revision, source.path, position, 'auto');
    if (inFlightPrefetch && inFlightPrefetch.item.priority === 'batch' && !inFlightPrefetch.keys.has(hoverKey)) {
      cancelInFlightPrefetch(true);
    }
    try {
      const info = await definitions.hover(root, source, position, text, signal);
      if (info && !signal?.aborted && looksLikeKotlinDeclaration(lines[position.line] ?? '', position.character)) {
        enqueuePriorityPrefetch(root, source, position, 'hover');
      }
      return info;
    } finally {
      if (prefetchQueue.length) scheduleNextPrefetch(200);
    }
  }

  async function variableOccurrences(root: string, source: Revision, input: unknown, signal?: AbortSignal): Promise<Occurrence[] | null> {
    if (!definitions.variableOccurrences) return null;
    const { position, text } = await validateKotlinSource(root, source, input);
    return definitions.variableOccurrences(root, source, position, text, signal);
  }

  function escapeRegex(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function identifierAt(lineText: string, character: number): string | null {
    const start = Math.max(0, Math.min(character, lineText.length));
    const tail = /^(`[^`]+`|[\p{L}_][\p{L}\p{N}_]*)/u.exec(lineText.slice(start));
    if (tail) return tail[1].replace(/^`|`$/g, '');
    const decl = /\b(?:class|interface|object|typealias)\s+(`[^`]+`|[\p{L}_][\p{L}\p{N}_]*)/u.exec(lineText);
    return decl ? decl[1].replace(/^`|`$/g, '') : null;
  }

  function findTypeTokenInDeclaration(
    lines: ReadonlyArray<string>,
    startLine: number,
    typeName: string,
    qualifier?: string,
  ): Position | null {
    const endLine = Math.min(lines.length, startLine + 35);
    const qualifiedPattern = qualifier && qualifier.includes('.')
      ? new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegex(qualifier)}(?![\\p{L}\\p{N}_])`, 'u')
      : null;
    const barePattern = new RegExp(`(?<![\\p{L}\\p{N}_])(${escapeRegex(typeName)})(?![\\p{L}\\p{N}_])`, 'gu');

    const scan = (pattern: RegExp, offsetInMatch: number): Position | null => {
      for (let line = startLine; line < endLine; line++) {
        const raw = lines[line] ?? '';
        const commentIdx = raw.indexOf('//');
        const code = commentIdx >= 0 ? raw.slice(0, commentIdx) : raw;
        pattern.lastIndex = 0;
        const match = pattern.exec(code);
        if (match) {
          return { line, character: match.index + offsetInMatch };
        }
      }
      return null;
    };

    if (qualifiedPattern) {
      const hit = scan(qualifiedPattern, qualifier!.length - typeName.length);
      if (hit) return hit;
    }
    return scan(barePattern, 0);
  }

  function findTypeDeclarationInLines(lines: ReadonlyArray<string>, typeName: string): Position | null {
    const pattern = new RegExp(
      `\\b(?:class|interface|object|typealias)\\s+(${escapeRegex(typeName)})(?![\\p{L}\\p{N}_])`,
      'u',
    );
    for (let line = 0; line < lines.length; line++) {
      const raw = lines[line] ?? '';
      const trimmed = raw.trimStart();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
      const commentIdx = raw.indexOf('//');
      const code = commentIdx >= 0 ? raw.slice(0, commentIdx) : raw;
      const match = pattern.exec(code);
      if (match) {
        return { line, character: match.index + match[0].length - match[1].length };
      }
    }
    return null;
  }

  async function hoverType(
    root: string,
    params: {
      revision: string;
      typeName: string;
      qualifier?: string;
      origin?: { path: string; line: number; character: number } | null;
    },
    signal?: AbortSignal,
  ): Promise<HoverTypeResult> {
    if (!definitions.hover) return { hover: null };
    const validRev = requireRevision(params.revision);
    const typeName = params.typeName.trim();
    if (!typeName || typeName.length > 120 || !/^(?:`[^`]+`|[\p{L}_][\p{L}\p{N}_]*)$/u.test(typeName)) {
      throw new ReviewError('Expected a valid Kotlin type name.');
    }
    const qualifier = params.qualifier?.trim();
    if (qualifier && (qualifier.length > 240 || !/^[\p{L}\p{N}_.`]+$/u.test(qualifier))) {
      throw new ReviewError('Expected a valid Kotlin type qualifier.');
    }
    if (!isRevisionReady(root, validRev)) return { hover: null };

    const originTarget = params.origin
      ? {
        revision: validRev,
        path: requirePath(params.origin.path),
        ...requirePosition({ line: params.origin.line, character: params.origin.character }),
      }
      : null;

    const hoverAtTarget = async (target: Target): Promise<HoverTypeResult | null> => {
      if (signal?.aborted) return null;
      const { text } = await readRevisionFile(root, target.revision, target.path).catch(() => ({ text: null, lines: null }));
      if (text === null || signal?.aborted) return null;
      const info = await definitions.hover!(
        root,
        { revision: target.revision, path: target.path },
        { line: target.line, character: target.character },
        text,
        signal,
      );
      return info ? { hover: info, target } : null;
    };

    const targetMatchesType = async (target: Target): Promise<boolean> => {
      const { lines } = await readRevisionFile(root, target.revision, target.path).catch(() => ({ text: null, lines: null }));
      const lineText = lines?.[target.line];
      if (lineText === undefined) return false;
      return identifierAt(lineText, target.character) === typeName;
    };

    let originFile: { text: string | null; lines: string[] | null } | null = null;
    if (originTarget && (originTarget.path.endsWith('.kt') || originTarget.path.endsWith('.kts'))) {
      originFile = await readRevisionFile(root, validRev, originTarget.path).catch(() => null);
    }

    if (originTarget && originFile?.text) {
      if (definitions.typeDefinition) {
        const typeDefs = await definitions.typeDefinition(
          root,
          { revision: validRev, path: originTarget.path },
          { line: originTarget.line, character: originTarget.character },
          originFile.text,
          signal,
        ).catch(() => [] as Target[]);
        for (const candidate of typeDefs) {
          if (candidate.revision !== validRev) continue;
          if (await targetMatchesType(candidate)) {
            const resolved = await hoverAtTarget(candidate);
            if (resolved) return resolved;
          }
        }
      }

      const defs = await definitions.find(
        root,
        { revision: validRev, path: originTarget.path },
        { line: originTarget.line, character: originTarget.character },
        originFile.text,
        signal,
      ).catch(() => [] as Target[]);

      const declCandidates: Target[] = [];
      const seenDecl = new Set<string>();
      for (const item of [...defs, originTarget]) {
        if (item.revision !== validRev) continue;
        const key = `${item.path}:${item.line}`;
        if (seenDecl.has(key)) continue;
        seenDecl.add(key);
        declCandidates.push(item);
      }

      for (const decl of declCandidates) {
        if (signal?.aborted) return { hover: null };
        const fileData = decl.path === originTarget.path
          ? originFile
          : await readRevisionFile(root, validRev, decl.path).catch(() => null);
        if (!fileData?.text || !fileData.lines) continue;
        const tokenPos = findTypeTokenInDeclaration(fileData.lines, decl.line, typeName, qualifier);
        if (!tokenPos) continue;

        // Resolve project target before hovering because definition lookup aborts any active hover.
        const resolvedTargets = await definitions.find(
          root,
          { revision: validRev, path: decl.path },
          tokenPos,
          fileData.text,
          signal,
        ).catch(() => [] as Target[]);
        const info = await definitions.hover(
          root,
          { revision: validRev, path: decl.path },
          tokenPos,
          fileData.text,
          signal,
        );
        if (info) {
          const matchedTarget = resolvedTargets.find(t => t.revision === validRev);
          return matchedTarget ? { hover: info, target: matchedTarget } : { hover: info };
        }
      }
    }

    if (definitions.workspaceSymbols && !signal?.aborted) {
      const TYPE_SYMBOL_KINDS = new Set([5, 10, 11, 19, 23]);
      const symbols = await definitions.workspaceSymbols(root, validRev, typeName, signal).catch(() => []);
      const qualifierParts = qualifier?.split('.').filter(Boolean) ?? [];
      const qualifierParent = qualifierParts.length > 1 ? qualifierParts.slice(0, -1).join('.') : '';
      const originDir = originTarget ? originTarget.path.slice(0, Math.max(0, originTarget.path.lastIndexOf('/'))) : '';

      const matching = symbols
        .filter(sym =>
          sym.revision === validRev &&
          TYPE_SYMBOL_KINDS.has(sym.kind) &&
          (sym.name === typeName || sym.name.endsWith('.' + typeName)))
        .map(sym => {
          let score = 0;
          if (qualifier && sym.name === qualifier) score += 50;
          if (qualifierParent && sym.containerName &&
            (sym.containerName === qualifierParent || sym.containerName.endsWith('.' + qualifierParent))) {
            score += 40;
          }
          if (originTarget && sym.path === originTarget.path) score += 20;
          if (originDir && sym.path.startsWith(originDir + '/')) score += 10;
          return { sym, score };
        })
        .sort((a, b) => b.score - a.score || a.sym.path.localeCompare(b.sym.path));

      for (const { sym } of matching.slice(0, 3)) {
        const resolved = await hoverAtTarget({
          revision: sym.revision,
          path: sym.path,
          line: sym.line,
          character: sym.character,
        });
        if (resolved) return resolved;
      }
    }

    if (originTarget && originFile?.lines && !signal?.aborted) {
      const sameFileDecl = findTypeDeclarationInLines(originFile.lines, typeName);
      if (sameFileDecl) {
        const resolved = await hoverAtTarget({
          revision: validRev,
          path: originTarget.path,
          ...sameFileDecl,
        });
        if (resolved) return resolved;
      }
    }

    return { hover: null };
  }

  async function diagram(
    root: string,
    params: {
      kind: DiagramKind;
      side: DiagramSide;
      revision: string;
      otherRevision?: string | null;
      files: ReadonlyArray<DiagramFileInput>;
    },
    signal?: AbortSignal,
  ): Promise<ClassDiagram> {
    const validRev = normalizeDiagramRevision(params.revision);
    const validOther = params.otherRevision ? normalizeDiagramRevision(params.otherRevision) : null;
    const filesKey = params.files.map(f => `${f.before ?? ''}>${f.after ?? ''}`).join('|');
    const cacheKey = `${root}\0${params.kind}\0${params.side}\0${validRev}\0${validOther ?? ''}\0${filesKey}`;
    const cached = diagramCache.get(cacheKey);
    if (cached) {
      diagramCache.delete(cacheKey);
      diagramCache.set(cacheKey, cached);
      return cached;
    }

    if (inFlightPrefetch) cancelInFlightPrefetch(true);
    else clearPrefetchTimer();

    const trace = Boolean(process.env.KTDIF_LSP_TRACE);
    const t0 = trace ? performance.now() : 0;

    diagramsInProgress++;
    try {
      const result = await buildClassDiagram({
        root,
        revision: validRev,
        otherRevision: validOther,
        side: params.side,
        files: params.files,
        repository,
        definitions,
        readFile: readRevisionFile,
        waitForReader,
        signal,
      });
      if (!signal?.aborted) {
        if (result.unansweredLookups === 0) diagramCacheSet(cacheKey, result);
        if (trace) {
          const ms = Math.round(performance.now() - t0);
          console.log(
            `[ktdif:diagram] kind=${result.kind} side=${result.side} total=${ms}ms ` +
            `(nodes=${result.nodes.length} edges=${result.edges.length})`,
          );
        }
      }
      return result;
    } finally {
      diagramsInProgress--;
      if (prefetchQueue.length) scheduleNextPrefetch(300);
    }
  }

  return {
    open: repository.open,
    defaults: repository.defaults,
    refs: repository.refs,
    async state(root: string) {
      const fingerprint = repository.fingerprint ? await repository.fingerprint(root) : '';
      return { fingerprint };
    },
    commits: repository.commits,
    commit: repository.commit,
    async commitRange(root: string, from: string, to: string): Promise<CommitRange> {
      if (!repository.commitRange) throw new ReviewError('Commit range comparison is unavailable.', 501);
      return repository.commitRange(root, from, to);
    },
    compare: repository.compare,
    pullRequests: async (root: string) => requirePullRequests().list(root),
    openPullRequest: async (root: string, number: number, options: { latest: boolean }) => requirePullRequests().open(root, number, options),
    pullRequestDescription: async (root: string, number: number) => requirePullRequests().description(root, number),
    file,
    fileDiff,
    warm(root: string, revisions: string[], filesByRevision?: Record<string, string[]>, retry = false) {
      const unique = normalizeRevisions(revisions);
      if (unique.length) definitions.warm?.(root, unique, filesByRevision, retry);
      return analysisStatus(root, unique);
    },
    analysisStatus,
    cancelWarm(root?: string) {
      prefetchGeneration++;
      prefetchQueue = prefetchQueue.filter(item => root && item.root !== root);
      if (inFlightPrefetch && (!root || inFlightPrefetch.item.root === root)) {
        cancelInFlightPrefetch(false);
      }
      definitions.cancelWarm?.(root);
    },
    prefetch,
    touch() {
      definitions.touch?.();
    },
    async diff(root: string, commitId: string, index: number) {
      const commit = await repository.commit(root, requireRevision(commitId));
      const change = commit.files[index];
      if (!change) throw new ReviewError('Changed file not found.', 404);

      const oldSource = commit.parent && change.before ? { revision: commit.parent, path: change.before } : null;
      const newSource = change.after ? { revision: commit.revision, path: change.after } : null;
      return fileDiff(root, oldSource, newSource);
    },
    definition: (...request: Parameters<typeof definition>) => servingReader(() => definition(...request)),
    references: (...request: Parameters<typeof references>) => servingReader(() => references(...request)),
    navigate: (...request: Parameters<typeof navigate>) => servingReader(() => navigate(...request)),
    hover: (...request: Parameters<typeof hover>) => servingReader(() => hover(...request)),
    variableOccurrences: (...request: Parameters<typeof variableOccurrences>) => servingReader(() => variableOccurrences(...request)),
    hoverType: (...request: Parameters<typeof hoverType>) => servingReader(() => hoverType(...request)),
    diagram,
  };
}
