import { createHash } from 'node:crypto';
import { access, cp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type {
  AnalysisFailure,
  AnalysisProgress,
  AnalysisState,
  DefinitionPort,
  HoverInfo,
  LspDocumentSymbol,
  LspTypeNode,
  Occurrence,
  WorkspaceSymbolTarget,
} from '../application/service.ts';
import type { Position, Revision, Target } from '../application/review.ts';
import { ReviewError } from '../application/review.ts';
import { AnalysisWorktrees } from './analysis-worktrees.ts';
import { git } from './git.ts';
import { copyGeneratedInputs, KotlinIndexes, projectModelKey } from './kotlin-indexes.ts';
import type { StoredIndex } from './kotlin-indexes.ts';
import { installedServer, updateCommand, updateKotlinLsp } from './kotlin-lsp-install.ts';
import { KotlinWorkspaceServer } from './kotlin-workspace-server.ts';
import type { KotlinWorkspace } from './kotlin-workspace-server.ts';
import { LspExpiredError, LspUpdateFailedError, RpcClient } from './rpc.ts';

export type Session = {
  root: string;
  client: Pick<RpcClient, 'alive' | 'notify' | 'request'>;
  opened: Set<string>;
  workspace?: KotlinWorkspace;
  dispose(keepIndex?: boolean): Promise<void>;
};

export type SessionProgress = {
  step: number;
  totalSteps: number;
  stage: string;
  detail: string;
};

export type SessionFactory = (
  repo: string,
  commit: string,
  signal: AbortSignal,
  onProgress: (info: SessionProgress) => void,
  onImportFinished?: () => void,
) => Promise<Session>;

type SessionRole = 'primary' | 'secondary';
type SessionRetention =
  | { kind: 'active' }
  | { kind: 'standby'; since: number };

type Entry = {
  repo: string;
  revision: string;
  session: Promise<Session>;
  root?: string;
  preloadPaths: Set<string>;
  primed: boolean;
  activeHover?: AbortController;
  users: number;
  warm: boolean;
  role: SessionRole;
  retention: SessionRetention;
  controller: AbortController;
  progress: Exclude<AnalysisProgress, { status: 'idle' }>;
};
type ImportPhase = 'IN_PROGRESS' | 'FINISHED' | 'FAILED' | 'CANCELLED';
type WorkspaceImportState = { phase?: ImportPhase; folders?: { status?: string; message?: string }[] };
type LiveLaunch = { kind: 'source' } | { kind: 'fork'; source: KotlinWorkspace };
type AnalysisLaunch = LiveLaunch | { kind: 'fresh' } | { kind: 'stored' };
type LspUpdate = { progress: Extract<AnalysisProgress, { status: 'updating' }>; finished: Promise<void> };
export type LspUpdater = (report: (detail: string) => void, signal: AbortSignal) => Promise<unknown>;
type LiveComparison = { compatible: Promise<boolean>; after?: Promise<Session> };

const TOTAL_PREPARE_STEPS = 4;

function isRunning({ status }: AnalysisProgress) {
  return status === 'queued' || status === 'preparing' || status === 'updating';
}

function analysisFailure(error: unknown): AnalysisFailure {
  if (error instanceof LspExpiredError) {
    return {
      kind: 'lsp-expired',
      message: error.message,
      server: error.server,
      updateCommand,
      cause: error instanceof LspUpdateFailedError ? { kind: 'update-failed', detail: error.detail } : { kind: 'pinned' },
    };
  }
  return { kind: 'other', message: error instanceof Error ? error.message : String(error) };
}

async function executable() {
  if (process.env.KTDIF_KOTLIN_LSP) return process.env.KTDIF_KOTLIN_LSP;
  return await access(installedServer).then(() => installedServer, () => 'kotlin-lsp');
}

async function androidSdk() {
  for (const path of [join(homedir(), 'Library', 'Android', 'sdk'), join(homedir(), 'Android', 'Sdk')]) {
    if (await access(path).then(() => true, () => false)) return path;
  }
}

async function serverIdentity(command: string): Promise<string> {
  const candidates = command.includes(sep) ? [command] : (process.env.PATH ?? '').split(delimiter).map(directory => join(directory, command));
  for (const candidate of candidates) {
    const path = await realpath(candidate).catch(() => undefined);
    if (!path) continue;
    const { size, mtimeMs } = await stat(path);
    return JSON.stringify([path, size, mtimeMs]);
  }
  return command;
}

async function indexKey(repo: string, commit: string, signal: AbortSignal): Promise<string> {
  const server = createHash('sha256').update(await serverIdentity(await executable())).digest('hex').slice(0, 16);
  return `${server}-${await projectModelKey(repo, commit, signal)}`;
}

async function createSession(
  worktrees: AnalysisWorktrees,
  indexes: KotlinIndexes,
  repo: string,
  commit: string,
  signal: AbortSignal,
  onProgress: (info: SessionProgress) => void,
  onImportFinished: () => void,
  findLiveLaunch: () => Promise<LiveLaunch | undefined>,
): Promise<Session> {
  signal.throwIfAborted();
  const trace = Boolean(process.env.KTDIF_LSP_TRACE);
  const key = await indexKey(repo, commit, signal);
  const directory = await worktrees.create();
  const stored = storedIndexIn(directory);
  let restored = false;
  try {
    restored = await indexes.restore(key, stored);
  } catch (error) {
    await Promise.all(Object.values(stored).map(path => rm(path, { recursive: true, force: true, maxRetries: 3 })));
    if (trace) console.error('Stored Kotlin index could not be restored:', error);
  }
  const launch: AnalysisLaunch = restored ? { kind: 'stored' } : await findLiveLaunch() ?? { kind: 'fresh' };
  if (trace) console.log('ktdif · Kotlin analysis', commit, launch.kind);
  const open = (target: string, using: AnalysisLaunch) =>
    openSession({ worktrees, indexes, key }, target, using, repo, commit, signal, onProgress, onImportFinished);
  try {
    return await open(directory, launch);
  } catch (error) {
    if (launch.kind === 'fresh' || signal.aborted) throw error;
    if (trace) console.error('Kotlin analysis reuse could not be started:', error);
    if (launch.kind === 'stored') await indexes.forget(key);
    return open(await worktrees.create(), { kind: 'fresh' });
  }
}

function storedIndexIn(directory: string): StoredIndex {
  return { index: join(directory, 'index'), generated: join(directory, 'generated') };
}

async function openSession(
  { worktrees, indexes, key }: { worktrees: AnalysisWorktrees; indexes: KotlinIndexes; key: string },
  directory: string,
  launch: AnalysisLaunch,
  repo: string,
  commit: string,
  signal: AbortSignal,
  onProgress: (info: SessionProgress) => void,
  onImportFinished?: () => void,
): Promise<Session> {
  let currentStep = 1;
  let currentStage = 'worktree準備';
  let importSignalled = false;
  const signalImportFinished = () => {
    if (importSignalled) return;
    importSignalled = true;
    onImportFinished?.();
  };
  const emitStep = (step: number, stage: string, detail: string) => {
    if (step >= currentStep) {
      currentStep = Math.min(TOTAL_PREPARE_STEPS, step);
      currentStage = stage;
    }
    onProgress({ step: currentStep, totalSteps: TOTAL_PREPARE_STEPS, stage: currentStage, detail });
  };

  let client: RpcClient | undefined;
  let workspace: KotlinWorkspace | undefined;
  const closeClient = () => { if (!workspace) void client?.close(); };
  signal.addEventListener('abort', closeClient, { once: true });
  try {
    signal.throwIfAborted();
    const root = join(directory, 'worktree');
    const system = join(directory, 'system');
    const { index, generated } = storedIndexIn(directory);
    const clone = join(directory, 'repo');
    emitStep(1, 'worktree準備', '一時 worktree を準備中…');
    await git(directory, ['clone', '--quiet', '--shared', '--no-checkout', '--', repo, clone], signal);
    emitStep(1, 'worktree準備', '一時 worktree をチェックアウト中…');
    await git(clone, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet', '--detach', root, commit], signal);
    if (launch.kind === 'stored') await cp(generated, root, { recursive: true });
    if (launch.kind === 'fork') await copyGeneratedInputs(fileURLToPath(launch.source.uri), root, signal);
    const uri = pathToFileURL(root).href;
    const env = { ...process.env };
    env.ANDROID_HOME ||= env.ANDROID_SDK_ROOT || await androidSdk();
    delete env.IJ_LAUNCHER_DEBUG;
    delete env.JETBRAINS_LICENSE_SERVER;

    let phase: ImportPhase | undefined;
    let failure = '';
    let folderFailure = '';
    const updateImportState = (state: WorkspaceImportState | undefined) => {
      phase = state?.phase ?? phase;
      if (Array.isArray(state?.folders)) {
        const failed = state.folders.find(folder => folder.status === 'FAILED' || folder.status === 'CANCELLED');
        folderFailure = failed ? failed.message || 'Kotlin LSP could not import this commit.' : '';
      }
    };
    let lastActivity = Date.now();
    let lastDetail = 'Kotlin LSP を起動中…';
    const progress = new Set<string>();
    const command = await executable();
    signal.throwIfAborted();
    emitStep(2, 'LSP起動', lastDetail);
    const receive = (method: string, params: any) => {
      if (method === 'intellij/workspaceImportState') {
        updateImportState(params);
        if (phase === 'IN_PROGRESS') {
          lastDetail = 'Gradle プロジェクトを取り込み中…';
          emitStep(3, 'Gradle取込', lastDetail);
        } else if (phase === 'FINISHED') {
          lastDetail = 'インデックスを構築中…';
          emitStep(4, 'インデックス', lastDetail);
          signalImportFinished();
        }
      }
      if (method === 'intellij/importLog') {
        lastActivity = Date.now();
        if (params?.failed) failure = params.message || 'Gradle project import failed.';
        if (params?.succeeded) {
          failure = '';
        }
      }
      if (method === '$/progress') {
        lastActivity = Date.now();
        const value = params?.value;
        if (value?.kind === 'begin') progress.add(String(params.token));
        if (value?.kind === 'end') progress.delete(String(params.token));
        if (value?.kind === 'begin' || value?.kind === 'report') {
          const label = [value.title, value.message].filter(Boolean).join(': ');
          if (label) lastDetail = label;
          if (phase === 'FINISHED') {
            emitStep(4, 'インデックス', lastDetail);
          } else {
            emitStep(3, 'Gradle取込', lastDetail);
          }
        }
      }
      if (process.env.KTDIF_LSP_TRACE && /import|progress|logMessage/i.test(method)) {
        process.stderr.write(method + ' ' + JSON.stringify(params) + '\n');
      }
      if (method === 'workspace/configuration') return params?.items?.map(() => null) ?? [];
      if (method === 'workspace/workspaceFolders') return [{ uri, name: 'ktdif' }];
      if (method === 'workspace/applyEdit') return { applied: false };
      return null;
    };
    const initialize = (connection: RpcClient, options: Record<string, unknown>) => connection.request('initialize', {
      processId: process.pid,
      clientInfo: { name: 'ktdif' },
      rootUri: uri,
      workspaceFolders: [{ uri, name: 'ktdif' }],
      capabilities: {
        general: { positionEncodings: ['utf-16'] },
        workspace: { workspaceFolders: true, configuration: true },
        window: { workDoneProgress: true },
        textDocument: {
          definition: { linkSupport: true },
          implementation: { linkSupport: true },
          typeDefinition: { linkSupport: true },
          references: {},
          typeHierarchy: {},
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          documentHighlight: {},
          hover: { contentFormat: ['markdown', 'plaintext'] },
        },
      },
      initializationOptions: options,
    }, 120_000, signal);
    if (launch.kind === 'source' || launch.kind === 'fork') {
      const source = launch.kind === 'fork' ? launch.source : undefined;
      const server = source?.server ?? await KotlinWorkspaceServer.start(command, await worktrees.create(), env);
      workspace = await server.open(uri, source, signal, receive, initialize);
      client = workspace.client;
    } else {
      client = new RpcClient({ command, args: ['--stdio', '--system-path=' + system, '--data-sharing=none'], cwd: root, env }, receive);
      await initialize(client, { indexDir: index });
    }
    const connection = client;
    connection.notify('initialized', {});
    emitStep(3, 'Gradle取込', 'Gradle プロジェクトを取り込み中…');
    let stateRequestSupported = true;
    const waitForImport = async () => {
      const deadline = Date.now() + 600_000;
      for (;;) {
        signal.throwIfAborted();
        if (!connection.alive) throw new ReviewError('Kotlin LSP closed before the project was ready.', 503);
        if (phase === 'FAILED' || phase === 'CANCELLED') {
          throw new ReviewError(failure || 'Kotlin LSP could not import this commit.', 422);
        }
        if (phase === 'FINISHED' && progress.size === 0) {
          if (folderFailure || failure) throw new ReviewError(folderFailure || failure, 422);
          return true;
        }
        if (Date.now() >= deadline || Date.now() - lastActivity >= 180_000) {
          throw new ReviewError('Kotlin LSP did not finish preparing this commit.', 504);
        }
        if (stateRequestSupported) {
          try {
            const state = await connection.request('intellij/workspaceImportState', {}, 5_000);
            if (state?.phase !== 'FINISHED' || Date.now() - lastActivity > 3_000) {
              updateImportState(state);
              if (phase === 'FINISHED') {
                lastDetail = 'インデックスを構築中…';
                emitStep(4, 'インデックス', lastDetail);
                signalImportFinished();
              }
            }
          } catch (error) {
            if (!connection.alive) throw error;
            stateRequestSupported = false;
          }
        } else if (phase !== 'IN_PROGRESS' && progress.size === 0 && Date.now() - lastActivity > 4_000) {
          if (failure) throw new ReviewError(failure, 422);
          return false;
        }
        await delay(900, undefined, { signal });
      }
    };

    const imported = await waitForImport();
    signal.throwIfAborted();
    signal.removeEventListener('abort', closeClient);

    return {
      root,
      client: connection,
      opened: new Set(),
      workspace,
      async dispose(keepIndex) {
        const keep = keepIndex && imported;
        try {
          if (workspace) {
            await workspace.server.release(workspace, keep ? index : undefined);
          } else if (!await connection.close()) {
            return;
          }
          if (keep && await access(index).then(() => true, () => false)) await indexes.save(key, index, root);
        } finally {
          await worktrees.discard(directory);
        }
      },
    };
  } catch (error) {
    signal.removeEventListener('abort', closeClient);
    try {
      if (workspace) await workspace.server.release(workspace);
      else await client?.close();
    } finally {
      await worktrees.discard(directory);
    }
    throw error;
  }
}

type Location = { uri?: string; targetUri?: string; range?: { start: Position; end?: Position }; targetSelectionRange?: { start: Position; end?: Position } };
type TypeHierarchyItem = { name?: string; detail?: string; kind?: number; uri?: string; range?: { start: Position; end?: Position }; selectionRange?: { start: Position; end?: Position }; [key: string]: unknown };
type RawDocumentSymbol = {
  name?: string;
  detail?: string;
  kind?: number;
  range?: { start: Position; end: Position };
  selectionRange?: { start: Position; end: Position };
  location?: { uri?: string; range?: { start: Position; end: Position } };
  children?: RawDocumentSymbol[];
};

function normalizeDocumentSymbols(raw: unknown): LspDocumentSymbol[] {
  if (!Array.isArray(raw)) return [];
  const results: LspDocumentSymbol[] = [];
  for (const entry of raw as RawDocumentSymbol[]) {
    if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string') continue;
    const range = entry.range ?? entry.location?.range;
    const selectionRange = entry.selectionRange ?? range;
    if (!range?.start || !range?.end || !selectionRange?.start || !selectionRange?.end) continue;
    results.push({
      name: entry.name,
      detail: typeof entry.detail === 'string' && entry.detail ? entry.detail : undefined,
      kind: typeof entry.kind === 'number' ? entry.kind : 0,
      range: {
        start: { line: range.start.line, character: range.start.character },
        end: { line: range.end.line, character: range.end.character },
      },
      selectionRange: {
        start: { line: selectionRange.start.line, character: selectionRange.start.character },
        end: { line: selectionRange.end.line, character: selectionRange.end.character },
      },
      children: normalizeDocumentSymbols(entry.children),
    });
  }
  return results;
}

function nodeFromHierarchyItem(
  root: string,
  revision: string,
  item: TypeHierarchyItem,
): LspTypeNode | null {
  const target = targetFromHierarchyItem(root, revision, item);
  if (!target || typeof item.name !== 'string' || !item.name) return null;
  return {
    name: item.name,
    detail: typeof item.detail === 'string' && item.detail ? item.detail : undefined,
    kind: typeof item.kind === 'number' ? item.kind : 0,
    revision: target.revision,
    path: target.path,
    line: target.line,
    character: target.character,
  };
}

function targetFromLocation(root: string, revision: string, location: Location): Target | null {
  const uri = location.targetUri ?? location.uri;
  const position = (location.targetSelectionRange ?? location.range)?.start;
  if (!uri?.startsWith('file:') || !position) return null;
  const path = relative(root, fileURLToPath(uri));
  if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) return null;
  return { revision, path: path.split(sep).join('/'), ...position };
}

function targetFromHierarchyItem(root: string, revision: string, item: TypeHierarchyItem): Target | null {
  return targetFromLocation(root, revision, {
    uri: item.uri,
    range: item.selectionRange ?? item.range,
  });
}

function cleanHoverDocs(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\[([^\]]+)\]\((?:psi_element|file):\/\/[^)]+\)/g, '$1')
    .replace(/^\s*(?:---+|___+|\*\*\*+)\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type DocumentHighlight = {
  kind: number;
  range: { start: Position; end: Position };
};

// LSP の種別で 2 は読み取り、3 は書き込み。
// 関数や型の利用は 1 で返るため、変数だけを残せる。
const VARIABLE_ACCESS_KINDS = new Set([2, 3]);

export function parseHoverContents(contents: unknown): HoverInfo | null {
  if (!contents) return null;
  const segments: Array<{ code: boolean; text: string }> = [];

  const pushItem = (item: unknown) => {
    if (typeof item === 'string') {
      if (item.trim()) segments.push({ code: false, text: item });
      return;
    }
    if (!item || typeof item !== 'object') return;
    const obj = item as Record<string, unknown>;
    if (typeof obj.value !== 'string' || !obj.value.trim()) return;
    if (typeof obj.language === 'string') {
      segments.push({ code: true, text: obj.value.trim() });
    } else {
      segments.push({ code: false, text: obj.value });
    }
  };

  if (Array.isArray(contents)) {
    for (const item of contents) pushItem(item);
  } else {
    pushItem(contents);
  }

  if (!segments.length) return null;

  // Prefer explicit code-typed MarkedString if present
  const explicitCode = segments.find(s => s.code);
  if (explicitCode) {
    const docs = cleanHoverDocs(segments.filter(s => s !== explicitCode).map(s => s.text).join('\n\n'));
    return docs ? { signature: explicitCode.text, docs } : { signature: explicitCode.text };
  }

  const combined = segments.map(s => s.text).join('\n\n').trim();
  const fenceRegex = /(`{3,})(?:[A-Za-z0-9_+-]+)?[ \t]*\r?\n([\s\S]*?)\1/;
  const match = fenceRegex.exec(combined);
  if (match) {
    const signature = match[2].trim();
    const rest = (combined.slice(0, match.index) + '\n' + combined.slice(match.index + match[0].length));
    const docs = cleanHoverDocs(rest);
    if (signature) {
      return docs ? { signature, docs } : { signature };
    }
  }

  const paragraphs = combined.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  if (!paragraphs.length) return null;
  const signature = paragraphs[0];
  const docs = cleanHoverDocs(paragraphs.slice(1).join('\n\n'));
  return docs ? { signature, docs } : { signature };
}

const DEFAULT_IDLE_TIMEOUT_MS = 60 * 60 * 1000;
const DEFAULT_STANDBY_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_MAX_SESSIONS = 3;
const MIN_MAX_SESSIONS = 2;
const MAX_MAX_SESSIONS = 8;

function findPrimePosition(text: string): Position {
  const lines = text.split(/\r?\n/);
  const decl = /\b(?:class|interface|object|fun|val|var|typealias)\s+(?:<[^>()]+>\s+)?(?:[^()=:{}]+\.)?(`[^`]+`|[\p{L}_][\p{L}\p{N}_]*)/u;
  for (let line = 0; line < Math.min(lines.length, 200); line++) {
    const m = decl.exec(lines[line]);
    if (m) {
      const character = m.index + m[0].length - m[1].length;
      return { line, character };
    }
  }
  return { line: 0, character: 0 };
}

export function parseIdleTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.KTDIF_LSP_IDLE_MINUTES;
  if (raw === undefined || raw === '') return DEFAULT_IDLE_TIMEOUT_MS;
  const minutes = Number(raw);
  if (!Number.isFinite(minutes) || minutes < 0) return DEFAULT_IDLE_TIMEOUT_MS;
  return Math.round(minutes * 60 * 1000);
}

export function parseStandbyIdleTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.KTDIF_LSP_STANDBY_MINUTES;
  if (raw === undefined || raw === '') return DEFAULT_STANDBY_IDLE_TIMEOUT_MS;
  const minutes = Number(raw);
  if (!Number.isFinite(minutes) || minutes < 0) return DEFAULT_STANDBY_IDLE_TIMEOUT_MS;
  return Math.round(minutes * 60 * 1000);
}

