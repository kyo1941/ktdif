export type ReviewMode = 'pr' | 'commit';
export type PrTab = 'files' | 'commits' | 'diagram';
export type DiagramKind = 'class' | 'callGraph' | 'sequence';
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
  kind: 'local' | 'remote' | 'tag';
  current?: boolean;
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

export interface FileDiff {
  left: SourceRevision | null;
  right: SourceRevision | null;
  binary: boolean;
  hunks: DiffHunk[];
}

export interface FileContent {
  revision: string;
  path: string;
  text: string | null;
}

export interface AnalysisState {
  revision: string;
  status: 'idle' | 'queued' | 'preparing' | 'ready' | 'error';
  detail?: string;
  progress?: number;
}

export interface ClassDiagramMember {
  kind: 'property' | 'method';
  name: string;
  signature: string;
  line: number;
  character: number;
  changed?: boolean;
}

export type ClassStereotype =
  | 'class'
  | 'data class'
  | 'sealed class'
  | 'abstract class'
  | 'enum'
  | 'interface'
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
  properties: ClassDiagramMember[];
  methods: ClassDiagramMember[];
}

export interface ClassDiagramEdge {
  id: string;
  from: string;
  to: string;
  kind: 'extends' | 'implements' | 'depends';
  label?: string;
}

export interface ClassDiagram {
  kind: 'class';
  revision: string;
  side: DiagramSide;
  nodes: ClassDiagramNode[];
  edges: ClassDiagramEdge[];
  truncated: boolean;
  warnings: string[];
}

export interface CallGraphNode {
  id: string;
  name: string;
  container: string;
  path: string;
  line: number;
  character: number;
  status: DiagramDiffStatus;
  role: 'caller' | 'changed' | 'callee';
}

export interface CallGraphEdge {
  id: string;
  from: string;
  to: string;
  callLine?: number;
  callCharacter?: number;
}

export interface CallGraphDiagram {
  kind: 'callGraph';
  revision: string;
  side: DiagramSide;
  nodes: CallGraphNode[];
  edges: CallGraphEdge[];
  truncated: boolean;
  warnings: string[];
}

export interface SequenceEntryOption {
  id: string;
  name: string;
  container: string;
  path: string;
  line: number;
  character: number;
  status: DiagramDiffStatus;
}

export interface SequenceParticipant {
  id: string;
  name: string;
  sublabel?: string;
  path: string;
  line: number;
  character: number;
  status: DiagramDiffStatus;
}

export interface SequenceStep {
  id: string;
  from: string;
  to: string;
  label: string;
  depth: number;
  callPath: string;
  callLine: number;
  callCharacter: number;
  targetPath: string;
  targetLine: number;
  targetCharacter: number;
  selfCall: boolean;
}

export interface SequenceDiagram {
  kind: 'sequence';
  revision: string;
  side: DiagramSide;
  entries: SequenceEntryOption[];
  selectedEntryId: string | null;
  participants: SequenceParticipant[];
  steps: SequenceStep[];
  truncated: boolean;
  warnings: string[];
}

export type DiagramResult = ClassDiagram | CallGraphDiagram | SequenceDiagram;

export interface DirectoryEntry {
  name: string;
  path: string;
  repository: boolean;
}

export interface DirectoryListing {
  path: string;
  name: string;
  parent: string | null;
  repository: boolean;
  folders: DirectoryEntry[];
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
  const response = await fetch('/api/' + route + (qs ? '?' + qs : ''), body !== undefined
    ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    }
    : (signal ? { signal } : undefined));
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data as T;
}

export const api = {
  getConfig() {
    return request<{ defaultRepoPath: string | null }>('config');
  },
  browseDirectories(path?: string) {
    return request<DirectoryListing>('directories', undefined, { path });
  },
  openRepository(path: string) {
    return request<RepoSession>('open', undefined, {}, { path });
  },
  listRefs(repoId: string) {
    return request<GitRef[]>('refs', repoId);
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
  diagram(
    repoId: string,
    params: {
      kind: DiagramKind;
      side: DiagramSide;
      revision: string;
      otherRevision?: string | null;
      files: Array<{ before: string | null; after: string | null; status?: string }>;
      entryId?: string | null;
    },
    signal?: AbortSignal,
  ) {
    return request<DiagramResult>('diagram', repoId, {}, params, signal);
  },
  warmAnalysis(repoId: string, revisions: string[], files?: Record<string, string[]>) {
    return request<{ states: AnalysisState[] }>('warm', repoId, {}, files ? { revisions, files } : { revisions });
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
