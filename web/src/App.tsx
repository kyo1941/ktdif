import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, NoticeError } from './api';
import type {
  Change,
  ClassDiagram,
  CommitDetail,
  CommitEntry,
  CommitRange,
  Comparison,
  DiagramSide,
  DiffLayout,
  GitRef,
  NavigateMode,
  PrTab,
  RepoSession,
  ReviewMode,
  SourcePosition,
  SourceRevision,
  LspExpiry,
} from './api';
import { DefinitionInspector } from './components/DefinitionInspector';
import type { InspectorEntry, InspectorPending } from './components/DefinitionInspector';
import { DiagramView } from './components/DiagramView';
import type { DiagramInspectTarget } from './components/DiagramView';
import { DiffStream } from './components/DiffStream';
import { EmptyState } from './components/EmptyState';
import type { DiffCacheEntry } from './components/FileCard';
import { PrCommitsView } from './components/PrCommitsView';
import { PrHeader } from './components/PrHeader';
import { AlertIcon, ErrorIcon, InfoIcon } from './components/Icons';
import { LspUpdateDialog } from './components/LspUpdateDialog';
import { RepositoryPicker } from './components/RepositoryPicker';
import { Sidebar } from './components/Sidebar';
import { SymbolHoverProvider } from './components/SymbolHoverProvider';
import { Topbar } from './components/Topbar';
import { useAnalysis } from './hooks/useAnalysis';
import { usePullRequests } from './hooks/usePullRequests';
import { usePaneSizes } from './hooks/usePaneSizes';
import { useRepoWatcher } from './hooks/useRepoWatcher';
import { useTheme } from './hooks/useTheme';
import {
  addThreadComment,
  appendReplyToThread,
  closeAllExceptPending,
  countBulkClosableThreads,
  countBulkDeletableThreads,
  countPendingMessages,
  deleteAllExceptPending,
  deleteMessageFromThread,
  deleteThread,
  editMessageInThread,
  formatReviewForAI,
  isThreadOutdatedInView,
  isThreadVisibleInView,
  loadRepoReviewThreads,
  saveRepoReviewThreads,
  setThreadStatus,
  submitPendingComments,
} from './lib/comments';
import type { DiffViewContext, ReviewDecision, ReviewThread, ReviewThreadOrigin } from './lib/comments';
import type { CommentActions } from './components/InlineCommentThread';
import { isEditableTarget } from './lib/diagramShortcuts';
import { computeNewRevisions, firstPreferredReferenceIndex, isDiffLayoutToggleShortcut, kotlinPath, shortSha } from './lib/diff';
import {
  buildRouteUrl,
  extractRoutePayload,
  isSentinelPayload,
  parseRouteUrl,
  routeStateEquals,
} from './lib/navigationHistory';
import type { AppRouteState, BrowserHistoryPayload } from './lib/navigationHistory';
import { fetchedPullRequestNumber, pullRequestOf } from './lib/pullRequests';
import {
  loadDiffLayout,
  loadLastReview,
  loadViewedFiles,
  recentRepositories,
  rememberRepository,
  saveDiffLayout,
  saveLastReview,
  saveViewedFiles,
} from './lib/storage';
import type { SavedReviewState } from './lib/storage';

type ToastTone = 'info' | 'warning' | 'error';

interface ToastState {
  message: string;
  tone: ToastTone;
}

const TOAST_ICONS = { info: InfoIcon, warning: AlertIcon, error: ErrorIcon };
const TOAST_DURATION_MS = { info: 3_500, warning: 7_000 };

function rangeCommentScopeKey(range: CommitRange): string {
  return range.direct
    ? `range-direct:${range.from.revision}..${range.to.revision}`
    : `range:${range.from.revision}..${range.to.revision}`;
}

function rangeScopeLabel(range: CommitRange): string {
  if (range.direct) {
    return `\`${shortSha(range.from.revision)} ↔ ${shortSha(range.to.revision)}\` (2 コミット間の差分)`;
  }
  const count = `${range.commits.length}${range.moreCommits ? '+' : ''}`;
  return `\`${shortSha(range.from.revision)}…${shortSha(range.to.revision)}\` (${count}件のコミット)`;
}