function clampMaxSessions(count: number): number {
  return Math.max(MIN_MAX_SESSIONS, Math.min(MAX_MAX_SESSIONS, Math.floor(count)));
}

export function parseMaxSessions(env: Record<string, string | undefined> = process.env): number {
  const raw = env.KTDIF_LSP_MAX_SESSIONS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_MAX_SESSIONS;
  const count = Number(raw);
  if (!Number.isSafeInteger(count) || count < 1) return DEFAULT_MAX_SESSIONS;
  return clampMaxSessions(count);
}

export type WarmMode = 'pipeline' | 'serial' | 'parallel';

export function parseWarmMode(env: Record<string, string | undefined> = process.env): WarmMode {
  const raw = env.KTDIF_LSP_PARALLEL?.trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'no' || raw === 'serial') return 'serial';
  if (raw === '1' || raw === 'true' || raw === 'full' || raw === 'parallel') return 'parallel';
  return 'pipeline';
}

export class KotlinDefinitions implements DefinitionPort {
  private entries = new Map<string, Entry>();
  private shutdown = new AbortController();
  private retired = new Map<string, Promise<void>>();
  private worktrees = new AnalysisWorktrees();
  private indexes: KotlinIndexes;
  private closing?: Promise<void>;
  private preparation = Promise.resolve();
  private importGate = Promise.resolve();
  private sessionFactory?: SessionFactory;
  private updateLsp: LspUpdater;
  private lspUpdate?: LspUpdate;
  private lspUpdateFailure = '';
  private idleTimeoutMs: number;
  private standbyIdleTimeoutMs: number;
  private maxSessions: number;
  private warmMode: WarmMode;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastActivityAt = Date.now();

