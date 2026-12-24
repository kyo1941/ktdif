export type ReviewMode = 'pr' | 'commit';
export type PrTab = 'files' | 'commits' | 'diagram';
export type DiagramKind = 'class';
export type DiagramSide = 'before' | 'after';
export type DiagramDiffStatus = 'added' | 'modified' | 'deleted' | 'context';
export type DiffLayout = 'split' | 'unified';
export type ThemeChoice = 'system' | 'light' | 'dark';

export interface RepoSession {
  id: string;
  root: string;
  currentRef: string | null;
  defaultBase: string | null;
}

export interface GitRef {
  id: string;
  name: string;
  kind: 'local' | 'remote' | 'tag' | 'pull';
  current?: boolean;
}

export interface PullRequestStackEntry {
  number: number;
  position: number;
  size: number;
}

export interface PullRequest {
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
}

export interface CommitDecoration {
  name: string;
  kind: 'head' | 'local' | 'remote' | 'tag';
  head?: boolean;
}

export interface CommitEntry {
  revision: string;
  parents: string[];
  author: string;
  date: string;
  subject: string;
  refs?: CommitDecoration[];
}

export interface Change {
  status: string;
  before: string | null;
  after: string | null;
  additions: number | null;
  deletions: number | null;
  diffHash?: string;
}

export interface CommitDetail extends CommitEntry {
  parent: string | null;
  files: Change[];
}

export interface CommitRange {
  from: CommitEntry;
  to: CommitEntry;
  parent: string | null;
  commits: CommitEntry[];
  moreCommits: boolean;
  files: Change[];
  direct?: boolean;
}

export interface Comparison {
  base: { ref: string; revision: string };
  head: { ref: string; revision: string };
  mergeBase: string;
  suggestedBase?: string | null;
  commits: CommitEntry[];
  moreCommits: boolean;
  files: Change[];
}

export interface SourceRevision {
  revision: string;
  path: string;
}

export interface SourcePosition {
  line: number;
  character: number;
}

export interface DefinitionTarget extends SourceRevision, SourcePosition {}

export type NavigateMode =
  | 'auto'
  | 'hierarchy'
  | 'definition'
  | 'references'
  | 'implementations'
  | 'supertypes'
  | 'typeDefinition';
export type NavigationKind = 'definition' | 'references' | 'implementations' | 'supertypes' | 'typeDefinition';
export type ReferenceAccess = 'read' | 'write';

export interface ResolvedTarget extends DefinitionTarget {
  preview: string;
  access?: ReferenceAccess;
}

export interface NavigationResult {
  kind: NavigationKind;
  targets: ResolvedTarget[];
  initialFile?: FileContent;
}

export interface HoverInfo {
  signature: string;
  docs?: string;
}

export interface Occurrence {
  line: number;
  start: number;
  end: number;
}

export interface HoverTypeResult {
  hover: HoverInfo | null;
  target?: DefinitionTarget;
}

export interface DiffLine {
  number: number;
  text: string;
  kind: 'context' | 'addition' | 'deletion';
}

export interface DiffRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

export interface DiffHunk {
  header: string;
  rows: DiffRow[];
}

export interface ScopeSpan {
  kind: string;
  name: string;
  startLine: number;
  endLine: number;
}

export interface FileDiff {
  left: SourceRevision | null;
  right: SourceRevision | null;
  binary: boolean;
  hunks: DiffHunk[];
  scopes?: {
    left: ScopeSpan[];
    right: ScopeSpan[];
  };
}

export interface FileContent {
  revision: string;
  path: string;
  text: string | null;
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

export type MemberVisibility = 'public' | 'internal' | 'protected' | 'private';

export interface ClassDiagramMember {
  kind: 'entry' | 'property' | 'method';
  name: string;
  signature: string;
  visibility: MemberVisibility;
  line: number;
  character: number;
  changed: boolean;
}

export type ClassStereotype =
  | 'class'
  | 'data class'
  | 'sealed class'
  | 'abstract class'
  | 'enum'
  | 'interface'
  | 'fun interface'
  | 'sealed interface'
  | 'object'
  | 'file';

export interface ClassDiagramNode {
  id: string;
  name: string;
  stereotype: ClassStereotype;
  packageName: string;
  path: string;
  line: number;
  character: number;
  status: DiagramDiffStatus;
  isTest: boolean;
  members: ClassDiagramMember[];
}

export type ClassDiagramEdgeKind = 'extends' | 'implements' | 'nested' | 'holds' | 'signature' | 'uses';

export interface ClassDiagramEdge {
  id: string;
  from: string;
  to: string;
  kind: ClassDiagramEdgeKind;
  via: string[];
  line: number;
  character: number;
  changed: boolean;
}

export interface ClassDiagram {
  kind: 'class';
  revision: string;
  side: DiagramSide;
  nodes: ClassDiagramNode[];
  edges: ClassDiagramEdge[];
  omittedTypes: string[];
  unansweredLookups: number;
}

export type DiagramResult = ClassDiagram;

export interface DirectoryEntry {
  name: string;
  path: string;
  repository: boolean;
}

export interface DirectoryListing {
  path: string;
  home?: string;
  name: string;
  parent: string | null;
  repository: boolean;
  folders: DirectoryEntry[];
}

export interface PickDirectoryResult {
  canceled: boolean;
  path: string | null;
  repository: boolean;
}

async function request<T>(
  route: string,
  repoId?: string,
  query: Record<string, string | number | undefined | null> = {},
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const params = new URLSearchParams();
  if (repoId) params.set('repo', repoId);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') {
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  const response = await connect('/api/' + route + (qs ? '?' + qs : ''), body !== undefined
    ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    }
    : (signal ? { signal } : undefined));
  const data = await response.json();
  if (!response.ok) throw new NoticeError(data.error || 'ktdif でエラーが起きました。', data.severity);
  return data as T;
}