export function App() {
  const { theme, setTheme } = useTheme();

  const [repo, setRepo] = useState<RepoSession | null>(null);
  const [refs, setRefs] = useState<GitRef[]>([]);
  const [recentPaths, setRecentPaths] = useState<string[]>(() => recentRepositories());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false);
  const [lspUpdateOpen, setLspUpdateOpen] = useState(false);

  const [mode, setMode] = useState<ReviewMode>('pr');
  const [prTab, setPrTab] = useState<PrTab>('files');
  const [layout, setLayoutState] = useState<DiffLayout>(() => loadDiffLayout());

  const [baseRef, setBaseRef] = useState('');
  const [headRef, setHeadRef] = useState('');
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [prCommit, setPrCommit] = useState<CommitDetail | null>(null);
  const [prCommitRange, setPrCommitRange] = useState<CommitRange | null>(null);
  const [newPrCommitRevisions, setNewPrCommitRevisions] = useState<Set<string>>(() => new Set());

  const [historyRef, setHistoryRef] = useState('');
  const [history, setHistory] = useState<CommitEntry[]>([]);
  const [newHistoryRevisions, setNewHistoryRevisions] = useState<Set<string>>(() => new Set());
  const [moreHistory, setMoreHistory] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [commit, setCommit] = useState<CommitDetail | null>(null);
  const [commitRange, setCommitRange] = useState<CommitRange | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [fileFilter, setFileFilter] = useState('');
  const [activeFileIndex, setActiveFileIndex] = useState<number | null>(null);
  const [collapsedFiles, setCollapsedFiles] = useState<Set<number>>(() => new Set());
  const [viewedFiles, setViewedFiles] = useState<Set<string>>(() => new Set());
  const [diffCache, setDiffCache] = useState<Record<number, DiffCacheEntry>>({});
  const [threads, setThreads] = useState<ReviewThread[]>([]);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorLoading, setInspectorLoading] = useState(false);
  const [inspectorPending, setInspectorPending] = useState<InspectorPending | null>(null);
  const [inspectorEntries, setInspectorEntries] = useState<InspectorEntry[]>([]);
  const [inspectorIndex, setInspectorIndex] = useState(-1);

  const [diagramSide, setDiagramSide] = useState<DiagramSide>('after');
  const [diagramData, setDiagramData] = useState<ClassDiagram | null>(null);
  const [diagramLoading, setDiagramLoading] = useState(false);
  const [diagramError, setDiagramError] = useState('');
  const [focusedDiagramNodeId, setFocusedDiagramNodeId] = useState<string | null>(null);
  const [diagramReloadNonce, setDiagramReloadNonce] = useState(0);

  const [toast, setToast] = useState<ToastState>({ message: '', tone: 'info' });

  const workspaceRef = useRef<HTMLElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const mainPaneRef = useRef<HTMLElement | null>(null);
  const cardNodesRef = useRef<Map<number, HTMLElement>>(new Map());

  const repoReqRef = useRef(0);
  const reviewReqRef = useRef(0);
  const historyReqRef = useRef(0);
  const inspectorReqRef = useRef(0);
  const navigateAbortRef = useRef<AbortController | null>(null);
  const diagramAbortRef = useRef<AbortController | null>(null);
  const commitAnchorRef = useRef<string | null>(null);
  const inspectorTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pendingThreadJumpRef = useRef<{ filePath: string; threadId: string; expectedScopeKey?: string } | null>(null);
  const pendingDiffLineJumpRef = useRef<{ fileIndex: number; side: DiagramSide; line: number } | null>(null);
  const jumpHighlightCleanupRef = useRef<(() => void) | null>(null);
  const announcedLspPhaseRef = useRef<'available' | 'updating' | LspExpiry['cause']['kind']>('available');
  const leaveDialogRef = useRef<HTMLDialogElement | null>(null);
  const historyInitializedRef = useRef(false);
  const lastHistoryRouteRef = useRef<AppRouteState | null>(null);
  const suppressNextHistoryPushRef = useRef(false);
  const suppressNextPopRef = useRef(false);
  const leavingRef = useRef(false);
  const diffLoadingRef = useRef<Set<number>>(new Set());
  const fileLinesCacheRef = useRef<Map<string, string[]>>(new Map());
  const historyLoadingRef = useRef(false);
  const inspectorStateRef = useRef({ open: false, entries: inspectorEntries, index: inspectorIndex });
  inspectorStateRef.current = { open: inspectorOpen, entries: inspectorEntries, index: inspectorIndex };

  const activeSet = useMemo(() => {
    if (mode === 'pr') {
      if (prCommitRange) {
        const viewedScopeKey = rangeCommentScopeKey(prCommitRange);
        return {
          scopeKey: `range:${prCommitRange.parent ?? 'root'}..${prCommitRange.to.revision}`,
          viewedScopeKey,
          scopeLabel: rangeScopeLabel(prCommitRange),
          threadOrigin: {
            scopeKey: viewedScopeKey,
            label: `${shortSha(prCommitRange.from.revision)}…${shortSha(prCommitRange.to.revision)}`,
            leftRevision: prCommitRange.parent,
            rightRevision: prCommitRange.to.revision,
            mode: 'pr' as const,
            commitFrom: prCommitRange.from.revision,
            commitTo: prCommitRange.to.revision,
            ...(comparison ? { baseRef: comparison.base.ref, headRef: comparison.head.ref } : {}),
          } satisfies ReviewThreadOrigin,
          leftRevision: prCommitRange.parent,
          rightRevision: prCommitRange.to.revision,
          files: prCommitRange.files,
        };
      }
      if (prCommit) {
        const viewedScopeKey = `commit:${prCommit.revision}`;
        return {
          scopeKey: viewedScopeKey,
          viewedScopeKey,
          scopeLabel: `${shortSha(prCommit.revision)} ${prCommit.subject}`,
          threadOrigin: {
            scopeKey: viewedScopeKey,
            label: shortSha(prCommit.revision),
            leftRevision: prCommit.parent,
            rightRevision: prCommit.revision,
            mode: 'pr' as const,
            commitRev: prCommit.revision,
            ...(comparison ? { baseRef: comparison.base.ref, headRef: comparison.head.ref } : {}),
          } satisfies ReviewThreadOrigin,
          leftRevision: prCommit.parent,
          rightRevision: prCommit.revision,
          files: prCommit.files,
        };
      }
      if (comparison) {
        const baseName = refs.find(r => r.id === comparison.base.ref)?.name ?? comparison.base.ref;
        const headName = refs.find(r => r.id === comparison.head.ref)?.name ?? comparison.head.ref;
        const viewedScopeKey = `pr:${comparison.base.ref}..${comparison.head.ref}`;
        return {
          scopeKey: `pr:${comparison.mergeBase}..${comparison.head.revision}`,
          viewedScopeKey,
          scopeLabel: `\`${baseName} ← ${headName}\` (\`${shortSha(comparison.mergeBase)}…${shortSha(comparison.head.revision)}\`)`,
          threadOrigin: {
            scopeKey: viewedScopeKey,
            label: `${baseName} ← ${headName}`,
            leftRevision: comparison.mergeBase,
            rightRevision: comparison.head.revision,
            mode: 'pr' as const,
            baseRef: comparison.base.ref,
            headRef: comparison.head.ref,
          } satisfies ReviewThreadOrigin,
          leftRevision: comparison.mergeBase,
          rightRevision: comparison.head.revision,
          files: comparison.files,
        };
      }
      return {
        scopeKey: '',
        viewedScopeKey: '',
        scopeLabel: '',
        threadOrigin: undefined as ReviewThreadOrigin | undefined,
        leftRevision: null as string | null,
        rightRevision: null as string | null,
        files: [] as Change[],
      };
    }
    if (commitRange) {
      const viewedScopeKey = rangeCommentScopeKey(commitRange);
      return {
        scopeKey: `range:${commitRange.parent ?? 'root'}..${commitRange.to.revision}`,
        viewedScopeKey,
        scopeLabel: rangeScopeLabel(commitRange),
        threadOrigin: {
          scopeKey: viewedScopeKey,
          label: `${shortSha(commitRange.from.revision)}…${shortSha(commitRange.to.revision)}`,
          leftRevision: commitRange.parent,
          rightRevision: commitRange.to.revision,
          mode: 'commit' as const,
          commitFrom: commitRange.from.revision,
          commitTo: commitRange.to.revision,
        } satisfies ReviewThreadOrigin,
        leftRevision: commitRange.parent,
        rightRevision: commitRange.to.revision,
        files: commitRange.files,
      };
    }
    if (commit) {
      const viewedScopeKey = `commit:${commit.revision}`;
      return {
        scopeKey: viewedScopeKey,
        viewedScopeKey,
        scopeLabel: `${shortSha(commit.revision)} ${commit.subject}`,
        threadOrigin: {
          scopeKey: viewedScopeKey,
          label: shortSha(commit.revision),
          leftRevision: commit.parent,
          rightRevision: commit.revision,
          mode: 'commit' as const,
          commitRev: commit.revision,
        } satisfies ReviewThreadOrigin,
        leftRevision: commit.parent,
        rightRevision: commit.revision,
        files: commit.files,
      };
    }
    return {
      scopeKey: '',
      viewedScopeKey: '',
      scopeLabel: '',
      threadOrigin: undefined as ReviewThreadOrigin | undefined,
      leftRevision: null as string | null,
      rightRevision: null as string | null,
      files: [] as Change[],
    };
  }, [commit, commitRange, comparison, mode, prCommit, prCommitRange, refs]);

  useEffect(() => {
    if (!repo) {
      setThreads([]);
      return;
    }
    setThreads(loadRepoReviewThreads(repo.root));
  }, [repo]);

  const updateThreads = useCallback((updater: (prev: ReviewThread[]) => ReviewThread[]) => {
    setThreads(prev => {
      const next = updater(prev);
      if (repo) {
        saveRepoReviewThreads(repo.root, next);
      }
      return next;
    });
  }, [repo]);

  const commentActions = useMemo<CommentActions>(() => ({
    onAddComment: input => updateThreads(prev => addThreadComment(prev, {
      ...input,
      origin: activeSet.threadOrigin,
    })),
    onReplyThread: (threadId, body) => updateThreads(prev => appendReplyToThread(prev, threadId, body)),
    onEditMessage: (threadId, messageId, body) => updateThreads(prev => editMessageInThread(prev, threadId, messageId, body)),
    onToggleThreadStatus: (threadId, status) => updateThreads(prev => setThreadStatus(prev, threadId, status)),
    onDeleteThread: threadId => updateThreads(prev => deleteThread(prev, threadId)),
    onDeleteMessage: (threadId, messageId) => updateThreads(prev => deleteMessageFromThread(prev, threadId, messageId)),
  }), [activeSet.threadOrigin, updateThreads]);

  const currentDiffView = useMemo<DiffViewContext>(() => ({
    scopeKey: activeSet.viewedScopeKey,
    leftRevision: activeSet.leftRevision,
    rightRevision: activeSet.rightRevision,
  }), [activeSet.leftRevision, activeSet.rightRevision, activeSet.viewedScopeKey]);

  const lineLookupsByPath = useMemo(() => {
    const map = new Map<string, Map<string, { text: string }>>();
    activeSet.files.forEach((file, index) => {
      const entry = diffCache[index];
      if (entry?.status !== 'loaded' || !entry.data) return;
      const filePath = file.after ?? file.before ?? '';
      if (!filePath) return;
      const lookup = new Map<string, { text: string }>();
      for (const hunk of entry.data.hunks) {
        for (const row of hunk.rows) {
          if (row.left) lookup.set(`before:${row.left.number}`, { text: row.left.text });
          if (row.right) lookup.set(`after:${row.right.number}`, { text: row.right.text });
        }
      }
      map.set(filePath, lookup);
    });
    return map;
  }, [activeSet.files, diffCache]);

  const { threadsByFile, openCommentCounts, openCommentCount, pendingCommentCount, outdatedThreadIds } = useMemo(() => {
    const byFile: Record<string, ReviewThread[]> = {};
    const counts: Record<string, number> = {};
    const outdated = new Set<string>();
    let open = 0;
    for (const thread of threads) {
      if (thread.status === 'open') {
        open++;
      }
      const lookup = lineLookupsByPath.get(thread.path) ?? null;
      if (isThreadOutdatedInView(thread, currentDiffView, lookup)) {
        outdated.add(thread.id);
      }
      if (isThreadVisibleInView(thread, currentDiffView)) {
        (byFile[thread.path] ??= []).push(thread);
        if (thread.status === 'open') {
          counts[thread.path] = (counts[thread.path] ?? 0) + 1;
        }
      }
    }
    return {
      threadsByFile: byFile,
      openCommentCounts: counts,
      openCommentCount: open,
      pendingCommentCount: countPendingMessages(threads),
      outdatedThreadIds: outdated,
    };
  }, [currentDiffView, lineLookupsByPath, threads]);

  const bulkClosableCount = useMemo(() => countBulkClosableThreads(threads), [threads]);
  const bulkDeletableCount = useMemo(() => countBulkDeletableThreads(threads), [threads]);

  const analysis = useAnalysis(repo?.id ?? null, activeSet.leftRevision, activeSet.rightRevision, activeSet.files);
  const watcher = useRepoWatcher(repo?.id ?? null);
  const panes = usePaneSizes(workspaceRef, sidebarRef, Boolean(repo && sidebarOpen), Boolean(repo && inspectorOpen));

  const showStatus = useCallback((message = '', tone: ToastTone = 'info') => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast({ message, tone });
    if (message && tone !== 'error' && !message.endsWith('…')) {
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        setToast({ message: '', tone: 'info' });
      }, TOAST_DURATION_MS[tone]);
    }
  }, []);

  const showError = useCallback((error: unknown) => {
    showStatus(
      error instanceof Error ? error.message : String(error),
      error instanceof NoticeError ? error.severity : 'error',
    );
  }, [showStatus]);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
  }, []);

  // Keep a lightweight SSE connection open while this tab is alive so the CLI can
  // automatically exit a few seconds after the last browser tab is closed.
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    let source: EventSource | null = null;
    const connect = () => {
      if (source) return;
      source = new EventSource('/api/session');
    };
    const disconnect = () => {
      if (!source) return;
      source.close();
      source = null;
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) connect();
    };
    connect();
    window.addEventListener('pagehide', disconnect);
    window.addEventListener('beforeunload', disconnect);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('pagehide', disconnect);
      window.removeEventListener('beforeunload', disconnect);
      window.removeEventListener('pageshow', onPageShow);
      disconnect();
    };
  }, []);

  const clearInspectorTimer = useCallback(() => {
    if (inspectorTimerRef.current !== null) {
      window.clearTimeout(inspectorTimerRef.current);
      inspectorTimerRef.current = null;
    }
  }, []);

  const stopInspectorLoading = useCallback(() => {
    clearInspectorTimer();
    setInspectorLoading(false);
    setInspectorPending(null);
    const { open, entries, index } = inspectorStateRef.current;
    if (open && !entries[index]) {
      setInspectorOpen(false);
    }
  }, [clearInspectorTimer]);

  const resetScope = useCallback((repoRoot: string, viewedScopeKey: string, files: Change[]) => {
    diffLoadingRef.current.clear();
    cardNodesRef.current.clear();
    setDiffCache({});
    setActiveFileIndex(files.length ? 0 : null);
    const { viewed, invalidatedCount } = loadViewedFiles(repoRoot, viewedScopeKey, files);
    setViewedFiles(viewed);
    const collapsed = new Set<number>();
    files.forEach((file, idx) => {
      if (viewed.has(file.after ?? file.before ?? '')) collapsed.add(idx);
    });
    setCollapsedFiles(collapsed);
    if (mainPaneRef.current) mainPaneRef.current.scrollTop = 0;
    return invalidatedCount;
  }, []);

  const loadComparison = useCallback(async (
    activeRepo: RepoSession,
    nextBase: string,
    nextHead: string,
    options?: { prTab?: PrTab; prCommitFrom?: string | null; prCommitRev?: string | null },
  ) => {
    const req = ++reviewReqRef.current;
    setBaseRef(nextBase);
    setHeadRef(nextHead);
    setPrCommit(null);
    setPrCommitRange(null);
    setPrTab(options?.prTab ?? 'files');
    setNewPrCommitRevisions(new Set());
    saveLastReview({
      path: activeRepo.root,
      mode: 'pr',
      baseRef: nextBase,
      headRef: nextHead,
      repoCurrentRef: activeRepo.currentRef,
      historyRef,
      commit: commitRange?.to.revision ?? commit?.revision,
      commitFrom: commitRange?.from.revision,
    });
    showStatus('PR 差分を読み込み中…');
    try {
      const cmp = await api.compare(activeRepo.id, nextBase, nextHead);
      if (req !== reviewReqRef.current) return;
      setComparison(cmp);
      if (options?.prCommitFrom && options?.prCommitRev && options.prCommitFrom !== options.prCommitRev) {
        try {
          const range = await api.getCommitRange(activeRepo.id, options.prCommitFrom, options.prCommitRev);
          if (req !== reviewReqRef.current) return;
          setPrCommitRange(range);
          setPrTab(options?.prTab ?? 'files');
          resetScope(activeRepo.root, rangeCommentScopeKey(range), range.files);
          showStatus('');
          return;
        } catch {
          // Fall back to full PR comparison if the range is no longer reachable.
        }
      } else if (options?.prCommitRev) {
        try {
          const detail = await api.getCommit(activeRepo.id, options.prCommitRev);
          if (req !== reviewReqRef.current) return;
          setPrCommit(detail);
          setPrTab(options?.prTab ?? 'files');
          resetScope(activeRepo.root, `commit:${detail.revision}`, detail.files);
          showStatus('');
          return;
        } catch {
          // Fall back to full PR comparison if the commit is no longer reachable.
        }
      }
      resetScope(activeRepo.root, `pr:${cmp.base.ref}..${cmp.head.ref}`, cmp.files);
      showStatus('');
    } catch (error) {
      if (req !== reviewReqRef.current) return;
      setComparison(null);
      resetScope(activeRepo.root, '', []);
      showError(error);
    }
  }, [commit?.revision, commitRange?.from.revision, commitRange?.to.revision, historyRef, resetScope, showError, showStatus]);

  const pullRequests = usePullRequests(repo?.id ?? null);
  const shownPullRequest = useMemo(
    () => pullRequestOf(pullRequests.list.items, baseRef, headRef),
    [baseRef, headRef, pullRequests.list.items],
  );

  const openPullRequest = useCallback(async (number: number) => {
    if (!repo) return;
    const req = ++reviewReqRef.current;
    showStatus(`PR #${number} を開いています…`);
    try {
      const opened = await api.openPullRequest(repo.id, number, { latest: false });
      const loadedRefs = await api.listRefs(repo.id);
      if (req !== reviewReqRef.current) return;
      setRefs(loadedRefs);
      setMode('pr');
      setFileFilter('');
      await loadComparison(repo, opened.baseRef, opened.headRef);
      void pullRequests.refresh();
    } catch (error) {
      if (req === reviewReqRef.current) showError(error);
    }
  }, [loadComparison, pullRequests.refresh, repo, showError, showStatus]);

  const openPrCommit = useCallback(async (revision: string) => {
    if (!repo) return;
    const req = ++reviewReqRef.current;
    showStatus('コミットの差分を読み込み中…');
    try {
      const detail = await api.getCommit(repo.id, revision);
      if (req !== reviewReqRef.current) return;
      setPrCommitRange(null);
      setPrCommit(detail);
      setPrTab('files');
      setNewPrCommitRevisions(prev => (prev.size ? new Set() : prev));
      resetScope(repo.root, `commit:${detail.revision}`, detail.files);
      showStatus('');
    } catch (error) {
      if (req === reviewReqRef.current) showError(error);
    }
  }, [repo, resetScope, showError, showStatus]);

  const openPrCommitRange = useCallback(async (fromRev: string, toRev: string) => {
    if (!repo) return;
    if (fromRev === toRev) {
      await openPrCommit(toRev);
      return;
    }
    const req = ++reviewReqRef.current;
    showStatus('コミット区間の差分を読み込み中…');
    try {
      const range = await api.getCommitRange(repo.id, fromRev, toRev);
      if (req !== reviewReqRef.current) return;
      setPrCommit(null);
      setPrCommitRange(range);
      setPrTab('files');
      setNewPrCommitRevisions(prev => (prev.size ? new Set() : prev));
      resetScope(repo.root, rangeCommentScopeKey(range), range.files);
      showStatus('');
    } catch (error) {
      if (req === reviewReqRef.current) showError(error);
    }
  }, [openPrCommit, repo, resetScope, showError, showStatus]);

  const selectStandaloneCommit = useCallback(async (activeRepo: RepoSession, ref: string, currentHistoryRef: string) => {
    const req = ++reviewReqRef.current;
    showStatus('コミットを読み込み中…');
    try {
      const detail = await api.getCommit(activeRepo.id, ref);
      if (req !== reviewReqRef.current) return false;
      setCommitRange(null);
      setCommit(detail);
      commitAnchorRef.current = detail.revision;
      resetScope(activeRepo.root, `commit:${detail.revision}`, detail.files);
      saveLastReview({
        path: activeRepo.root,
        mode: 'commit',
        baseRef,
        headRef,
        repoCurrentRef: activeRepo.currentRef,
        historyRef: currentHistoryRef,
        commit: detail.revision,
      });
      showStatus('');
      return true;
    } catch (error) {
      if (req === reviewReqRef.current) showError(error);
      return false;
    }
  }, [baseRef, headRef, resetScope, showError, showStatus]);

  const selectStandaloneCommitRange = useCallback(async (
    activeRepo: RepoSession,
    fromRev: string,
    toRev: string,
    currentHistoryRef: string,
  ) => {
    if (fromRev === toRev) {
      return selectStandaloneCommit(activeRepo, toRev, currentHistoryRef);
    }
    const req = ++reviewReqRef.current;
    showStatus('コミット区間の差分を読み込み中…');
    try {
      const range = await api.getCommitRange(activeRepo.id, fromRev, toRev);
      if (req !== reviewReqRef.current) return false;
      setCommit(null);
      setCommitRange(range);
      if (!commitAnchorRef.current) {
        commitAnchorRef.current = range.from.revision;
      }
      resetScope(activeRepo.root, rangeCommentScopeKey(range), range.files);
      saveLastReview({
        path: activeRepo.root,
        mode: 'commit',
        baseRef,
        headRef,
        repoCurrentRef: activeRepo.currentRef,
        historyRef: currentHistoryRef,
        commitFrom: range.from.revision,
        commit: range.to.revision,
      });
      showStatus('');
      return true;
    } catch (error) {
      if (req === reviewReqRef.current) showError(error);
      return false;
    }
  }, [baseRef, headRef, resetScope, selectStandaloneCommit, showError, showStatus]);

  const changeHistory = useCallback(async (
    activeRepo: RepoSession,
    nextRef: string,
    preferredCommit?: string,
    preferredCommitFrom?: string,
  ) => {
    const req = ++historyReqRef.current;
    const revReq = ++reviewReqRef.current;
    historyLoadingRef.current = true;
    setLoadingHistory(true);
    setHistoryRef(nextRef);
    setHistory([]);
    setNewHistoryRevisions(new Set());
    setMoreHistory(false);
    setCommit(null);
    setCommitRange(null);
    commitAnchorRef.current = null;
    resetScope(activeRepo.root, '', []);
    showStatus('コミットを読み込み中…');
    try {
      const { entries, more } = await api.listCommits(activeRepo.id, 0, nextRef || undefined);
      if (req !== historyReqRef.current || revReq !== reviewReqRef.current) return;
      setHistory(entries);
      setMoreHistory(more);
      historyLoadingRef.current = false;
      setLoadingHistory(false);
      if (preferredCommitFrom && preferredCommit && preferredCommitFrom !== preferredCommit) {
        const ok = await selectStandaloneCommitRange(activeRepo, preferredCommitFrom, preferredCommit, nextRef);
        if (ok || req !== historyReqRef.current) return;
      }
      if (preferredCommit) {
        const ok = await selectStandaloneCommit(activeRepo, preferredCommit, nextRef);
        if (ok || req !== historyReqRef.current) return;
      }
      if (entries.length) {
        await selectStandaloneCommit(activeRepo, nextRef ? entries[0].revision : 'HEAD', nextRef);
      } else {
        saveLastReview({
          path: activeRepo.root,
          mode: 'commit',
          baseRef,
          headRef,
          repoCurrentRef: activeRepo.currentRef,
          historyRef: nextRef,
        });
        showStatus('この履歴にはコミットがありません。');
      }
    } catch (error) {
      if (req === historyReqRef.current) {
        historyLoadingRef.current = false;
        setLoadingHistory(false);
        showError(error);
      }
    }
  }, [baseRef, headRef, resetScope, selectStandaloneCommit, selectStandaloneCommitRange, showError, showStatus]);

  const loadMoreHistory = useCallback(async () => {
    if (!repo || historyLoadingRef.current) return;
    const req = historyReqRef.current;
    historyLoadingRef.current = true;
    setLoadingHistory(true);
    try {
      const { entries, more } = await api.listCommits(repo.id, history.length, historyRef || undefined);
      if (req !== historyReqRef.current) return;
      setHistory(prev => [...prev, ...entries]);
      setMoreHistory(more);
    } catch (error) {
      if (req === historyReqRef.current) showError(error);
    } finally {
      if (req === historyReqRef.current) {
        historyLoadingRef.current = false;
        setLoadingHistory(false);
      }
    }
  }, [history.length, historyRef, repo, showError]);

  const openRepository = useCallback(async (
    path: string,
    previous: SavedReviewState = {},
    prOptions?: { prTab?: PrTab; prCommitFrom?: string | null; prCommitRev?: string | null },
  ) => {
    const req = ++repoReqRef.current;
    const opened = await api.openRepository(path);
    if (req !== repoReqRef.current) return;

    clearInspectorTimer();
    navigateAbortRef.current?.abort();
    navigateAbortRef.current = null;
    diagramAbortRef.current?.abort();
    diagramAbortRef.current = null;
    setDiagramData(null);
    setDiagramError('');
    setDiagramLoading(false);
    setFocusedDiagramNodeId(null);
    ++inspectorReqRef.current;
    setInspectorOpen(false);
    setInspectorLoading(false);
    setInspectorPending(null);
    setInspectorEntries([]);
    setInspectorIndex(-1);
    fileLinesCacheRef.current.clear();
    setSidebarOpen(true);
    setFileFilter('');
    setComparison(null);
    setPrCommit(null);
    setPrCommitRange(null);
    setNewPrCommitRevisions(new Set());
    setCommit(null);
    setCommitRange(null);
    commitAnchorRef.current = null;
    setHistory([]);
    setNewHistoryRevisions(new Set());
    analysis.resetForRepo();

    setRepo(opened);
    setRecentPaths(rememberRepository(opened.root));

    const loadedRefs = await api.listRefs(opened.id).catch(() => [] as GitRef[]);
    if (req !== repoReqRef.current) return;
    setRefs(loadedRefs);

    const hasRef = (id?: string) => Boolean(id) && loadedRefs.some(r => r.id === id);
    const branchChanged = previous.repoCurrentRef !== undefined && previous.repoCurrentRef !== opened.currentRef;
    const restoredBase = branchChanged ? undefined : previous.baseRef;
    const restoredHead = branchChanged ? undefined : previous.headRef;
    const restoredMode = branchChanged ? undefined : previous.mode;
    const defaultBase = hasRef(restoredBase) ? restoredBase! : (opened.defaultBase ?? loadedRefs[0]?.id ?? '');
    const defaultHead = hasRef(restoredHead)
      ? restoredHead!
      : (opened.currentRef ?? loadedRefs.find(r => r.id !== defaultBase)?.id ?? defaultBase);
    const nextHistoryRef = hasRef(previous.historyRef) ? previous.historyRef! : '';

    setBaseRef(defaultBase);
    setHeadRef(defaultHead);
    setHistoryRef(nextHistoryRef);

    const preferredMode: ReviewMode = restoredMode === 'pr' || restoredMode === 'commit'
      ? restoredMode
      : (defaultBase && defaultHead && defaultBase !== defaultHead ? 'pr' : 'commit');

    if (preferredMode === 'pr' && defaultBase && defaultHead) {
      setMode('pr');
      await loadComparison(opened, defaultBase, defaultHead, prOptions);
    } else {
      setMode('commit');
      await changeHistory(opened, nextHistoryRef, previous.commit, previous.commitFrom);
    }
  }, [analysis, changeHistory, clearInspectorTimer, loadComparison]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const previous = loadLastReview() ?? {};
      const fromUrl = parseRouteUrl(window.location.search);
      const serverConfig = await api.getConfig().catch(() => ({ defaultRepoPath: null }));
      if (cancelled) return;

      const hasExplicitUrl = Object.keys(fromUrl).length > 0;
      const defaultPath = serverConfig.defaultRepoPath;
      const initialPath = (!hasExplicitUrl && defaultPath)
        ? defaultPath
        : (typeof previous.path === 'string' ? previous.path : (defaultPath ?? recentRepositories()[0]));

      if (!initialPath) return;

      const reusePrevious = previous.path === initialPath;
      const hasExplicitRefUrl = Boolean(fromUrl.mode || fromUrl.baseRef || fromUrl.headRef);
      const merged: SavedReviewState = {
        ...(reusePrevious ? previous : {}),
        path: initialPath,
        ...(hasExplicitRefUrl ? { repoCurrentRef: undefined } : {}),
        ...(fromUrl.mode ? { mode: fromUrl.mode } : {}),
        ...(fromUrl.baseRef ? { baseRef: fromUrl.baseRef } : {}),
        ...(fromUrl.headRef ? { headRef: fromUrl.headRef } : {}),
        ...(fromUrl.historyRef ? { historyRef: fromUrl.historyRef } : {}),
        ...(fromUrl.commitRev ? { commit: fromUrl.commitRev, commitFrom: fromUrl.commitFrom } : {}),
      };

      try {
        await openRepository(initialPath, merged, {
          prTab: fromUrl.prTab,
          prCommitFrom: fromUrl.prCommitFrom ?? null,
          prCommitRev: fromUrl.prCommitRev ?? null,
        });
      } catch (error) {
        if (!cancelled) showError(error);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Run only once on initial mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ensureDiff = useCallback((index: number) => {
    if (!repo) return;
    const file = activeSet.files[index];
    if (!file || diffLoadingRef.current.has(index)) return;
    if (diffCache[index]?.status === 'loaded') return;

    diffLoadingRef.current.add(index);
    const req = reviewReqRef.current;
    setDiffCache(prev => ({ ...prev, [index]: { status: 'loading' } }));

    const left = activeSet.leftRevision && file.before
      ? { revision: activeSet.leftRevision, path: file.before }
      : null;
    const right = activeSet.rightRevision && file.after
      ? { revision: activeSet.rightRevision, path: file.after }
      : null;

    void api.fileDiff(repo.id, left, right).then(data => {
      diffLoadingRef.current.delete(index);
      if (req !== reviewReqRef.current) return;
      setDiffCache(prev => ({ ...prev, [index]: { status: 'loaded', data } }));
    }).catch(error => {
      diffLoadingRef.current.delete(index);
      if (req !== reviewReqRef.current) return;
      setDiffCache(prev => ({
        ...prev,
        [index]: { status: 'error', error: error instanceof Error ? error.message : String(error) },
      }));
    });
  }, [activeSet.files, activeSet.leftRevision, activeSet.rightRevision, diffCache, repo]);

  const registerCardNode = useCallback((index: number, node: HTMLElement | null) => {
    if (node) cardNodesRef.current.set(index, node);
    else cardNodesRef.current.delete(index);
  }, []);

  const jumpToFile = useCallback((index: number) => {
    if (prTab !== 'files') {
      if (prTab === 'commits') setNewPrCommitRevisions(prev => (prev.size ? new Set() : prev));
      setPrTab('files');
    }
    setCollapsedFiles(prev => {
      if (!prev.has(index)) return prev;
      const next = new Set(prev);
      next.delete(index);
      return next;
    });
    ensureDiff(index);
    setActiveFileIndex(index);
    window.requestAnimationFrame(() => {
      const container = mainPaneRef.current;
      const card = cardNodesRef.current.get(index);
      if (!container || !card) return;
      const containerRect = container.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const top = cardRect.top - containerRect.top + container.scrollTop - 12;
      container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    });
  }, [ensureDiff, mode, prTab]);

  const scrollToThreadElement = useCallback((threadId: string): boolean => {
    const container = mainPaneRef.current;
    if (!container) return false;
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(threadId)
      : threadId.replace(/["\\]/g, '\\$&');
    const el = container.querySelector<HTMLElement>(`[data-thread-id="${escaped}"]`);
    if (!el) return false;
    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const top = elRect.top - containerRect.top + container.scrollTop - Math.max(48, (container.clientHeight - elRect.height) / 3);
    container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    el.classList.remove('jump-highlight');
    void el.offsetWidth;
    el.classList.add('jump-highlight');
    window.setTimeout(() => el.classList.remove('jump-highlight'), 1400);
    return true;
  }, []);

  const flashWhenVisible = useCallback((container: HTMLElement, element: HTMLElement, options?: { rootMargin?: string }) => {
    jumpHighlightCleanupRef.current?.();
    let observer: IntersectionObserver | null = null;
    let waitTimer: number | null = null;
    let clearTimer: number | null = null;
    let triggered = false;

    const cleanup = () => {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (waitTimer !== null) {
        window.clearTimeout(waitTimer);
        waitTimer = null;
      }
      if (clearTimer !== null) {
        window.clearTimeout(clearTimer);
        clearTimer = null;
      }
      element.classList.remove('jump-highlight');
      if (jumpHighlightCleanupRef.current === cleanup) {
        jumpHighlightCleanupRef.current = null;
      }
    };

    const triggerFlash = () => {
      if (triggered) return;
      triggered = true;
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (waitTimer !== null) {
        window.clearTimeout(waitTimer);
        waitTimer = null;
      }
      element.classList.remove('jump-highlight');
      void element.offsetWidth;
      element.classList.add('jump-highlight');
      clearTimer = window.setTimeout(() => {
        clearTimer = null;
        element.classList.remove('jump-highlight');
        if (jumpHighlightCleanupRef.current === cleanup) {
          jumpHighlightCleanupRef.current = null;
        }
      }, 2200);
    };

    jumpHighlightCleanupRef.current = cleanup;

    if (typeof IntersectionObserver === 'undefined') {
      triggerFlash();
      return;
    }

    observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        triggerFlash();
      }
    }, {
      root: container,
      rootMargin: options?.rootMargin ?? '0px',
      threshold: 0.2,
    });
    observer.observe(element);

    // Stop observing if the user interrupts scrolling before the target enters view.
    waitTimer = window.setTimeout(() => {
      waitTimer = null;
      if (!triggered) cleanup();
    }, 3000);
  }, []);

  useEffect(() => {
    if (prTab !== 'files') {
      jumpHighlightCleanupRef.current?.();
    }
  }, [prTab]);

  useEffect(() => () => {
    jumpHighlightCleanupRef.current?.();
  }, []);

  const scrollToDiffLineInCard = useCallback((fileIndex: number, side: DiagramSide, line: number): boolean => {
    const container = mainPaneRef.current;
    const card = cardNodesRef.current.get(fileIndex);
    if (!container || !card) return false;
    let targetEl = card.querySelector<HTMLElement>(`[data-diff-line="${side}:${line}"]`);
    if (!targetEl && side === 'before') {
      targetEl = card.querySelector<HTMLElement>(`[data-diff-before="${line}"]`);
    }
    if (!targetEl) {
      // If the exact declaration line is outside diff hunks, scroll to the file card and highlight its header.
      const cardRect = card.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      const top = cardRect.top - containerRect.top + container.scrollTop - 12;
      container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
      const headerEl = card.querySelector<HTMLElement>('.file-card-header') ?? card;
      flashWhenVisible(container, headerEl);
      return true;
    }
    const containerRect = container.getBoundingClientRect();
    const elRect = targetEl.getBoundingClientRect();
    const top = elRect.top - containerRect.top + container.scrollTop - Math.max(64, (container.clientHeight - elRect.height) / 3);
    container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    flashWhenVisible(container, targetEl, { rootMargin: '-44px 0px -12px 0px' });
    return true;
  }, [flashWhenVisible]);

  useEffect(() => {
    const pending = pendingDiffLineJumpRef.current;
    if (!pending || prTab !== 'files') return;
    if (diffCache[pending.fileIndex]?.status !== 'loaded') return;
    const target = pending;
    window.requestAnimationFrame(() => {
      if (scrollToDiffLineInCard(target.fileIndex, target.side, target.line)) {
        if (pendingDiffLineJumpRef.current === target) {
          pendingDiffLineJumpRef.current = null;
        }
      }
    });
  }, [diffCache, prTab, scrollToDiffLineInCard]);

  const jumpToDiffFromDiagram = useCallback((target: DiagramInspectTarget) => {
    const idx = activeSet.files.findIndex(f =>
      target.side === 'before'
        ? f.before === target.source.path || f.after === target.source.path
        : f.after === target.source.path || f.before === target.source.path,
    );
    if (idx < 0) {
      showStatus(`「${target.symbol}」のファイルは、この差分に含まれていません。左クリックするとコードを表示できます。`, 'warning');
      return;
    }
    const targetLine = target.position.line + 1;
    pendingDiffLineJumpRef.current = { fileIndex: idx, side: target.side, line: targetLine };
    if (prTab !== 'files') {
      setPrTab('files');
    }
    setCollapsedFiles(prev => {
      if (!prev.has(idx)) return prev;
      const next = new Set(prev);
      next.delete(idx);
      return next;
    });
    ensureDiff(idx);
    setActiveFileIndex(idx);
    window.requestAnimationFrame(() => {
      const pending = pendingDiffLineJumpRef.current;
      if (!pending || pending.fileIndex !== idx) return;
      if (diffCache[idx]?.status === 'loaded') {
        if (scrollToDiffLineInCard(idx, target.side, targetLine)) {
          pendingDiffLineJumpRef.current = null;
        }
      } else {
        const container = mainPaneRef.current;
        const card = cardNodesRef.current.get(idx);
        if (container && card) {
          const containerRect = container.getBoundingClientRect();
          const cardRect = card.getBoundingClientRect();
          const top = cardRect.top - containerRect.top + container.scrollTop - 12;
          container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
        }
      }
    });
  }, [activeSet.files, diffCache, ensureDiff, prTab, scrollToDiffLineInCard, showStatus]);

  useEffect(() => {
    const pending = pendingThreadJumpRef.current;
    if (!pending || prTab !== 'files') return;
    if (pending.expectedScopeKey && activeSet.viewedScopeKey !== pending.expectedScopeKey) return;
    const idx = activeSet.files.findIndex(f => (f.after ?? f.before ?? '') === pending.filePath);
    if (idx < 0) {
      if (!pending.expectedScopeKey || activeSet.viewedScopeKey === pending.expectedScopeKey) {
        pendingThreadJumpRef.current = null;
      }
      return;
    }
    setCollapsedFiles(prev => {
      if (!prev.has(idx)) return prev;
      const next = new Set(prev);
      next.delete(idx);
      return next;
    });
    setActiveFileIndex(idx);
    if (diffCache[idx]?.status !== 'loaded') {
      ensureDiff(idx);
      return;
    }
    pendingThreadJumpRef.current = null;
    window.requestAnimationFrame(() => {
      if (scrollToThreadElement(pending.threadId)) return;
      const container = mainPaneRef.current;
      const card = cardNodesRef.current.get(idx);
      if (!container || !card) return;
      const containerRect = container.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const top = cardRect.top - containerRect.top + container.scrollTop - 12;
      container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    });
  }, [activeSet.files, activeSet.viewedScopeKey, diffCache, ensureDiff, prTab, scrollToThreadElement]);

  const jumpToThread = useCallback((thread: ReviewThread) => {
    const visibleHere = isThreadVisibleInView(thread, currentDiffView);
    const localIdx = visibleHere
      ? activeSet.files.findIndex(f => (f.after ?? f.before ?? '') === thread.path)
      : -1;

    if (localIdx >= 0) {
      if (prTab !== 'files') {
        if (prTab === 'commits') setNewPrCommitRevisions(prev => (prev.size ? new Set() : prev));
        setPrTab('files');
      }
      setCollapsedFiles(prev => {
        if (!prev.has(localIdx)) return prev;
        const next = new Set(prev);
        next.delete(localIdx);
        return next;
      });
      ensureDiff(localIdx);
      setActiveFileIndex(localIdx);
      pendingThreadJumpRef.current = { filePath: thread.path, threadId: thread.id };
      window.requestAnimationFrame(() => {
        if (scrollToThreadElement(thread.id)) {
          pendingThreadJumpRef.current = null;
          return;
        }
        const container = mainPaneRef.current;
        const card = cardNodesRef.current.get(localIdx);
        if (!container || !card) return;
        const containerRect = container.getBoundingClientRect();
        const cardRect = card.getBoundingClientRect();
        const top = cardRect.top - containerRect.top + container.scrollTop - 12;
        container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
      });
      return;
    }

    const origin = thread.origin;
    if (!repo || !origin) return;

    pendingThreadJumpRef.current = {
      filePath: thread.path,
      threadId: thread.id,
      expectedScopeKey: origin.scopeKey,
    };

    const targetBase = origin.baseRef || baseRef;
    const targetHead = origin.headRef || headRef;
    const matchesCurrentComparison = Boolean(
      comparison &&
      (!origin.baseRef || comparison.base.ref === origin.baseRef) &&
      (!origin.headRef || comparison.head.ref === origin.headRef),
    );

    if (origin.commitFrom && origin.commitTo && origin.commitFrom !== origin.commitTo) {
      if (matchesCurrentComparison) {
        if (mode !== 'pr') setMode('pr');
        void openPrCommitRange(origin.commitFrom, origin.commitTo);
      } else if (targetBase && targetHead) {
        if (mode !== 'pr') setMode('pr');
        void loadComparison(repo, targetBase, targetHead, {
          prTab: 'files',
          prCommitFrom: origin.commitFrom,
          prCommitRev: origin.commitTo,
        });
      } else {
        if (mode !== 'commit') setMode('commit');
        setPrTab('files');
        void selectStandaloneCommitRange(repo, origin.commitFrom, origin.commitTo, historyRef);
      }
      return;
    }

    if (origin.commitRev) {
      if (matchesCurrentComparison) {
        if (mode !== 'pr') setMode('pr');
        void openPrCommit(origin.commitRev);
      } else if (targetBase && targetHead) {
        if (mode !== 'pr') setMode('pr');
        void loadComparison(repo, targetBase, targetHead, {
          prTab: 'files',
          prCommitRev: origin.commitRev,
        });
      } else {
        if (mode !== 'commit') setMode('commit');
        setPrTab('files');
        void selectStandaloneCommit(repo, origin.commitRev, historyRef);
      }
      return;
    }

    if (origin.mode === 'pr' && origin.baseRef && origin.headRef) {
      if (mode !== 'pr') setMode('pr');
      if (comparison && comparison.base.ref === origin.baseRef && comparison.head.ref === origin.headRef) {
        setPrCommit(null);
        setPrCommitRange(null);
        setPrTab('files');
        resetScope(repo.root, `pr:${comparison.base.ref}..${comparison.head.ref}`, comparison.files);
      } else {
        void loadComparison(repo, origin.baseRef, origin.headRef, { prTab: 'files' });
      }
    }
  }, [
    activeSet.files,
    baseRef,
    comparison,
    currentDiffView,
    ensureDiff,
    headRef,
    historyRef,
    loadComparison,
    mode,
    openPrCommit,
    openPrCommitRange,
    prTab,
    repo,
    resetScope,
    scrollToThreadElement,
    selectStandaloneCommit,
    selectStandaloneCommitRange,
  ]);

  const handleToggleCollapse = useCallback((index: number) => {
    setCollapsedFiles(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
        ensureDiff(index);
      } else {
        next.add(index);
      }
      return next;
    });
  }, [ensureDiff]);

  const handleToggleViewed = useCallback((index: number, filePath: string, checked: boolean) => {
    setViewedFiles(prev => {
      const next = new Set(prev);
      if (checked) next.add(filePath);
      else next.delete(filePath);
      if (repo) saveViewedFiles(repo.root, activeSet.viewedScopeKey, next, activeSet.files);
      return next;
    });
    setCollapsedFiles(prev => {
      const next = new Set(prev);
      if (checked) next.add(index);
      else {
        next.delete(index);
        ensureDiff(index);
      }
      return next;
    });
  }, [activeSet.viewedScopeKey, activeSet.files, ensureDiff, repo]);

  const allCollapsed = activeSet.files.length > 0 && collapsedFiles.size >= activeSet.files.length;

  const handleToggleCollapseAll = useCallback(() => {
    if (allCollapsed) {
      setCollapsedFiles(new Set());
      for (let i = 0; i < Math.min(12, activeSet.files.length); i++) ensureDiff(i);
    } else {
      setCollapsedFiles(new Set(activeSet.files.map((_, idx) => idx)));
    }
  }, [activeSet.files, allCollapsed, ensureDiff]);

  const handleLayoutChange = useCallback((next: DiffLayout) => {
    saveDiffLayout(next);
    setLayoutState(next);
  }, []);

  const handleToggleLayout = useCallback(() => {
    setLayoutState(prev => {
      const next: DiffLayout = prev === 'split' ? 'unified' : 'split';
      saveDiffLayout(next);
      return next;
    });
  }, []);

  const handleModeChange = useCallback(async (nextMode: ReviewMode) => {
    if (!repo || mode === nextMode) return;
    if (mode === 'pr' && prTab === 'commits') {
      setNewPrCommitRevisions(prev => (prev.size ? new Set() : prev));
    }
    setMode(nextMode);
    setFileFilter('');
    if (nextMode === 'pr') {
      if (baseRef && headRef) {
        await loadComparison(repo, baseRef, headRef);
      } else {
        resetScope(repo.root, '', []);
      }
    } else {
      if (prTab === 'commits') setPrTab('files');
      await changeHistory(
        repo,
        historyRef,
        commitRange?.to.revision ?? commit?.revision,
        commitRange?.from.revision,
      );
    }
  }, [baseRef, changeHistory, commit?.revision, commitRange?.from.revision, commitRange?.to.revision, headRef, historyRef, loadComparison, mode, prTab, repo, resetScope]);

  const handleSubmitReview = useCallback(async (decision: ReviewDecision, summary: string): Promise<boolean> => {
    const submittedCount = countPendingMessages(threads);
    const markdown = formatReviewForAI(threads, {
      decision,
      summary,
      scopeLabel: activeSet.scopeLabel,
      outdatedThreadIds,
    });
    if (submittedCount > 0) {
      updateThreads(prev => submitPendingComments(prev));
    }
    try {
      await navigator.clipboard.writeText(markdown);
      const label = decision === 'request_changes' ? 'Request changes' : 'Comment';
      const countPart = submittedCount > 0 ? ` · Pending ${submittedCount}件` : '';
      showStatus(`レビュー（${label}${countPart}）を確定し、AI 向け Markdown をコピーしました。`);
      return true;
    } catch {
      showStatus('レビューを確定しましたが、クリップボードへのコピーに失敗しました。', 'warning');
      return true;
    }
  }, [activeSet.scopeLabel, outdatedThreadIds, showStatus, threads, updateThreads]);

  const handleCloseAllComments = useCallback(() => {
    if (bulkClosableCount === 0) return;
    updateThreads(prev => closeAllExceptPending(prev));
    showStatus(`Pending を除くスレッド ${bulkClosableCount} 件を Close にしました。`);
  }, [bulkClosableCount, showStatus, updateThreads]);

  const handleDeleteAllComments = useCallback(() => {
    if (bulkDeletableCount === 0) return;
    if (!window.confirm(`このリポジトリのスレッドのうち、Pending を除く ${bulkDeletableCount} 件を削除しますか？`)) return;
    updateThreads(prev => deleteAllExceptPending(prev));
    showStatus(`Pending を除くスレッド ${bulkDeletableCount} 件を削除しました。`);
  }, [bulkDeletableCount, showStatus, updateThreads]);

  const handleResetPrCommit = useCallback(() => {
    if (!repo || !comparison) return;
    setPrCommit(null);
    setPrCommitRange(null);
    setPrTab('files');
    resetScope(repo.root, `pr:${comparison.base.ref}..${comparison.head.ref}`, comparison.files);
  }, [comparison, repo, resetScope]);

  const handleResetCommitRange = useCallback(() => {
    if (!repo || !commitRange) return;
    void selectStandaloneCommit(repo, commitRange.to.revision, historyRef);
  }, [commitRange, historyRef, repo, selectStandaloneCommit]);

  const handleSelectSidebarCommit = useCallback((rev: string, extendRange = false) => {
    if (!repo) return;
    if (extendRange) {
      const anchor = commitAnchorRef.current ?? commit?.revision ?? commitRange?.from.revision ?? null;
      if (anchor && anchor !== rev) {
        void selectStandaloneCommitRange(repo, anchor, rev, historyRef);
        return;
      }
    }
    void selectStandaloneCommit(repo, rev, historyRef);
  }, [commit?.revision, commitRange?.from.revision, historyRef, repo, selectStandaloneCommit, selectStandaloneCommitRange]);

  const handleRefreshRepo = useCallback(async () => {
    if (!repo || refreshing) return;
    setRefreshing(true);
    try {
      void pullRequests.refresh();
      const shownNumber = mode === 'pr' ? fetchedPullRequestNumber(headRef) : null;
      const latest = shownNumber === null ? null : await api.openPullRequest(repo.id, shownNumber, { latest: true });
      const nextHead = latest?.headRef ?? headRef;
      const nextBase = latest && fetchedPullRequestNumber(baseRef) === shownNumber ? latest.baseRef : baseRef;
      const [loadedRefs] = await Promise.all([
        api.listRefs(repo.id).catch(() => refs),
        watcher.syncBaseline(),
      ]);
      setRefs(loadedRefs);

      if (mode === 'pr' && nextBase && nextHead) {
        const prevShas = new Set((comparison?.commits ?? []).map(c => c.revision));
        const req = ++reviewReqRef.current;
        const cmp = await api.compare(repo.id, nextBase, nextHead);
        if (req !== reviewReqRef.current) return;
        setBaseRef(nextBase);
        setHeadRef(nextHead);
        const added = computeNewRevisions(prevShas, cmp.commits);
        setComparison(cmp);
        setNewPrCommitRevisions(added);
        let invalidated = 0;
        if (!prCommit && !prCommitRange) {
          invalidated = resetScope(repo.root, `pr:${cmp.base.ref}..${cmp.head.ref}`, cmp.files);
        }
        const details: string[] = [];
        if (added.size > 0) details.push(`新規コミット ${added.size} 件`);
        if (invalidated > 0) details.push(`差分が変わった ${invalidated} 件の確認済みを解除`);
        showStatus(details.length > 0
          ? `最新の状態に更新しました（${details.join(' · ')}）。`
          : '最新の状態に更新しました。');
      } else {
        const prevShas = new Set(history.map(c => c.revision));
        const req = ++historyReqRef.current;
        const { entries, more } = await api.listCommits(repo.id, 0, historyRef || undefined);
        if (req !== historyReqRef.current) return;
        const added = computeNewRevisions(prevShas, entries);
        setHistory(entries);
        setMoreHistory(more);
        setNewHistoryRevisions(added);
        if (!commit && !commitRange && entries.length) {
          await selectStandaloneCommit(repo, entries[0].revision, historyRef);
        }
        showStatus(added.size > 0
          ? `履歴を更新しました（新規コミット ${added.size} 件）。`
          : '最新の状態に更新しました。');
      }
    } catch (error) {
      showError(error);
    } finally {
      setRefreshing(false);
    }
  }, [
    baseRef,
    commit,
    commitRange,
    comparison?.commits,
    headRef,
    history,
    historyRef,
    mode,
    prCommit,
    prCommitRange,
    pullRequests.refresh,
    refreshing,
    refs,
    repo,
    resetScope,
    selectStandaloneCommit,
    showError,
    showStatus,
    watcher,
  ]);

  const navigateSymbol = useCallback(async (
    source: SourceRevision,
    position: SourcePosition,
    meta: { side: 'before' | 'after' | ''; symbol: string },
    navMode: NavigateMode = 'auto',
  ) => {
    if (!repo || !kotlinPath(source.path)) return;
    const req = ++inspectorReqRef.current;
    navigateAbortRef.current?.abort();
    const abortController = new AbortController();
    navigateAbortRef.current = abortController;
    clearInspectorTimer();
    const pending: InspectorPending = {
      side: meta.side,
      symbol: meta.symbol,
      sourceRevision: source.revision,
    };
    const isWarm = analysis.states[source.revision]?.status === 'ready';
    inspectorTimerRef.current = window.setTimeout(() => {
      inspectorTimerRef.current = null;
      if (req !== inspectorReqRef.current) return;
      setInspectorPending(pending);
      setInspectorLoading(true);
      setInspectorOpen(true);
    }, isWarm ? 180 : 120);

    if (!isWarm) {
      analysis.markRevisionPreparing(source.revision, '定義や参照元を探しています…');
    }
    analysis.refreshStatusSoon(400);

    try {
      const result = await api.navigate(repo.id, source, position, navMode, abortController.signal);
      if (navigateAbortRef.current === abortController) navigateAbortRef.current = null;
      analysis.markRevisionReady(source.revision);
      analysis.refreshStatusSoon(0);
      if (req !== inspectorReqRef.current) return;
      if (!result.targets.length) {
        stopInspectorLoading();
        const messages: Record<typeof result.kind, string> = {
          references: 'このリビジョンに参照元はありません。',
          implementations: navMode === 'hierarchy'
            ? 'このリビジョンに、対応する抽象・具体はありません。'
            : 'このリビジョンに実装（具体）はありません。',
          supertypes: navMode === 'hierarchy'
            ? 'このリビジョンに、対応する抽象・具体はありません。'
            : 'このリビジョンに親の型（抽象）はありません。',
          typeDefinition: 'このリビジョンでは型定義が見つかりませんでした。',
          definition: 'このリビジョンでは定義が見つかりませんでした。',
        };
        showStatus(messages[result.kind], result.kind === 'definition' || result.kind === 'typeDefinition' ? 'warning' : 'info');
        return;
      }
      const initialIdx = result.kind === 'references' ? firstPreferredReferenceIndex(result.targets) : 0;
      const first = result.targets[initialIdx];
      const cacheKey = `${first.revision}\0${first.path}`;
      let lines: string[] | undefined;
      if (
        result.initialFile &&
        result.initialFile.revision === first.revision &&
        result.initialFile.path === first.path &&
        result.initialFile.text !== null
      ) {
        lines = result.initialFile.text.split(/\r?\n/);
      } else {
        lines = fileLinesCacheRef.current.get(cacheKey);
      }
      if (!lines) {
        const file = await api.getFile(repo.id, first.revision, first.path);
        if (req !== inspectorReqRef.current) return;
        if (file.text === null) throw new NoticeError('このファイルはテキストではないため、表示できません。', 'warning');
        lines = file.text.split(/\r?\n/);
      }
      fileLinesCacheRef.current.delete(cacheKey);
      fileLinesCacheRef.current.set(cacheKey, lines);
      if (fileLinesCacheRef.current.size > 60) {
        const oldest = fileLinesCacheRef.current.keys().next().value;
        if (oldest !== undefined) fileLinesCacheRef.current.delete(oldest);
      }
      clearInspectorTimer();
      const entry: InspectorEntry = {
        kind: result.kind,
        ...pending,
        targets: result.targets,
        selectedTarget: initialIdx,
        lines,
        from: Math.max(0, first.line - 40),
        to: Math.min(lines.length, first.line + 45),
        scrollVersion: Date.now(),
      };
      setInspectorEntries(prev => [...prev.slice(0, inspectorStateRef.current.index + 1), entry]);
      setInspectorIndex(inspectorStateRef.current.index + 1);
      setInspectorLoading(false);
      setInspectorPending(null);
      setInspectorOpen(true);
      showStatus('');
    } catch (error) {
      if (navigateAbortRef.current === abortController) navigateAbortRef.current = null;
      if (abortController.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
      analysis.refreshStatusSoon(0);
      if (req !== inspectorReqRef.current) return;
      stopInspectorLoading();
      showError(error);
    }
  }, [analysis, clearInspectorTimer, repo, showError, showStatus, stopInspectorLoading]);

  const openDefinition = useCallback((
    source: SourceRevision,
    position: SourcePosition,
    meta: { side: 'before' | 'after' | ''; symbol: string },
    navMode: NavigateMode = 'auto',
  ) => {
    void navigateSymbol(source, position, meta, navMode);
  }, [navigateSymbol]);

  const handleNavigateCurrent = useCallback((navMode: NavigateMode) => {
    const entry = inspectorStateRef.current.entries[inspectorStateRef.current.index];
    const target = entry?.targets[entry.selectedTarget];
    if (!entry || !target) return;
    void navigateSymbol(
      { revision: target.revision, path: target.path },
      { line: target.line, character: target.character },
      { side: entry.side, symbol: entry.symbol },
      navMode,
    );
  }, [navigateSymbol]);

  const handleSelectCandidate = useCallback(async (candidateIdx: number) => {
    if (!repo) return;
    const entry = inspectorStateRef.current.entries[inspectorStateRef.current.index];
    if (!entry) return;
    const target = entry.targets[candidateIdx];
    if (!target) return;
    const req = ++inspectorReqRef.current;
    clearInspectorTimer();
    inspectorTimerRef.current = window.setTimeout(() => {
      inspectorTimerRef.current = null;
      if (req !== inspectorReqRef.current) return;
      setInspectorPending({ side: entry.side, symbol: target.path, sourceRevision: target.revision });
      setInspectorLoading(true);
    }, 180);

    try {
      const cacheKey = `${target.revision}\0${target.path}`;
      let lines = fileLinesCacheRef.current.get(cacheKey);
      if (!lines) {
        const file = await api.getFile(repo.id, target.revision, target.path);
        if (req !== inspectorReqRef.current) return;
        if (file.text === null) throw new NoticeError('定義のあるファイルはテキストではないため、表示できません。', 'warning');
        lines = file.text.split(/\r?\n/);
      }
      fileLinesCacheRef.current.delete(cacheKey);
      fileLinesCacheRef.current.set(cacheKey, lines);
      if (fileLinesCacheRef.current.size > 60) {
        const oldest = fileLinesCacheRef.current.keys().next().value;
        if (oldest !== undefined) fileLinesCacheRef.current.delete(oldest);
      }
      clearInspectorTimer();
      setInspectorEntries(prev => prev.map((item, idx) => (idx === inspectorStateRef.current.index
        ? {
          ...item,
          selectedTarget: candidateIdx,
          lines,
          from: Math.max(0, target.line - 40),
          to: Math.min(lines.length, target.line + 45),
          scrollVersion: Date.now(),
        }
        : item)));
      setInspectorLoading(false);
      setInspectorPending(null);
    } catch (error) {
      if (req !== inspectorReqRef.current) return;
      stopInspectorLoading();
      showError(error);
    }
  }, [clearInspectorTimer, repo, showError, stopInspectorLoading]);

  const handleCloseInspector = useCallback(() => {
    navigateAbortRef.current?.abort();
    navigateAbortRef.current = null;
    ++inspectorReqRef.current;
    clearInspectorTimer();
    setInspectorLoading(false);
    setInspectorPending(null);
    setInspectorOpen(false);
  }, [clearInspectorTimer]);

  const handleInspectorBack = useCallback(() => {
    if (inspectorStateRef.current.index <= 0) return;
    navigateAbortRef.current?.abort();
    navigateAbortRef.current = null;
    ++inspectorReqRef.current;
    clearInspectorTimer();
    setInspectorLoading(false);
    setInspectorPending(null);
    setInspectorIndex(prev => Math.max(0, prev - 1));
  }, [clearInspectorTimer]);

  const handleInspectorForward = useCallback(() => {
    const { entries, index } = inspectorStateRef.current;
    if (index >= entries.length - 1) return;
    navigateAbortRef.current?.abort();
    navigateAbortRef.current = null;
    ++inspectorReqRef.current;
    clearInspectorTimer();
    setInspectorLoading(false);
    setInspectorPending(null);
    setInspectorIndex(prev => Math.min(entries.length - 1, prev + 1));
  }, [clearInspectorTimer]);

  const handleExpandEarlier = useCallback(() => {
    setInspectorEntries(prev => prev.map((item, idx) => (idx === inspectorStateRef.current.index
      ? { ...item, from: Math.max(0, item.from - 120) }
      : item)));
  }, []);

  const handleExpandLater = useCallback(() => {
    setInspectorEntries(prev => prev.map((item, idx) => (idx === inspectorStateRef.current.index
      ? { ...item, to: Math.min(item.lines.length, item.to + 120) }
      : item)));
  }, []);

  const handleToggleSidebar = useCallback(() => {
    if (!repo) return;
    setSidebarOpen(prev => !prev);
  }, [repo]);

  const handleToggleInspector = useCallback(() => {
    if (!repo) return;
    if (inspectorStateRef.current.open) {
      handleCloseInspector();
    } else {
      setInspectorOpen(true);
    }
  }, [handleCloseInspector, repo]);

  const canSelectAfterDiagram = Boolean(
    activeSet.rightRevision && activeSet.files.some(f => kotlinPath(f.after)),
  );
  const canSelectBeforeDiagram = Boolean(
    activeSet.leftRevision &&
    activeSet.leftRevision !== activeSet.rightRevision &&
    activeSet.files.some(f => kotlinPath(f.before)),
  );

  useEffect(() => {
    if (diagramSide === 'before' && !canSelectBeforeDiagram && canSelectAfterDiagram) {
      setDiagramSide('after');
    } else if (diagramSide === 'after' && !canSelectAfterDiagram && canSelectBeforeDiagram) {
      setDiagramSide('before');
    }
  }, [canSelectAfterDiagram, canSelectBeforeDiagram, diagramSide]);

  useEffect(() => {
    setFocusedDiagramNodeId(null);
    setDiagramData(null);
    setDiagramError('');
  }, [activeSet.scopeKey]);

  const diagramRevision = diagramSide === 'before' ? activeSet.leftRevision : activeSet.rightRevision;
  const diagramOtherRevision = diagramSide === 'before' ? activeSet.rightRevision : activeSet.leftRevision;
  const diagramHasKotlinFiles = diagramSide === 'before' ? canSelectBeforeDiagram : canSelectAfterDiagram;
  const lspExpiry = analysis.targets
    .map(target => analysis.states[target.revision])
    .flatMap(state => state?.status === 'error' && state.failure.kind === 'lsp-expired' ? [state.failure] : [])[0];
  const lspPhase = (() => {
    const statuses = analysis.targets.map(target => analysis.states[target.revision]?.status);
    if (statuses.includes('updating')) return 'updating';
    if (lspExpiry) return lspExpiry.cause.kind;
    return statuses.includes('preparing') || statuses.includes('ready') ? 'available' : 'unknown';
  })();
  useEffect(() => {
    const announced = announcedLspPhaseRef.current;
    if (lspPhase === 'unknown' || lspPhase === announced) return;
    announcedLspPhaseRef.current = lspPhase;
    if (lspPhase === 'updating') showStatus('Kotlin LSP の使用期限が切れたため、最新版に自動で更新しています…', 'warning');
    else if (lspPhase === 'update-failed') showStatus('Kotlin LSP を自動で更新できませんでした。右上から対処方法を確認できます。', 'error');
    else if (lspPhase === 'pinned') showStatus('Kotlin LSP の使用期限が切れています。右上から対処方法を確認できます。', 'error');
    else if (announced !== 'available') showStatus('Kotlin LSP を最新版に更新しました。');
  }, [lspPhase, showStatus]);
  const ToastIcon = TOAST_ICONS[toast.tone];
  const diagramAnalysisState = diagramRevision ? analysis.states[diagramRevision] : undefined;
  const diagramReady = analysis.statusSynced && diagramAnalysisState?.status === 'ready';

  useEffect(() => {
    diagramAbortRef.current?.abort();
    diagramAbortRef.current = null;
    if (!repo || !diagramRevision || !diagramHasKotlinFiles || !diagramReady) {
      setDiagramLoading(false);
      return;
    }

    const controller = new AbortController();
    diagramAbortRef.current = controller;
    setDiagramLoading(true);
    setDiagramError('');

    const payloadFiles = activeSet.files
      .filter(f => kotlinPath(f.after) || kotlinPath(f.before))
      .map(f => ({ before: f.before, after: f.after, status: f.status }));

    void api.diagram(
      repo.id,
      {
        kind: 'class',
        side: diagramSide,
        revision: diagramRevision,
        otherRevision: diagramOtherRevision,
        files: payloadFiles,
      },
      controller.signal,
    ).then(result => {
      if (controller.signal.aborted) return;
      if (diagramAbortRef.current === controller) diagramAbortRef.current = null;
      setDiagramData(result);
      setDiagramLoading(false);
    }).catch(error => {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
      if (diagramAbortRef.current === controller) diagramAbortRef.current = null;
      setDiagramError(error instanceof Error ? error.message : String(error));
      setDiagramLoading(false);
    });

    return () => {
      controller.abort();
    };
  }, [
    activeSet.files,
    diagramHasKotlinFiles,
    diagramOtherRevision,
    diagramReady,
    diagramReloadNonce,
    diagramRevision,
    diagramSide,
    repo,
  ]);

  const diagramIncompleteRef = useRef(false);
  diagramIncompleteRef.current = Boolean(diagramError || diagramData?.unansweredLookups);
  useEffect(() => {
    if (prTab === 'diagram' && diagramIncompleteRef.current) setDiagramReloadNonce(nonce => nonce + 1);
  }, [prTab]);

  const inspectFromDiagram = useCallback(async (target: DiagramInspectTarget) => {
    if (!repo) return;
    const req = ++inspectorReqRef.current;
    navigateAbortRef.current?.abort();
    navigateAbortRef.current = null;
    clearInspectorTimer();

    const cacheKey = `${target.source.revision}\0${target.source.path}`;
    try {
      let lines = fileLinesCacheRef.current.get(cacheKey);
      if (!lines) {
        const file = await api.getFile(repo.id, target.source.revision, target.source.path);
        if (req !== inspectorReqRef.current) return;
        if (file.text === null) throw new NoticeError('このファイルはテキストではないため、表示できません。', 'warning');
        lines = file.text.split(/\r?\n/);
        fileLinesCacheRef.current.delete(cacheKey);
        fileLinesCacheRef.current.set(cacheKey, lines);
      }
      const lineText = lines[target.position.line] ?? '';
      const entry: InspectorEntry = {
        kind: 'definition',
        side: target.side,
        symbol: target.symbol,
        sourceRevision: target.source.revision,
        targets: [{
          revision: target.source.revision,
          path: target.source.path,
          line: target.position.line,
          character: target.position.character,
          preview: lineText.trim(),
        }],
        selectedTarget: 0,
        lines,
        from: Math.max(0, target.position.line - 40),
        to: Math.min(lines.length, target.position.line + 45),
        scrollVersion: Date.now(),
      };
      setInspectorEntries(prev => [...prev.slice(0, inspectorStateRef.current.index + 1), entry]);
      setInspectorIndex(inspectorStateRef.current.index + 1);
      setInspectorLoading(false);
      setInspectorPending(null);
      setInspectorOpen(true);
    } catch (error) {
      if (req === inspectorReqRef.current) {
        showError(error);
      }
    }
  }, [clearInspectorTimer, repo, showError]);

  useEffect(() => {
    const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open], [popover]:popover-open')) return;
      const modPressed = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      const isKeyB = event.code === 'KeyB' || event.key.toLowerCase() === 'b';
      if (modPressed && !event.shiftKey && isKeyB) {
        if (!repo) return;
        if (event.altKey) {
          event.preventDefault();
          handleToggleInspector();
          return;
        }
        event.preventDefault();
        handleToggleSidebar();
        return;
      }
      if (repo && prTab === 'files' && !isEditableTarget(event.target) && isDiffLayoutToggleShortcut(event)) {
        event.preventDefault();
        handleToggleLayout();
        return;
      }
      if (event.key !== 'Escape') return;
      if (inspectorStateRef.current.open) {
        event.preventDefault();
        handleCloseInspector();
      } else {
        showStatus('');
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [handleCloseInspector, handleToggleInspector, handleToggleLayout, handleToggleSidebar, prTab, repo, showStatus]);

  const resolvedRoute = useMemo<AppRouteState | null>(() => {
    if (!repo || inspectorLoading) return null;
    if (mode === 'pr') {
      if (!comparison || comparison.base.ref !== baseRef || comparison.head.ref !== headRef) return null;
      return {
        repoPath: repo.root,
        mode: 'pr',
        baseRef,
        headRef,
        prTab,
        prCommitFrom: prCommitRange?.from.revision ?? null,
        prCommitRev: prCommitRange?.to.revision ?? prCommit?.revision ?? null,
        historyRef,
        commitFrom: null,
        commitRev: null,
        inspectorOpen,
        inspectorIndex: inspectorOpen ? inspectorIndex : -1,
      };
    }
    if (loadingHistory || (history.length > 0 && !commit && !commitRange)) return null;
    return {
      repoPath: repo.root,
      mode: 'commit',
      baseRef,
      headRef,
      prTab: prTab === 'diagram' ? 'diagram' : 'files',
      prCommitFrom: null,
      prCommitRev: null,
      historyRef,
      commitFrom: commitRange?.from.revision ?? null,
      commitRev: commitRange?.to.revision ?? commit?.revision ?? null,
      inspectorOpen,
      inspectorIndex: inspectorOpen ? inspectorIndex : -1,
    };
  }, [
    baseRef,
    commit,
    commitRange,
    comparison,
    headRef,
    history.length,
    historyRef,
    inspectorIndex,
    inspectorLoading,
    inspectorOpen,
    loadingHistory,
    mode,
    prCommit,
    prCommitRange,
    prTab,
    repo,
  ]);

  useEffect(() => {
    if (!resolvedRoute) return;
    if (suppressNextHistoryPushRef.current) {
      if (routeStateEquals(lastHistoryRouteRef.current, resolvedRoute)) {
        suppressNextHistoryPushRef.current = false;
      }
      return;
    }
    if (routeStateEquals(lastHistoryRouteRef.current, resolvedRoute)) return;

    const url = buildRouteUrl(resolvedRoute);
    if (!historyInitializedRef.current) {
      historyInitializedRef.current = true;
      const sentinelPayload: BrowserHistoryPayload = { __ktdif: true, kind: 'sentinel' };
      const routePayload: BrowserHistoryPayload = { __ktdif: true, kind: 'route', route: resolvedRoute };
      window.history.replaceState(sentinelPayload, '', url);
      window.history.pushState(routePayload, '', url);
      lastHistoryRouteRef.current = resolvedRoute;
      return;
    }

    const routePayload: BrowserHistoryPayload = { __ktdif: true, kind: 'route', route: resolvedRoute };
    window.history.pushState(routePayload, '', url);
    lastHistoryRouteRef.current = resolvedRoute;
  }, [resolvedRoute]);

  const routeRestoreContextRef = useRef({
    repo,
    mode,
    comparison,
    prCommit,
    prCommitRange,
    historyRef,
    historyLength: history.length,
    commit,
    commitRange,
    openRepository,
    loadComparison,
    openPrCommit,
    openPrCommitRange,
    handleResetPrCommit,
    changeHistory,
    selectStandaloneCommit,
    selectStandaloneCommitRange,
    clearInspectorTimer,
  });
  routeRestoreContextRef.current = {
    repo,
    mode,
    comparison,
    prCommit,
    prCommitRange,
    historyRef,
    historyLength: history.length,
    commit,
    commitRange,
    openRepository,
    loadComparison,
    openPrCommit,
    openPrCommitRange,
    handleResetPrCommit,
    changeHistory,
    selectStandaloneCommit,
    selectStandaloneCommitRange,
    clearInspectorTimer,
  };

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      if (leavingRef.current) return;
      if (suppressNextPopRef.current) {
        suppressNextPopRef.current = false;
        return;
      }
      if (isSentinelPayload(event.state)) {
        // Immediately bounce back onto the root entry so pressing Back again while the dialog is open is ignored.
        suppressNextPopRef.current = true;
        window.history.forward();
        setLeaveDialogOpen(true);
        return;
      }
      const target = extractRoutePayload(event.state);
      if (!target) return;

      setLeaveDialogOpen(false);
      suppressNextHistoryPushRef.current = true;
      lastHistoryRouteRef.current = target;

      const ctx = routeRestoreContextRef.current;

      // Sync inspector state cleanly without discarding existing entries.
      ++inspectorReqRef.current;
      ctx.clearInspectorTimer();
      setInspectorLoading(false);
      setInspectorPending(null);
      const { entries } = inspectorStateRef.current;
      if (target.inspectorOpen && target.inspectorIndex >= 0 && target.inspectorIndex < entries.length) {
        setInspectorIndex(target.inspectorIndex);
        setInspectorOpen(true);
      } else if (target.inspectorOpen && target.inspectorIndex === -1) {
        setInspectorOpen(true);
      } else {
        setInspectorOpen(false);
      }

      const applyMain = async () => {
        try {
          if (!ctx.repo || ctx.repo.root !== target.repoPath) {
            await ctx.openRepository(
              target.repoPath,
              {
                mode: target.mode,
                baseRef: target.baseRef,
                headRef: target.headRef,
                historyRef: target.historyRef,
                commitFrom: target.commitFrom ?? undefined,
                commit: target.commitRev ?? undefined,
              },
              {
                prTab: target.prTab,
                prCommitFrom: target.prCommitFrom,
                prCommitRev: target.prCommitRev,
              },
            );
            return;
          }
          if (target.mode === 'pr') {
            if (ctx.mode !== 'pr') setMode('pr');
            const sameComparison = Boolean(
              ctx.comparison &&
              ctx.comparison.base.ref === target.baseRef &&
              ctx.comparison.head.ref === target.headRef,
            );
            if (!sameComparison) {
              await ctx.loadComparison(ctx.repo, target.baseRef, target.headRef, {
                prTab: target.prTab,
                prCommitFrom: target.prCommitFrom,
                prCommitRev: target.prCommitRev,
              });
            } else if (target.prCommitFrom && target.prCommitRev && target.prCommitFrom !== target.prCommitRev) {
              const sameRange = Boolean(
                ctx.prCommitRange &&
                ctx.prCommitRange.from.revision === target.prCommitFrom &&
                ctx.prCommitRange.to.revision === target.prCommitRev,
              );
              if (!sameRange) {
                await ctx.openPrCommitRange(target.prCommitFrom, target.prCommitRev);
              }
              setPrTab(target.prTab);
            } else if (target.prCommitRev) {
              if (ctx.prCommit?.revision !== target.prCommitRev || ctx.prCommitRange !== null) {
                await ctx.openPrCommit(target.prCommitRev);
              }
              setPrTab(target.prTab);
            } else {
              if (ctx.prCommit !== null || ctx.prCommitRange !== null) {
                ctx.handleResetPrCommit();
              }
              setPrTab(target.prTab);
            }
          } else {
            if (ctx.mode !== 'commit') setMode('commit');
            setPrTab(target.prTab === 'diagram' ? 'diagram' : 'files');
            if (ctx.historyRef !== target.historyRef || ctx.historyLength === 0) {
              await ctx.changeHistory(
                ctx.repo,
                target.historyRef,
                target.commitRev ?? undefined,
                target.commitFrom ?? undefined,
              );
            } else if (target.commitFrom && target.commitRev && target.commitFrom !== target.commitRev) {
              const sameRange = Boolean(
                ctx.commitRange &&
                ctx.commitRange.from.revision === target.commitFrom &&
                ctx.commitRange.to.revision === target.commitRev,
              );
              if (!sameRange) {
                await ctx.selectStandaloneCommitRange(ctx.repo, target.commitFrom, target.commitRev, target.historyRef);
              }
            } else if (target.commitRev && (ctx.commit?.revision !== target.commitRev || ctx.commitRange !== null)) {
              await ctx.selectStandaloneCommit(ctx.repo, target.commitRev, target.historyRef);
            }
          }
        } finally {
          window.requestAnimationFrame(() => {
            suppressNextHistoryPushRef.current = false;
          });
        }
      };

      void applyMain();
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const dialog = leaveDialogRef.current;
    if (!dialog) return;
    if (leaveDialogOpen && !dialog.open) {
      dialog.showModal();
    } else if (!leaveDialogOpen && dialog.open) {
      dialog.close();
    }
  }, [leaveDialogOpen]);

  const handleStayOnPage = useCallback(() => {
    setLeaveDialogOpen(false);
  }, []);

  const handleLeavePage = useCallback(() => {
    setLeaveDialogOpen(false);
    leavingRef.current = true;
    // Skip past both the current root entry and the sentinel entry behind it.
    window.history.go(-2);
    window.setTimeout(() => {
      // If this tab has no earlier browser history entry, try closing or keep the app usable.
      window.close();
      leavingRef.current = false;
      showStatus('これより前の履歴はありません。タブは ⌘W で閉じられます。');
    }, 300);
  }, [showStatus]);

  const activePrRangeRevisions = useMemo(() => {
    const set = new Set<string>();
    if (prCommitRange) {
      set.add(prCommitRange.from.revision);
      set.add(prCommitRange.to.revision);
      for (const item of prCommitRange.commits) set.add(item.revision);
    }
    return set;
  }, [prCommitRange]);

  const showSidebar = Boolean(repo && sidebarOpen);
  const showInspector = Boolean(repo && inspectorOpen);
  const workspaceClasses = [
    'workspace',
    repo ? 'has-repo' : '',
    showSidebar ? 'sidebar-open' : '',
    showInspector ? 'inspector-open' : '',
  ].filter(Boolean).join(' ');

  return (
    <SymbolHoverProvider repoId={repo?.id ?? null} analysisStates={analysis.states}>
      <Topbar
        repo={repo}
        mode={mode}
        theme={theme}
        analysisTargets={analysis.targets}
        analysisStates={analysis.states}
        autoWarm={analysis.autoWarm}
        analysisApiError={analysis.apiError}
        warmPending={analysis.warmPending}
        statusSynced={analysis.statusSynced}
        onOpenRepoPicker={() => setPickerOpen(true)}
        onModeChange={nextMode => void handleModeChange(nextMode)}
        onWarmNow={() => void analysis.warmNow()}
        onShowLspUpdate={() => setLspUpdateOpen(true)}
        onToggleAutoWarm={() => void analysis.toggleAutoWarm()}
        onThemeChange={setTheme}
      />

      {repo && (
        <PrHeader
          key={repo.id}
          repoId={repo.id}
          pullRequests={pullRequests.list}
          pullRequest={shownPullRequest}
          onPullRequestsShown={pullRequests.refreshIfStale}
          onOpenPullRequest={number => void openPullRequest(number)}
          mode={mode}
          sidebarOpen={showSidebar}
          inspectorOpen={showInspector}
          hasRepoUpdates={watcher.hasUpdates}
          refreshing={refreshing}
          newPrCommitCount={newPrCommitRevisions.size}
          refs={refs}
          baseRef={baseRef}
          headRef={headRef}
          comparison={comparison}
          prCommit={prCommit}
          prCommitRange={prCommitRange}
          prTab={prTab}
          commit={commit}
          commitRange={commitRange}
          files={activeSet.files}
          viewedFiles={viewedFiles}
          layout={layout}
          allCollapsed={allCollapsed}
          openCommentCount={openCommentCount}
          pendingCommentCount={pendingCommentCount}
          bulkClosableCount={bulkClosableCount}
          bulkDeletableCount={bulkDeletableCount}
          threads={threads}
          currentScopeKey={activeSet.viewedScopeKey}
          outdatedThreadIds={outdatedThreadIds}
          onToggleSidebar={handleToggleSidebar}
          onToggleInspector={handleToggleInspector}
          onRefreshRepo={() => void handleRefreshRepo()}
          onDismissUpdates={watcher.dismissUpdates}
          onBaseChange={next => void loadComparison(repo, next, headRef)}
          onHeadChange={next => void loadComparison(repo, baseRef, next)}
          onSwapRefs={() => {
            if (baseRef && headRef) void loadComparison(repo, headRef, baseRef);
          }}
          onPrTabChange={nextTab => {
            if (prTab === 'commits' && nextTab !== 'commits') {
              setNewPrCommitRevisions(prev => (prev.size ? new Set() : prev));
            }
            setPrTab(nextTab);
          }}
          onResetPrCommit={handleResetPrCommit}
          onResetCommitRange={handleResetCommitRange}
          onLayoutChange={handleLayoutChange}
          onToggleCollapseAll={handleToggleCollapseAll}
          onSubmitReview={handleSubmitReview}
          onCloseAllComments={handleCloseAllComments}
          onDeleteAllComments={handleDeleteAllComments}
          onJumpToThread={jumpToThread}
        />
      )}

      <main
        ref={workspaceRef}
        className={workspaceClasses}
        data-mode={mode}
        style={{
          '--sidebar-width': `${panes.sidebarWidth}px`,
          '--inspector-width': `${panes.inspectorWidth}px`,
        } as React.CSSProperties}
      >
        {showSidebar && (
          <>
            <Sidebar
              sidebarRef={sidebarRef}
              mode={mode}
              activeTab={prTab}
              refs={refs}
              historyRef={historyRef}
              history={history}
              newHistoryRevisions={newHistoryRevisions}
              moreHistory={moreHistory}
              loadingHistory={loadingHistory}
              selectedCommit={commit}
              selectedCommitRange={commitRange}
              historyHeight={panes.historyHeight}
              draggingHistory={panes.dragging === 'history'}
              historyDividerProps={panes.historyDividerProps}
              files={activeSet.files}
              activeFileIndex={activeFileIndex}
              viewedFiles={viewedFiles}
              openCommentCounts={openCommentCounts}
              fileFilter={fileFilter}
              diagramSide={diagramSide}
              canSelectBeforeDiagram={canSelectBeforeDiagram}
              canSelectAfterDiagram={canSelectAfterDiagram}
              diagram={diagramData}
              focusedDiagramNodeId={focusedDiagramNodeId}
              onHistoryRefChange={nextRef => {
                if (repo) void changeHistory(repo, nextRef);
              }}
              onSelectCommit={(rev, extendRange) => {
                handleSelectSidebarCommit(rev, extendRange);
              }}
              onLoadMoreHistory={() => void loadMoreHistory()}
              onFileFilterChange={setFileFilter}
              onSelectFile={jumpToFile}
              onDiagramSideChange={nextSide => {
                setDiagramSide(nextSide);
                setFocusedDiagramNodeId(null);
              }}
              onFocusDiagramNode={(nodeId, target) => {
                setFocusedDiagramNodeId(nodeId);
                void inspectFromDiagram(target);
              }}
              onJumpToDiffFromDiagram={jumpToDiffFromDiagram}
            />

            <div
              className={`resize-divider vertical${panes.dragging === 'sidebar' ? ' resizing' : ''}`}
              role="separator"
              tabIndex={0}
              aria-label="左サイドバーの幅"
              aria-orientation="vertical"
              aria-valuemin={160}
              aria-valuemax={panes.sidebarMax}
              aria-valuenow={panes.sidebarWidth}
              {...panes.sidebarDividerProps}
            />
          </>
        )}

        <section
          ref={mainPaneRef}
          className={`main-pane${prTab === 'diagram' ? ' diagram-mode' : ''}`}
          aria-label={prTab === 'diagram' ? 'Kotlin 図ビュー' : '差分レビュー'}
        >
          {!repo ? (
            <EmptyState
              recentPaths={recentPaths}
              onOpenPicker={() => setPickerOpen(true)}
              onSelectRepo={path => void openRepository(path).catch(showError)}
            />
          ) : prTab === 'diagram' ? (
            <DiagramView
              side={diagramSide}
              revision={diagramRevision}
              hasKotlinFiles={diagramHasKotlinFiles}
              analysisState={diagramAnalysisState}
              statusSynced={analysis.statusSynced}
              warmPending={analysis.warmPending}
              loading={diagramLoading}
              error={diagramError}
              diagram={diagramData}
              focusedNodeId={focusedDiagramNodeId}
              onFocusNode={setFocusedDiagramNodeId}
              onWarmNow={() => void analysis.warmNow()}
              onShowLspUpdate={() => setLspUpdateOpen(true)}
              onRetry={() => setDiagramReloadNonce(prev => prev + 1)}
              onInspect={target => void inspectFromDiagram(target)}
              onJumpToDiff={jumpToDiffFromDiagram}
            />
          ) : mode === 'pr' && prTab === 'commits' ? (
            <PrCommitsView
              commits={comparison?.commits ?? []}
              newRevisions={newPrCommitRevisions}
              moreCommits={comparison?.moreCommits ?? false}
              activeSingleRevision={prCommit?.revision ?? null}
              activeRangeRevisions={activePrRangeRevisions}
              activeRangeAnchor={prCommitRange?.from.revision ?? null}
              onSelectCommit={rev => void openPrCommit(rev)}
              onSelectCommitRange={(from, to) => void openPrCommitRange(from, to)}
            />
          ) : (
            <DiffStream
              mainPaneRef={mainPaneRef}
              scopeKey={activeSet.scopeKey}
              mode={mode}
              comparison={comparison}
              files={activeSet.files}
              layout={layout}
              collapsedFiles={collapsedFiles}
              viewedFiles={viewedFiles}
              diffCache={diffCache}
              threadsByFile={threadsByFile}
              commentActions={commentActions}
              onEnsureDiff={ensureDiff}
              onActiveFileChange={setActiveFileIndex}
              onToggleCollapse={handleToggleCollapse}
              onToggleViewed={handleToggleViewed}
              onSymbolClick={openDefinition}
              registerCardNode={registerCardNode}
            />
          )}
        </section>

        {showInspector && (
          <>
            <div
              className={`resize-divider vertical${panes.dragging === 'inspector' ? ' resizing' : ''}`}
              role="separator"
              tabIndex={0}
              aria-label="定義インスペクタの幅"
              aria-orientation="vertical"
              aria-valuemin={280}
              aria-valuemax={panes.inspectorMax}
              aria-valuenow={panes.inspectorWidth}
              {...panes.inspectorDividerProps}
            />

            <DefinitionInspector
              loading={inspectorLoading}
              pending={inspectorPending}
              entries={inspectorEntries}
              index={inspectorIndex}
              analysisStates={analysis.states}
              onBack={handleInspectorBack}
              onForward={handleInspectorForward}
              onClose={handleCloseInspector}
              onSelectCandidate={idx => void handleSelectCandidate(idx)}
              onNavigateCurrent={handleNavigateCurrent}
              onExpandEarlier={handleExpandEarlier}
              onExpandLater={handleExpandLater}
              onSymbolClick={openDefinition}
            />
          </>
        )}
      </main>

      {toast.message && (
        <div
          className={`status is-${toast.tone}`}
          role="status"
          aria-live="polite"
          title="クリックして閉じる"
          onClick={() => showStatus('')}
        >
          <ToastIcon />
          <span>{toast.message}</span>
        </div>
      )}

      <RepositoryPicker
        open={pickerOpen}
        recentPaths={recentPaths}
        onClose={() => setPickerOpen(false)}
        onSelectRepository={path => openRepository(path)}
      />

      {lspUpdateOpen && lspExpiry && (
        <LspUpdateDialog
          expiry={lspExpiry}
          onClose={() => setLspUpdateOpen(false)}
          onRetry={() => {
            setLspUpdateOpen(false);
            void analysis.warmNow();
          }}
        />
      )}

      <dialog
        ref={leaveDialogRef}
        className="leave-dialog"
        aria-labelledby="leave-dialog-title"
        onCancel={event => {
          event.preventDefault();
          handleStayOnPage();
        }}
        onClick={event => {
          if (event.target === leaveDialogRef.current) {
            handleStayOnPage();
          }
        }}
      >
        <div className="leave-dialog-box">
          <h2 id="leave-dialog-title">ktdif を離れますか？</h2>
          <p className="leave-dialog-desc">
            ktdif で最初に開いた画面まで戻りました。さらに戻ると、ktdif を開く前のページに移ります。
          </p>
          <div className="leave-dialog-actions">
            <button type="button" className="ghost-btn leave-dialog-leave" onClick={handleLeavePage}>
              離れる
            </button>
            <button type="button" className="primary" autoFocus onClick={handleStayOnPage}>
              このまま続ける
            </button>
          </div>
        </div>
      </dialog>
    </SymbolHoverProvider>
  );
}