  constructor(
    startSession?: SessionFactory,
    options: {
      idleTimeoutMs?: number;
      standbyIdleTimeoutMs?: number;
      maxSessions?: number;
      warmMode?: WarmMode;
      indexes?: KotlinIndexes;
      updateLsp?: LspUpdater;
    } = {},
  ) {
    this.sessionFactory = startSession;
    this.updateLsp = options.updateLsp ?? updateKotlinLsp;
    this.idleTimeoutMs = options.idleTimeoutMs ?? parseIdleTimeoutMs();
    this.standbyIdleTimeoutMs = options.standbyIdleTimeoutMs ?? parseStandbyIdleTimeoutMs();
    this.maxSessions = options.maxSessions !== undefined
      ? clampMaxSessions(options.maxSessions)
      : parseMaxSessions();
    this.warmMode = options.warmMode ?? parseWarmMode();
    this.indexes = options.indexes ?? new KotlinIndexes();
  }

  touch() {
    this.lastActivityAt = Date.now();
    this.scheduleIdleCheck();
  }

  private clearIdleTimer() {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private nextIdleDeadline(): number | null {
    if (this.shutdown.signal.aborted || this.entries.size === 0) return null;
    let earliest: number | null = null;
    if (this.idleTimeoutMs > 0) {
      earliest = this.lastActivityAt + this.idleTimeoutMs;
    }
    if (this.standbyIdleTimeoutMs > 0) {
      for (const entry of this.entries.values()) {
        if (entry.users > 0 || entry.retention.kind !== 'standby') continue;
        if (entry.progress.status !== 'ready' && entry.progress.status !== 'error') continue;
        const due = entry.retention.since + this.standbyIdleTimeoutMs;
        if (earliest === null || due < earliest) {
          earliest = due;
        }
      }
    }
    return earliest;
  }

  private scheduleIdleCheck() {
    this.clearIdleTimer();
    const deadline = this.nextIdleDeadline();
    if (deadline === null) return;
    const waitMs = Math.max(10, deadline - Date.now());
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.releaseIdleSessions();
    }, waitMs);
    this.idleTimer.unref();
  }

  private releaseIdleSessions() {
    if (this.shutdown.signal.aborted || this.entries.size === 0) return;
    const now = Date.now();
    if (this.idleTimeoutMs > 0 && now - this.lastActivityAt >= this.idleTimeoutMs) {
      let released = 0;
      let remaining = 0;
      for (const [key, entry] of [...this.entries]) {
        if (entry.users > 0) {
          remaining++;
          continue;
        }
        this.entries.delete(key);
        this.retire(entry);
        released++;
      }
      if (released > 0 && this.idleTimeoutMs >= 60_000) {
        const mins = Math.round(this.idleTimeoutMs / 60_000);
        console.log(`ktdif · ${mins}分間操作がなかったため Kotlin LSP (${released}セッション) を自動解放しました`);
      }
      if (remaining > 0) {
        this.scheduleIdleCheck();
      }
      return;
    }

    if (this.standbyIdleTimeoutMs > 0) {
      let released = 0;
      for (const [key, entry] of [...this.entries]) {
        if (entry.users > 0 || entry.retention.kind !== 'standby') continue;
        if (entry.progress.status !== 'ready' && entry.progress.status !== 'error') continue;
        if (now - entry.retention.since < this.standbyIdleTimeoutMs) continue;
        this.entries.delete(key);
        this.retire(entry);
        released++;
      }
      if (released > 0 && this.standbyIdleTimeoutMs >= 60_000) {
        const mins = Math.round(this.standbyIdleTimeoutMs / 60_000);
        console.log(`ktdif · 表示外の予備 Kotlin LSP (${released}セッション) を ${mins}分経過により自動解放しました`);
      }
    }

    this.scheduleIdleCheck();
  }

  private key(repo: string, revision: string) {
    return JSON.stringify([repo, revision]);
  }

  private async renewLsp(expired: LspExpiredError, entry: Entry, signal: AbortSignal) {
    if (expired.server === process.env.KTDIF_KOTLIN_LSP) throw expired;
    if (this.lspUpdateFailure) throw new LspUpdateFailedError(expired.server, this.lspUpdateFailure);
    const update = this.lspUpdate ??= this.startLspUpdate();
    entry.progress = update.progress;
    let cancel = () => {};
    const cancelled = new Promise<never>((_, reject) => { cancel = () => reject(signal.reason); });
    signal.addEventListener('abort', cancel, { once: true });
    try {
      await Promise.race([update.finished, cancelled]);
    } catch (error) {
      if (signal.aborted) throw error;
      throw new LspUpdateFailedError(expired.server, this.lspUpdateFailure);
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  private startLspUpdate(): LspUpdate {
    const progress: LspUpdate['progress'] = { status: 'updating', detail: '最新版を確認中…' };
    const finished = this.updateLsp(detail => { progress.detail = detail; }, this.shutdown.signal)
      .then(() => {}, error => {
        this.lspUpdateFailure = error instanceof Error ? error.message : String(error);
        throw error;
      })
      .finally(() => { this.lspUpdate = undefined; });
    finished.catch(() => {});
    return { progress, finished };
  }

  private async comparisonLaunch(comparison: LiveComparison | undefined, signal: AbortSignal): Promise<LiveLaunch | undefined> {
    if (!comparison || !await comparison.compatible || signal.aborted) return;
    if (!comparison.after) return { kind: 'source' };

    let cancel: () => void = () => {};
    const cancelled = new Promise<undefined>(resolve => { cancel = () => resolve(undefined); });
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const after = await Promise.race([comparison.after.catch(() => undefined), cancelled]);
      if (after?.workspace && after.client.alive) return { kind: 'fork', source: after.workspace };
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  private prepare(entry: Entry, comparison?: LiveComparison): Promise<Session> {
    const retirement = this.retired.get(this.key(entry.repo, entry.revision));
    const combinedSignal = AbortSignal.any([this.shutdown.signal, entry.controller.signal]);
    const gate = this.warmMode === 'parallel'
      ? Promise.resolve()
      : this.warmMode === 'pipeline'
        ? this.importGate
        : this.preparation;

    let releaseImport = () => {};
    if (this.warmMode === 'pipeline') {
      let released = false;
      let resolveGate!: () => void;
      const nextGate = new Promise<void>(resolve => {
        resolveGate = resolve;
      });
      this.importGate = nextGate;
      releaseImport = () => {
        if (released) return;
        released = true;
        resolveGate();
      };
    }

    const result = gate.then(async () => {
      try {
        if (retirement) await retirement;
        if (this.shutdown.signal.aborted) throw new ReviewError('Kotlin analysis is shutting down.', 503, 'warning');
        if (entry.controller.signal.aborted) throw new ReviewError('Kotlin analysis was cancelled.', 503, 'warning');
        const onProgress = (info: SessionProgress) => {
          const current = entry.progress;
          if (current.status !== 'preparing') return;
          current.detail = info.detail;
          if (info.step < current.step) return;
          current.totalSteps = info.totalSteps || TOTAL_PREPARE_STEPS;
          current.step = Math.min(current.totalSteps, info.step);
          current.stage = info.stage;
        };
        const start = () => {
          entry.progress = {
            status: 'preparing',
            detail: '一時 worktree を準備中…',
            step: 1,
            totalSteps: TOTAL_PREPARE_STEPS,
            stage: 'worktree準備',
          };
          return this.sessionFactory
            ? this.sessionFactory(entry.repo, entry.revision, combinedSignal, onProgress, releaseImport)
            : createSession(this.worktrees, this.indexes, entry.repo, entry.revision, combinedSignal, onProgress, releaseImport,
              () => this.comparisonLaunch(comparison, combinedSignal));
        };
        const session = await start().catch(async error => {
          if (!(error instanceof LspExpiredError) || combinedSignal.aborted) throw error;
          await this.renewLsp(error, entry, combinedSignal);
          return start().catch(retryError => {
            if (!(retryError instanceof LspExpiredError)) throw retryError;
            this.lspUpdateFailure = '公開されている最新版も使用期限が切れています。新しい版の公開をお待ちください。';
            throw new LspUpdateFailedError(retryError.server, this.lspUpdateFailure);
          });
        });
        try {
          if (combinedSignal.aborted) throw new ReviewError('Kotlin analysis was cancelled.', 503, 'warning');
          entry.root = session.root;
          entry.progress = { status: 'ready', step: TOTAL_PREPARE_STEPS, totalSteps: TOTAL_PREPARE_STEPS };
          this.scheduleIdleCheck();
          void this.preloadEntryFiles(entry);
          return session;
        } catch (error) {
          await session.dispose();
          throw error;
        }
      } finally {
        releaseImport();
      }
    }).catch(error => {
      const entryKey = this.key(entry.repo, entry.revision);
      if (combinedSignal.aborted) {
        if (this.entries.get(entryKey) === entry) this.entries.delete(entryKey);
      } else {
        entry.progress = { status: 'error', failure: analysisFailure(error) };
        this.scheduleIdleCheck();
      }
      throw error;
    });
    // Prevent unhandled rejections for background warm entries.
    result.catch(() => {});
    if (this.warmMode === 'serial') {
      this.preparation = result.then(() => undefined, () => undefined);
    }
    return result;
  }

  private evictOne(keepKeys?: Set<string>): boolean {
    const idle = [...this.entries].filter(([key, value]) => value.users === 0 && !keepKeys?.has(key));
    if (!idle.length) return false;
    const score = (entry: Entry) => {
      if (entry.progress.status === 'error') return 0;
      const retentionRank = entry.retention.kind === 'standby' ? 0 : 2;
      const roleRank = entry.role === 'secondary' ? 0 : 1;
      return 1 + retentionRank + roleRank;
    };
    let candidate = idle[0];
    let bestScore = score(candidate[1]);
    for (let i = 1; i < idle.length; i++) {
      const currentScore = score(idle[i][1]);
      if (currentScore < bestScore) {
        candidate = idle[i];
        bestScore = currentScore;
      }
    }
    const [key, entry] = candidate;
    this.entries.delete(key);
    this.retire(entry);
    return true;
  }

  private createEntry(repo: string, revision: string, warm: boolean, role: SessionRole, comparison?: LiveComparison): Entry {
    const entry: Entry = {
      repo,
      revision,
      session: Promise.resolve(undefined as unknown as Session),
      preloadPaths: new Set(),
      primed: false,
      users: 0,
      warm,
      role,
      retention: { kind: 'active' },
      controller: new AbortController(),
      progress: { status: 'queued', detail: '解析の順番を待機中…', step: 0, totalSteps: TOTAL_PREPARE_STEPS },
    };
    entry.session = this.prepare(entry, comparison);
    return entry;
  }

  private addPreloadPaths(entry: Entry, paths?: ReadonlyArray<string>) {
    if (!paths?.length) return;
    for (const path of paths) {
      if (entry.preloadPaths.size >= 20) break;
      if (typeof path === 'string' && (path.endsWith('.kt') || path.endsWith('.kts')) && !path.includes('\0')) {
        entry.preloadPaths.add(path);
      }
    }
  }

  private async preloadEntryFiles(entry: Entry) {
    if (this.shutdown.signal.aborted || entry.controller.signal.aborted || entry.progress.status !== 'ready') return;
    const pending = [...entry.preloadPaths];
    if (!pending.length) return;
    entry.preloadPaths.clear();
    entry.users++;
    try {
      const session = await entry.session;
      if (!session.client.alive || this.shutdown.signal.aborted || entry.controller.signal.aborted) return;
      let primeTarget: { uri: string; position: Position } | null = null;
      for (const relPath of pending) {
        if (!session.client.alive || this.shutdown.signal.aborted || entry.controller.signal.aborted) break;
        const fullPath = resolve(session.root, relPath);
        const rel = relative(session.root, fullPath);
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
        const uri = pathToFileURL(fullPath).href;
        if (session.opened.has(uri)) continue;
        try {
          const text = await readFile(fullPath, 'utf8');
          if (!session.client.alive || session.opened.has(uri)) continue;
          session.client.notify('textDocument/didOpen', {
            textDocument: { uri, text, version: 1, languageId: 'kotlin' },
          });
          session.opened.add(uri);
          if (!entry.primed && !primeTarget) {
            primeTarget = { uri, position: findPrimePosition(text) };
          }
        } catch {
          // Skip files that don't exist in this revision's worktree.
        }
      }
      // Run one lightweight background hover after opening the first diff file to warm up
      // Kotlin Analysis API before the user's first click. Cancelled immediately if the user clicks.
      if (!entry.primed && primeTarget && !entry.activeHover && session.client.alive) {
        entry.primed = true;
        const primeController = new AbortController();
        entry.activeHover = primeController;
        const primeSignal = AbortSignal.any([entry.controller.signal, primeController.signal]);
        try {
          await session.client.request(
            'textDocument/hover',
            { textDocument: { uri: primeTarget.uri }, position: primeTarget.position },
            10_000,
            primeSignal,
          );
        } catch {
          // Best-effort priming; ignore cancellation or errors.
        } finally {
          if (entry.activeHover === primeController) entry.activeHover = undefined;
        }
      }
    } catch {
      // Preloading is best-effort and must never surface errors.
    } finally {
      entry.users--;
      if (entry.users === 0) this.scheduleIdleCheck();
    }
  }

  worktreeRoot(repo: string, revision: string): string | null {
    const entry = this.entries.get(this.key(repo, revision));
    return entry && entry.progress.status === 'ready' && entry.root ? entry.root : null;
  }

  warm(repo: string, revisions: string[], filesByRevision?: Record<string, string[]>, retry = false) {
    if (retry) this.lspUpdateFailure = '';
    if (this.shutdown.signal.aborted || !revisions.length) return;
    const targets = revisions.slice(0, 2);
    const wantedKeys = new Set(targets.map(rev => this.key(repo, rev)));
    const now = Date.now();

    const compatible = !this.sessionFactory && this.warmMode === 'pipeline' && process.platform === 'darwin' &&
      wantedKeys.size === 2 && [...wantedKeys].every(key => !this.entries.has(key))
      ? Promise.all(targets.map(target => projectModelKey(repo, target, this.shutdown.signal)))
        .then(([after, before]) => after === before).catch(() => false)
      : undefined;
    let after: Promise<Session> | undefined;

    // Abort stale background-only preparations so rapid PR/commit switches stay responsive.
    // Skip aborting when every requested revision is already ready (preload-only refresh).
    const allAlreadyReady = targets.every(rev => this.entries.get(this.key(repo, rev))?.progress.status === 'ready');
    if (!allAlreadyReady) {
      for (const [key, entry] of [...this.entries]) {
        if (entry.warm && entry.users === 0 && isRunning(entry.progress) && !wantedKeys.has(key)) {
          this.entries.delete(key);
          this.retire(entry);
        }
      }
    }

    for (const [key, entry] of this.entries) {
      if (!wantedKeys.has(key) && entry.retention.kind === 'active') {
        entry.retention = { kind: 'standby', since: now };
      }
    }

    for (let index = 0; index < targets.length; index++) {
      const revision = targets[index];
      const role: SessionRole = index === 0 ? 'primary' : 'secondary';
      const key = this.key(repo, revision);
      const existing = this.entries.get(key);
      if (existing) {
        if (existing.progress.status === 'error' && existing.users === 0) {
          this.entries.delete(key);
        } else {
          existing.role = role;
          existing.retention = { kind: 'active' };
          this.entries.delete(key);
          this.entries.set(key, existing);
          this.addPreloadPaths(existing, filesByRevision?.[revision]);
          if (existing.progress.status === 'ready') void this.preloadEntryFiles(existing);
          continue;
        }
      }
      if (this.entries.size >= this.maxSessions && !this.evictOne(wantedKeys)) break;
      const comparison = compatible && (index === 0 || after) ? { compatible, after } : undefined;
      const entry = this.createEntry(repo, revision, true, role, comparison);
      if (index === 0) after = entry.session;
      this.addPreloadPaths(entry, filesByRevision?.[revision]);
      this.entries.set(key, entry);
    }
    this.touch();
  }

  cancelWarm(repo?: string) {
    for (const [key, entry] of [...this.entries]) {
      if ((!repo || entry.repo === repo) && entry.warm && entry.users === 0 &&
          isRunning(entry.progress)) {
        this.entries.delete(key);
        this.retire(entry);
      }
    }
  }

  status(repo: string, revisions: string[]): AnalysisState[] {
    return revisions.map(revision => {
      const entry = this.entries.get(this.key(repo, revision));
      return entry ? { revision, ...entry.progress } : { revision, status: 'idle' };
    });
  }

  private async withOpenedDocument<T>(
    repo: string,
    source: Revision,
    text: string,
    signal: AbortSignal | undefined,
    run: (session: Session, textDocument: { uri: string }, effectiveSignal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (this.shutdown.signal.aborted) throw new ReviewError('Kotlin analysis is shutting down.', 503, 'warning');
    if (signal?.aborted) throw new ReviewError('Kotlin LSP request was cancelled.', 499);
    const key = this.key(repo, source.revision);
    let entry = this.entries.get(key);
    if (entry && entry.progress.status === 'error' && entry.users === 0) {
      this.entries.delete(key);
      entry = undefined;
    }
    if (!entry) {
      if (this.entries.size >= this.maxSessions && !this.evictOne()) {
        throw new ReviewError(`${this.maxSessions} revisions are already being analyzed. Try again shortly.`, 503, 'warning');
      }
      entry = this.createEntry(repo, source.revision, false, 'primary');
    } else {
      entry.warm = false;
      entry.retention = { kind: 'active' };
    }
    // Cancel any in-flight background priming or hover so user navigation takes priority immediately.
    entry.activeHover?.abort();
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.touch();
    entry.users++;
    let session: Session | undefined;
    try {
      session = await entry.session;
      if (signal?.aborted) throw new ReviewError('Kotlin LSP request was cancelled.', 499);
      const uri = pathToFileURL(join(session.root, source.path)).href;
      const textDocument = { uri };
      if (!session.opened.has(uri)) {
        session.client.notify('textDocument/didOpen', {
          textDocument: { uri, text, version: 1, languageId: 'kotlin' },
        });
        session.opened.add(uri);
      }
      entry.primed = true;
      const effectiveSignal = signal
        ? AbortSignal.any([entry.controller.signal, signal])
        : entry.controller.signal;
      return await run(session, textDocument, effectiveSignal);
    } catch (error) {
      if (session && !session.client.alive && this.entries.get(key) === entry) {
        this.entries.delete(key);
        this.retire(entry);
      }
      throw error;
    } finally {
      entry.users--;
      if (entry.users === 0) this.scheduleIdleCheck();
    }
  }

  private async queryLocations(
    repo: string,
    source: Revision,
    text: string,
    method: string,
    paramsFor: (textDocument: { uri: string }) => Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Target[]> {
    return this.withOpenedDocument(repo, source, text, signal, async (session, textDocument, effectiveSignal) => {
      const result = await session.client.request(method, paramsFor(textDocument), 40_000, effectiveSignal);
      const locations: Location[] = Array.isArray(result) ? result : result ? [result] : [];
      const targets = locations.map(location => targetFromLocation(session.root, source.revision, location));
      return targets.filter((target): target is Target => target !== null);
    });
  }

  async find(repo: string, source: Revision, position: Position, text: string, signal?: AbortSignal): Promise<Target[]> {
    return this.queryLocations(repo, source, text, 'textDocument/definition', textDocument => ({
      textDocument,
      position,
    }), signal);
  }

  async references(repo: string, source: Revision, position: Position, text: string, signal?: AbortSignal): Promise<Target[]> {
    return this.queryLocations(repo, source, text, 'textDocument/references', textDocument => ({
      textDocument,
      position,
      context: { includeDeclaration: false },
    }), signal);
  }

  async implementations(repo: string, source: Revision, position: Position, text: string, signal?: AbortSignal): Promise<Target[]> {
    return this.withOpenedDocument(repo, source, text, signal, async (session, textDocument, effectiveSignal) => {
      const result = await session.client.request('textDocument/implementation', { textDocument, position }, 40_000, effectiveSignal);
      const locations: Location[] = Array.isArray(result) ? result : result ? [result] : [];
      const direct = locations
        .map(location => targetFromLocation(session.root, source.revision, location))
        .filter((target): target is Target => target !== null);
      if (direct.length > 0) return direct;

      // Fallback to typeHierarchy/subtypes for open/sealed/abstract classes if implementation returns empty.
      const prepared = await session.client.request('textDocument/prepareTypeHierarchy', { textDocument, position }, 20_000, effectiveSignal)
        .catch(() => null);
      const items: TypeHierarchyItem[] = Array.isArray(prepared) ? prepared : [];
      if (!items.length) return [];
      const subResult = await session.client.request('typeHierarchy/subtypes', { item: items[0] }, 20_000, effectiveSignal)
        .catch(() => null);
      const subtypes: TypeHierarchyItem[] = Array.isArray(subResult) ? subResult : [];
      return subtypes
        .map(item => targetFromHierarchyItem(session.root, source.revision, item))
        .filter((target): target is Target => target !== null);
    });
  }

  async supertypes(repo: string, source: Revision, position: Position, text: string, signal?: AbortSignal): Promise<Target[]> {
    return this.withOpenedDocument(repo, source, text, signal, async (session, textDocument, effectiveSignal) => {
      const prepared = await session.client.request('textDocument/prepareTypeHierarchy', { textDocument, position }, 20_000, effectiveSignal)
        .catch(() => null);
      const items: TypeHierarchyItem[] = Array.isArray(prepared) ? prepared : [];
      if (!items.length) return [];
      const superResult = await session.client.request('typeHierarchy/supertypes', { item: items[0] }, 20_000, effectiveSignal)
        .catch(() => null);
      const supers: TypeHierarchyItem[] = Array.isArray(superResult) ? superResult : [];
      return supers
        .map(item => targetFromHierarchyItem(session.root, source.revision, item))
        .filter((target): target is Target => target !== null);
    });
  }

  async typeDefinition(repo: string, source: Revision, position: Position, text: string, signal?: AbortSignal): Promise<Target[]> {
    return this.queryLocations(repo, source, text, 'textDocument/typeDefinition', textDocument => ({
      textDocument,
      position,
    }), signal);
  }

  async documentSymbols(repo: string, source: Revision, text: string, signal?: AbortSignal): Promise<LspDocumentSymbol[]> {
    return this.withOpenedDocument(repo, source, text, signal, async (session, textDocument, effectiveSignal) => {
      const raw = await session.client.request('textDocument/documentSymbol', { textDocument }, 20_000, effectiveSignal);
      return normalizeDocumentSymbols(raw);
    });
  }

  async typeHierarchyGraph(
    repo: string,
    source: Revision,
    position: Position,
    text: string,
    signal?: AbortSignal,
  ): Promise<{ item: LspTypeNode | null; supertypes: LspTypeNode[]; subtypes: LspTypeNode[] }> {
    return this.withOpenedDocument(repo, source, text, signal, async (session, textDocument, effectiveSignal) => {
      const prepared = await session.client.request('textDocument/prepareTypeHierarchy', { textDocument, position }, 20_000, effectiveSignal);
      const items: TypeHierarchyItem[] = Array.isArray(prepared) ? prepared : [];
      if (!items.length) return { item: null, supertypes: [], subtypes: [] };
      const rootItem = items[0];
      const [superRaw, subRaw] = await Promise.all([
        session.client.request('typeHierarchy/supertypes', { item: rootItem }, 20_000, effectiveSignal),
        session.client.request('typeHierarchy/subtypes', { item: rootItem }, 20_000, effectiveSignal),
      ]);
      const supertypes = (Array.isArray(superRaw) ? superRaw as TypeHierarchyItem[] : [])
        .map(it => nodeFromHierarchyItem(session.root, source.revision, it))
        .filter((node): node is LspTypeNode => node !== null);
      const subtypes = (Array.isArray(subRaw) ? subRaw as TypeHierarchyItem[] : [])
        .map(it => nodeFromHierarchyItem(session.root, source.revision, it))
        .filter((node): node is LspTypeNode => node !== null);
      return {
        item: nodeFromHierarchyItem(session.root, source.revision, rootItem),
        supertypes,
        subtypes,
      };
    });
  }

  async hover(repo: string, source: Revision, position: Position, text: string, signal?: AbortSignal): Promise<HoverInfo | null> {
    const entry = this.entries.get(this.key(repo, source.revision));
    if (!entry || entry.progress.status !== 'ready') return null;
    entry.activeHover?.abort();
    const hoverController = new AbortController();
    entry.activeHover = hoverController;
    try {
      return await this.askReadySession(
        repo, source, text,
        signal ? AbortSignal.any([hoverController.signal, signal]) : hoverController.signal,
        async (session, textDocument, effectiveSignal) => {
          const result = await session.client.request('textDocument/hover', { textDocument, position }, 5_000, effectiveSignal);
          return parseHoverContents(result?.contents);
        },
      );
    } finally {
      if (entry.activeHover === hoverController) entry.activeHover = undefined;
    }
  }

  async variableOccurrences(
    repo: string, source: Revision, position: Position, text: string, signal?: AbortSignal,
  ): Promise<Occurrence[] | null> {
    return this.askReadySession(repo, source, text, signal, async (session, textDocument, effectiveSignal) => {
      const result = await session.client.request('textDocument/documentHighlight', { textDocument, position }, 5_000, effectiveSignal);
      const highlights: DocumentHighlight[] = Array.isArray(result) ? result : [];
      return highlights
        .filter(({ kind, range }) => VARIABLE_ACCESS_KINDS.has(kind) && range.start.line === range.end.line)
        .map(({ range }) => ({ line: range.start.line, start: range.start.character, end: range.end.character }));
    });
  }

  private async askReadySession<T>(
    repo: string,
    source: Revision,
    text: string,
    signal: AbortSignal | undefined,
    ask: (session: Session, textDocument: { uri: string }, signal: AbortSignal) => Promise<T>,
  ): Promise<T | null> {
    if (this.shutdown.signal.aborted || signal?.aborted) return null;
    const key = this.key(repo, source.revision);
    const entry = this.entries.get(key);
    if (!entry || entry.progress.status !== 'ready') return null;
    entry.retention = { kind: 'active' };
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.touch();
    const effectiveSignal = signal ? AbortSignal.any([entry.controller.signal, signal]) : entry.controller.signal;

    entry.users++;
    try {
      const session = await entry.session;
      if (effectiveSignal.aborted) return null;
      const uri = pathToFileURL(join(session.root, source.path)).href;
      if (!session.opened.has(uri)) {
        session.client.notify('textDocument/didOpen', {
          textDocument: { uri, text, version: 1, languageId: 'kotlin' },
        });
        session.opened.add(uri);
      }
      entry.primed = true;
      return await ask(session, { uri }, effectiveSignal);
    } catch {
      return null;
    } finally {
      entry.users--;
      if (entry.users === 0) this.scheduleIdleCheck();
    }
  }

  async workspaceSymbols(
    repo: string,
    revision: string,
    query: string,
    signal?: AbortSignal,
  ): Promise<WorkspaceSymbolTarget[]> {
    if (this.shutdown.signal.aborted || signal?.aborted) return [];
    const key = this.key(repo, revision);
    const entry = this.entries.get(key);
    if (!entry || entry.progress.status !== 'ready') return [];
    entry.retention = { kind: 'active' };
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.touch();

    const effectiveSignal = signal
      ? AbortSignal.any([entry.controller.signal, signal])
      : entry.controller.signal;

    entry.users++;
    try {
      const session = await entry.session;
      if (effectiveSignal.aborted) return [];
      const raw = await session.client.request('workspace/symbol', { query }, 5_000, effectiveSignal).catch(() => null);
      if (!Array.isArray(raw)) return [];
      const results: WorkspaceSymbolTarget[] = [];
      for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const sym = item as { name?: string; containerName?: string; kind?: number; location?: Location };
        if (typeof sym.name !== 'string' || typeof sym.kind !== 'number' || !sym.location) continue;
        const target = targetFromLocation(session.root, revision, sym.location);
        if (!target) continue;
        results.push({
          ...target,
          name: sym.name,
          ...(typeof sym.containerName === 'string' && sym.containerName ? { containerName: sym.containerName } : {}),
          kind: sym.kind,
        });
      }
      return results;
    } catch {
      return [];
    } finally {
      entry.users--;
      if (entry.users === 0) this.scheduleIdleCheck();
    }
  }

  private retire(entry: Entry) {
    entry.activeHover?.abort();
    entry.root = undefined;
    const key = this.key(entry.repo, entry.revision);
    const wasReady = entry.progress.status === 'ready';
    if (!wasReady) entry.controller.abort();
    const disposal = entry.session.then(session => {
      const keepIndex = wasReady && session.client.alive;
      entry.controller.abort();
      return session.dispose(keepIndex);
    }).catch(error => {
      if (process.env.KTDIF_LSP_TRACE) console.error(error.message);
    });
    this.retired.set(key, disposal);
    void disposal.then(() => {
      if (this.retired.get(key) === disposal) this.retired.delete(key);
    });
  }

  close(): Promise<void> {
    return this.closing ??= this.closeSessions();
  }

  private async closeSessions() {
    this.clearIdleTimer();
    this.shutdown.abort(new ReviewError('Kotlin analysis is shutting down.', 503, 'warning'));
    for (const entry of this.entries.values()) {
      this.retire(entry);
    }
    this.entries.clear();
    await Promise.all(this.retired.values());
    await this.lspUpdate?.finished.catch(() => {});
    await this.worktrees.close();
  }
}