async function connect(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    if (error instanceof TypeError) throw new NoticeError('ktdif に接続できません。起動しているか確かめてください。');
    throw error;
  }
}

export class NoticeError extends Error {
  severity: 'warning' | 'error';

  constructor(message: string, severity: 'warning' | 'error' = 'error') {
    super(message);
    this.severity = severity;
  }
}

export const api = {
  getConfig() {
    return request<{ defaultRepoPath: string | null }>('config');
  },
  browseDirectories(path?: string) {
    return request<DirectoryListing>('directories', undefined, { path });
  },
  pickDirectory(initialPath?: string) {
    return request<PickDirectoryResult>('directories/pick', undefined, {}, { initialPath });
  },
  openRepository(path: string) {
    return request<RepoSession>('open', undefined, {}, { path });
  },
  listRefs(repoId: string) {
    return request<GitRef[]>('refs', repoId);
  },
  listPullRequests(repoId: string) {
    return request<PullRequest[]>('pull-requests', repoId);
  },
  openPullRequest(repoId: string, number: number, options: { latest: boolean }) {
    return request<{ baseRef: string; headRef: string }>('pull-requests/open', repoId, {}, { number, ...options });
  },
  pullRequestDescription(repoId: string, number: number) {
    return request<{ html: string }>('pull-requests/description', repoId, { number });
  },
  getRepoState(repoId: string, active = false) {
    return request<{ fingerprint: string }>('state', repoId, { active: active ? '1' : undefined });
  },
  listCommits(repoId: string, offset: number, ref?: string) {
    return request<{ entries: CommitEntry[]; more: boolean }>('commits', repoId, { offset, ref });
  },
  getCommit(repoId: string, ref: string) {
    return request<CommitDetail>('commit', repoId, { ref });
  },
  getCommitRange(repoId: string, from: string, to: string) {
    return request<CommitRange>('commit-range', repoId, { from, to });
  },
  compare(repoId: string, base: string, head: string) {
    return request<Comparison>('compare', repoId, { base, head });
  },
  fileDiff(repoId: string, left: SourceRevision | null, right: SourceRevision | null) {
    return request<FileDiff>('file-diff', repoId, {
      leftRevision: left?.revision,
      leftPath: left?.path,
      rightRevision: right?.revision,
      rightPath: right?.path,
    });
  },
  getFile(repoId: string, revision: string, path: string) {
    return request<FileContent>('file', repoId, { revision, path });
  },
  findDefinition(repoId: string, source: SourceRevision, position: SourcePosition) {
    return request<DefinitionTarget[]>('definition', repoId, {}, { ...source, position });
  },
  navigate(
    repoId: string,
    source: SourceRevision,
    position: SourcePosition,
    mode: NavigateMode = 'auto',
    signal?: AbortSignal,
  ) {
    return request<NavigationResult>('navigate', repoId, {}, { ...source, position, mode }, signal);
  },
  hover(repoId: string, source: SourceRevision, position: SourcePosition, signal?: AbortSignal) {
    return request<{ hover: HoverInfo | null }>('hover', repoId, {}, { ...source, position }, signal);
  },
  variableOccurrences(repoId: string, source: SourceRevision, position: SourcePosition, signal?: AbortSignal) {
    return request<{ occurrences: Occurrence[] | null }>('occurrences', repoId, {}, { ...source, position }, signal);
  },
  hoverType(
    repoId: string,
    params: {
      revision: string;
      typeName: string;
      qualifier?: string;
      origin?: { path: string; line: number; character: number } | null;
    },
    signal?: AbortSignal,
  ) {
    return request<HoverTypeResult>('hover/type', repoId, {}, params, signal);
  },
  diagram(
    repoId: string,
    params: {
      kind: DiagramKind;
      side: DiagramSide;
      revision: string;
      otherRevision?: string | null;
      files: Array<{ before: string | null; after: string | null; status?: string }>;
    },
    signal?: AbortSignal,
  ) {
    return request<ClassDiagram>('diagram', repoId, {}, params, signal);
  },
  warmAnalysis(repoId: string, revisions: string[], files: Record<string, string[]>, retry = false) {
    return request<{ states: AnalysisState[] }>('warm', repoId, {}, { revisions, files, retry });
  },
  cancelWarm(repoId: string) {
    return request<{ ok: boolean }>('warm/cancel', repoId, {}, {});
  },
  prefetchReferences(
    repoId: string,
    revision: string,
    files: Array<{ before: string | null; after: string }>,
    baseRevision?: string | null,
  ) {
    return request<{ queued: number }>('prefetch', repoId, {}, { revision, baseRevision: baseRevision ?? null, files });
  },
  analysisStatus(repoId: string, revisions: string[]) {
    return request<{ states: AnalysisState[] }>('analysis', repoId, { revisions: revisions.join(',') });
  },
};
