import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { Change, DiffHunk, DiffLayout, DiffLine, FileDiff, ScopeSpan } from '../api';
import { isThreadCodeOutdated } from '../lib/comments';
import type { CommentSide, QuoteLineKind, ReviewThread } from '../lib/comments';
import {
  enclosingScopesAt,
  firstDiffLineAnchor,
  formatHunkRange,
  formatScopePath,
  inlineDiffRanges,
  resolveFileDiffLayout,
  resolveHunkRowScopes,
  shortSha,
} from '../lib/diff';
import type { DiffLineAnchor } from '../lib/diff';
import { CodeSource } from './CodeSource';
import type { SymbolSelectHandler } from './CodeSource';
import { Diffstat } from './Diffstat';
import { ChevronIcon, CommentIcon, PlusIcon } from './Icons';
import { InlineCommentComposer, InlineThreadCard } from './InlineCommentThread';
import type { CommentActions } from './InlineCommentThread';

export interface DiffCacheEntry {
  status: 'loading' | 'loaded' | 'error';
  data?: FileDiff;
  error?: string;
}

interface ComposerRange {
  side: CommentSide;
  startLine: number;
  endLine: number;
  codeLines: string[];
  codeLineKinds: QuoteLineKind[];
}

interface LineLookupEntry {
  text: string;
  kind: QuoteLineKind;
}

function resolveThreadLineKinds(
  thread: ReviewThread,
  lineLookup: Map<string, LineLookupEntry>,
): QuoteLineKind[] | undefined {
  if (thread.codeLineKinds && thread.codeLineKinds.length === thread.codeLines.length) {
    return thread.codeLineKinds;
  }
  if (!thread.codeLines.length || !lineLookup.size) return undefined;
  return thread.codeLines.map((_, idx) => lineLookup.get(`${thread.side}:${thread.startLine + idx}`)?.kind ?? 'context');
}

interface DragSelection {
  side: CommentSide;
  anchorLine: number;
  currentLine: number;
}

interface FileCardProps {
  file: Change;
  index: number;
  layout: DiffLayout;
  mainPaneRef: RefObject<HTMLElement | null>;
  collapsed: boolean;
  viewed: boolean;
  diffEntry: DiffCacheEntry | undefined;
  threads: ReviewThread[];
  commentActions: CommentActions;
  registerCard: (index: number, node: HTMLElement | null) => void;
  onToggleCollapse: (index: number) => void;
  onToggleViewed: (index: number, filePath: string, checked: boolean) => void;
  onRetryDiff: (index: number) => void;
  onSymbolClick: SymbolSelectHandler;
}

function ScopeBreadcrumbs({ scopes }: { scopes: ReadonlyArray<ScopeSpan> }) {
  return (
    <>
      {scopes.map((scope, idx) => (
        <span key={`${scope.startLine}:${scope.kind}:${scope.name}`} className="scope-crumb">
          {idx > 0 && <span className="scope-crumb-sep" aria-hidden="true">›</span>}
          <span className="scope-crumb-kind">{scope.kind}</span>
          {scope.name && <span className="scope-crumb-name">{scope.name}</span>}
        </span>
      ))}
    </>
  );
}

function HunkRow({ header, scopes }: { header: string; scopes: ReadonlyArray<ScopeSpan> }) {
  return (
    <div className="hunk-row">
      <span className="hunk-range">{formatHunkRange(header)}</span>
      {scopes.length > 0 && (
        <span className="hunk-scope" title={formatScopePath(scopes)}>
          <ScopeBreadcrumbs scopes={scopes} />
        </span>
      )}
    </div>
  );
}

function PathLabel({ file }: { file: Change }) {
  const format = (path: string) => {
    const slash = path.lastIndexOf('/');
    if (slash >= 0) {
      return (
        <>
          <span className="dir-part">{path.slice(0, slash + 1)}</span>
          <span className="name-part">{path.slice(slash + 1)}</span>
        </>
      );
    }
    return <span className="name-part">{path}</span>;
  };
  if (file.before && file.after && file.before !== file.after) {
    return (
      <span className="file-card-path" title={`${file.before} → ${file.after}`}>
        {format(file.before)}
        <span className="rename-arrow">→</span>
        {format(file.after)}
      </span>
    );
  }
  const path = file.after ?? file.before ?? '';
  return (
    <span className="file-card-path" title={path}>
      {format(path)}
    </span>
  );
}

function isLineInRange(
  side: CommentSide,
  lineNumber: number,
  selection: { side: CommentSide; startLine: number; endLine: number } | null,
): boolean {
  return Boolean(selection && selection.side === side && lineNumber >= selection.startLine && lineNumber <= selection.endLine);
}

function ThreadSlot({
  threads,
  composer,
  filePath,
  lineLookup,
  commentActions,
  onCloseComposer,
  spanGrid,
}: {
  threads: ReviewThread[];
  composer: ComposerRange | null;
  filePath: string;
  lineLookup: Map<string, LineLookupEntry>;
  commentActions: CommentActions;
  onCloseComposer: () => void;
  spanGrid?: boolean;
}) {
  if (!threads.length && !composer) return null;
  return (
    <div className={`diff-thread-slot${spanGrid ? ' span-grid' : ''}`}>
      {threads.map(thread => (
        <InlineThreadCard
          key={thread.id}
          thread={thread}
          fallbackCodeLineKinds={resolveThreadLineKinds(thread, lineLookup)}
          outdated={isThreadCodeOutdated(thread, lineLookup)}
          actions={commentActions}
        />
      ))}
      {composer && (
        <InlineCommentComposer
          path={filePath}
          side={composer.side}
          startLine={composer.startLine}
          endLine={composer.endLine}
          codeLines={composer.codeLines}
          codeLineKinds={composer.codeLineKinds}
          onSubmit={body => {
            commentActions.onAddComment({
              path: filePath,
              side: composer.side,
              startLine: composer.startLine,
              endLine: composer.endLine,
              codeLines: composer.codeLines,
              codeLineKinds: composer.codeLineKinds,
              body,
            });
            onCloseComposer();
          }}
          onCancel={onCloseComposer}
        />
      )}
    </div>
  );
}

function SplitThreadRow({
  leftThreads,
  rightThreads,
  leftComposer,
  rightComposer,
  filePath,
  lineLookup,
  commentActions,
  onCloseComposer,
}: {
  leftThreads: ReviewThread[];
  rightThreads: ReviewThread[];
  leftComposer: ComposerRange | null;
  rightComposer: ComposerRange | null;
  filePath: string;
  lineLookup: Map<string, LineLookupEntry>;
  commentActions: CommentActions;
  onCloseComposer: () => void;
}) {
  const hasLeft = leftThreads.length > 0 || Boolean(leftComposer);
  const hasRight = rightThreads.length > 0 || Boolean(rightComposer);
  if (!hasLeft && !hasRight) return null;

  return (
    <>
      <div className={`diff-thread-slot split-cell${hasLeft ? '' : ' empty-cell'}`}>
        {leftThreads.map(thread => (
          <InlineThreadCard
            key={thread.id}
            thread={thread}
            fallbackCodeLineKinds={resolveThreadLineKinds(thread, lineLookup)}
            outdated={isThreadCodeOutdated(thread, lineLookup)}
            actions={commentActions}
          />
        ))}
        {leftComposer && (
          <InlineCommentComposer
            path={filePath}
            side={leftComposer.side}
            startLine={leftComposer.startLine}
            endLine={leftComposer.endLine}
            codeLines={leftComposer.codeLines}
            codeLineKinds={leftComposer.codeLineKinds}
            onSubmit={body => {
              commentActions.onAddComment({
                path: filePath,
                side: leftComposer.side,
                startLine: leftComposer.startLine,
                endLine: leftComposer.endLine,
                codeLines: leftComposer.codeLines,
                codeLineKinds: leftComposer.codeLineKinds,
                body,
              });
              onCloseComposer();
            }}
            onCancel={onCloseComposer}
          />
        )}
      </div>
      <div className={`diff-thread-slot split-cell right-side${hasRight ? '' : ' empty-cell'}`}>
        {rightThreads.map(thread => (
          <InlineThreadCard
            key={thread.id}
            thread={thread}
            fallbackCodeLineKinds={resolveThreadLineKinds(thread, lineLookup)}
            outdated={isThreadCodeOutdated(thread, lineLookup)}
            actions={commentActions}
          />
        ))}
        {rightComposer && (
          <InlineCommentComposer
            path={filePath}
            side={rightComposer.side}
            startLine={rightComposer.startLine}
            endLine={rightComposer.endLine}
            codeLines={rightComposer.codeLines}
            codeLineKinds={rightComposer.codeLineKinds}
            onSubmit={body => {
              commentActions.onAddComment({
                path: filePath,
                side: rightComposer.side,
                startLine: rightComposer.startLine,
                endLine: rightComposer.endLine,
                codeLines: rightComposer.codeLines,
                codeLineKinds: rightComposer.codeLineKinds,
                body,
              });
              onCloseComposer();
            }}
            onCancel={onCloseComposer}
          />
        )}
      </div>
    </>
  );
}

function SplitDiff({
  data,
  filePath,
  lineLookup,
  threadsByAnchor,
  activeRange,
  composer,
  commentActions,
  onStartLineDrag,
  onHoverLineDrag,
  onCloseComposer,
  onSymbolClick,
}: {
  data: FileDiff;
  filePath: string;
  lineLookup: Map<string, LineLookupEntry>;
  threadsByAnchor: Map<string, ReviewThread[]>;
  activeRange: { side: CommentSide; startLine: number; endLine: number } | null;
  composer: ComposerRange | null;
  commentActions: CommentActions;
  onStartLineDrag: (side: CommentSide, line: number) => void;
  onHoverLineDrag: (side: CommentSide, line: number) => void;
  onCloseComposer: () => void;
  onSymbolClick: SymbolSelectHandler;
}) {
  const { left, right, hunks } = data;
  return (
    <>
      <div className="diff-versions-bar">
        <div className="diff-version-cell">
          <strong>変更前</strong>
          {left ? <code>{shortSha(left.revision)}</code> : <span>なし</span>}
        </div>
        <div className="diff-version-cell">
          <strong>変更後</strong>
          {right ? <code>{shortSha(right.revision)}</code> : <span>なし</span>}
        </div>
      </div>
      <div className="diff-grid">
        {hunks.map((hunk: DiffHunk, hunkIndex: number) => {
          const hunkScopes = resolveHunkRowScopes(hunks, data.scopes, hunkIndex);
          return (
            <div key={hunkIndex} style={{ display: 'contents' }}>
              {hunk.header && <HunkRow header={hunk.header} scopes={hunkScopes} />}
              {hunk.rows.map((row, rowIndex) => {
                const inline = row.left?.kind === 'deletion' && row.right?.kind === 'addition'
                  ? inlineDiffRanges(row.left.text, row.right.text)
                  : null;
                const leftThreads = row.left ? (threadsByAnchor.get(`before:${row.left.number}`) ?? []) : [];
                const rightThreads = row.right ? (threadsByAnchor.get(`after:${row.right.number}`) ?? []) : [];
                const leftComposer = composer && composer.side === 'before' && row.left?.number === composer.endLine
                  ? composer
                  : null;
                const rightComposer = composer && composer.side === 'after' && row.right?.number === composer.endLine
                  ? composer
                  : null;
                const leftSelected = row.left ? isLineInRange('before', row.left.number, activeRange) : false;
                const rightSelected = row.right ? isLineInRange('after', row.right.number, activeRange) : false;
                const scopeLine = row.right
                  ? `after:${row.right.number}`
                  : row.left
                    ? `before:${row.left.number}`
                    : undefined;

                return (
                  <div key={rowIndex} style={{ display: 'contents' }}>
                    <div
                      className={`code-line ${row.left?.kind ?? 'blank'}${leftSelected ? ' range-selected' : ''}`}
                      data-diff-line={row.left ? `before:${row.left.number}` : undefined}
                      onMouseEnter={() => {
                        if (row.left) onHoverLineDrag('before', row.left.number);
                      }}
                    >
                      {row.left && (
                        <>
                          <span
                            className="line-num commentable"
                            title={`クリックまたはドラッグで行範囲にコメント (変更前 L${row.left.number})`}
                            onMouseDown={event => {
                              if (event.button !== 0) return;
                              event.preventDefault();
                              onStartLineDrag('before', row.left!.number);
                            }}
                          >
                            <span className="line-plus-badge" aria-hidden="true"><PlusIcon /></span>
                            <span className="line-num-text">{row.left.number}</span>
                          </span>
                          <span className="line-sign">{row.left.kind === 'deletion' ? '−' : ''}</span>
                          <CodeSource
                            text={row.left.text}
                            source={left}
                            lineNumber={row.left.number}
                            range={inline?.left ?? null}
                            markClass={row.left.kind === 'deletion' ? 'word-del' : ''}
                            side="before"
                            onSymbolClick={onSymbolClick}
                          />
                        </>
                      )}
                    </div>
                    <div
                      className={`code-line right-side ${row.right?.kind ?? 'blank'}${rightSelected ? ' range-selected' : ''}`}
                      data-diff-line={row.right ? `after:${row.right.number}` : undefined}
                      data-scope-line={scopeLine}
                      onMouseEnter={() => {
                        if (row.right) onHoverLineDrag('after', row.right.number);
                      }}
                    >
                      {row.right && (
                        <>
                          <span
                            className="line-num commentable"
                            title={`クリックまたはドラッグで行範囲にコメント (変更後 L${row.right.number})`}
                            onMouseDown={event => {
                              if (event.button !== 0) return;
                              event.preventDefault();
                              onStartLineDrag('after', row.right!.number);
                            }}
                          >
                            <span className="line-plus-badge" aria-hidden="true"><PlusIcon /></span>
                            <span className="line-num-text">{row.right.number}</span>
                          </span>
                          <span className="line-sign">{row.right.kind === 'addition' ? '+' : ''}</span>
                          <CodeSource
                            text={row.right.text}
                            source={right}
                            lineNumber={row.right.number}
                            range={inline?.right ?? null}
                            markClass={row.right.kind === 'addition' ? 'word-add' : ''}
                            side="after"
                            onSymbolClick={onSymbolClick}
                          />
                        </>
                      )}
                    </div>
                    <SplitThreadRow
                      leftThreads={leftThreads}
                      rightThreads={rightThreads}
                      leftComposer={leftComposer}
                      rightComposer={rightComposer}
                      filePath={filePath}
                      lineLookup={lineLookup}
                      commentActions={commentActions}
                      onCloseComposer={onCloseComposer}
                    />
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </>
  );
}

interface UnifiedItem {
  leftNum: number | null;
  rightNum: number | null;
  line: DiffLine;
  side: CommentSide;
  range: [number, number] | null;
}

function buildUnifiedRows(hunk: DiffHunk): UnifiedItem[] {
  const items: UnifiedItem[] = [];
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const flush = () => {
    for (let i = 0; i < removed.length; i++) {
      const paired = removed.length === added.length ? inlineDiffRanges(removed[i].text, added[i].text) : null;
      items.push({ leftNum: removed[i].number, rightNum: null, line: removed[i], side: 'before', range: paired?.left ?? null });
    }
    for (let i = 0; i < added.length; i++) {
      const paired = removed.length === added.length ? inlineDiffRanges(removed[i].text, added[i].text) : null;
      items.push({ leftNum: null, rightNum: added[i].number, line: added[i], side: 'after', range: paired?.right ?? null });
    }
    removed = [];
    added = [];
  };
  for (const row of hunk.rows) {
    if (row.left?.kind === 'context' && row.right?.kind === 'context') {
      flush();
      items.push({ leftNum: row.left.number, rightNum: row.right.number, line: row.right, side: 'after', range: null });
    } else {
      if (row.left) removed.push(row.left);
      if (row.right) added.push(row.right);
    }
  }
  flush();
  return items;
}

function UnifiedDiff({
  data,
  filePath,
  lineLookup,
  threadsByAnchor,
  activeRange,
  composer,
  commentActions,
  onStartLineDrag,
  onHoverLineDrag,
  onCloseComposer,
  onSymbolClick,
}: {
  data: FileDiff;
  filePath: string;
  lineLookup: Map<string, LineLookupEntry>;
  threadsByAnchor: Map<string, ReviewThread[]>;
  activeRange: { side: CommentSide; startLine: number; endLine: number } | null;
  composer: ComposerRange | null;
  commentActions: CommentActions;
  onStartLineDrag: (side: CommentSide, line: number) => void;
  onHoverLineDrag: (side: CommentSide, line: number) => void;
  onCloseComposer: () => void;
  onSymbolClick: SymbolSelectHandler;
}) {
  const { left, right, hunks } = data;
  return (
    <div className="diff-unified">
      {hunks.map((hunk, hunkIndex) => {
        const hunkScopes = resolveHunkRowScopes(hunks, data.scopes, hunkIndex);
        return (
          <div key={hunkIndex}>
            {hunk.header && <HunkRow header={hunk.header} scopes={hunkScopes} />}
            {buildUnifiedRows(hunk).map((item, idx) => {
              const leftThreads = item.leftNum !== null ? (threadsByAnchor.get(`before:${item.leftNum}`) ?? []) : [];
              const rightThreads = item.rightNum !== null ? (threadsByAnchor.get(`after:${item.rightNum}`) ?? []) : [];
              const rowThreads = [...leftThreads, ...rightThreads];
              const rowComposer = composer && (
                (composer.side === 'before' && item.leftNum === composer.endLine && item.side === 'before') ||
                (composer.side === 'after' && item.rightNum === composer.endLine && item.side === 'after')
              ) ? composer : null;
              const selected = isLineInRange(item.side, item.line.number, activeRange);

              return (
                <div key={idx}>
                  <div
                    className={`code-line ${item.line.kind}${selected ? ' range-selected' : ''}`}
                    data-diff-line={`${item.side}:${item.line.number}`}
                    data-scope-line={`${item.side}:${item.line.number}`}
                    data-diff-before={item.leftNum ?? undefined}
                    onMouseEnter={() => onHoverLineDrag(item.side, item.line.number)}
                  >
                    <span
                      className="line-num commentable"
                      title={`クリックまたはドラッグで行範囲にコメント (L${item.line.number})`}
                      onMouseDown={event => {
                        if (event.button !== 0) return;
                        event.preventDefault();
                        onStartLineDrag(item.side, item.line.number);
                      }}
                    >
                      <span className="line-plus-badge" aria-hidden="true"><PlusIcon /></span>
                      <span className="line-num-text">{item.leftNum ?? ''}</span>
                    </span>
                    <span
                      className="line-num commentable"
                      title={`クリックまたはドラッグで行範囲にコメント (L${item.line.number})`}
                      onMouseDown={event => {
                        if (event.button !== 0) return;
                        event.preventDefault();
                        onStartLineDrag(item.side, item.line.number);
                      }}
                    >
                      {item.rightNum ?? ''}
                    </span>
                    <span className="line-sign">
                      {item.line.kind === 'addition' ? '+' : item.line.kind === 'deletion' ? '−' : ''}
                    </span>
                    <CodeSource
                      text={item.line.text}
                      source={item.side === 'before' ? left : right}
                      lineNumber={item.line.number}
                      range={item.range}
                      markClass={item.line.kind === 'addition' ? 'word-add' : item.line.kind === 'deletion' ? 'word-del' : ''}
                      side={item.side}
                      onSymbolClick={onSymbolClick}
                    />
                  </div>
                  <ThreadSlot
                    threads={rowThreads}
                    composer={rowComposer}
                    filePath={filePath}
                    lineLookup={lineLookup}
                    commentActions={commentActions}
                    onCloseComposer={onCloseComposer}
                  />
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

export const FileCard = memo(function FileCard({
  file,
  index,
  layout,
  mainPaneRef,
  collapsed,
  viewed,
  diffEntry,
  threads,
  commentActions,
  registerCard,
  onToggleCollapse,
  onToggleViewed,
  onRetryDiff,
  onSymbolClick,
}: FileCardProps) {
  const [copied, setCopied] = useState(false);
  const [composer, setComposer] = useState<ComposerRange | null>(null);
  const [drag, setDrag] = useState<DragSelection | null>(null);
  const [scrollAnchor, setScrollAnchor] = useState<DiffLineAnchor | null>(null);
  const dragRef = useRef<DragSelection | null>(null);
  dragRef.current = drag;
  const cardNodeRef = useRef<HTMLElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const scopeBarRef = useRef<HTMLDivElement | null>(null);

  const filePath = file.after ?? file.before ?? '';
  const openCount = threads.filter(t => t.status === 'open').length;
  const diffData = diffEntry?.status === 'loaded' ? diffEntry.data : undefined;
  const hasScopes = Boolean(diffData?.scopes && (diffData.scopes.left.length > 0 || diffData.scopes.right.length > 0));
  const initialAnchor = useMemo(
    () => (diffData ? firstDiffLineAnchor(diffData.hunks) : null),
    [diffData],
  );

  useEffect(() => {
    setScrollAnchor(null);
  }, [diffData, layout, collapsed]);

  useEffect(() => {
    if (collapsed || !hasScopes || !diffData) return;
    const pane = mainPaneRef.current;
    if (!pane) return;

    let rafId = 0;
    const updateAnchor = () => {
      rafId = 0;
      const card = cardNodeRef.current;
      const header = headerRef.current;
      if (!card || !header) return;

      const paneRect = pane.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      if (cardRect.bottom <= paneRect.top || cardRect.top >= paneRect.bottom) return;

      if (cardRect.top >= paneRect.top) {
        setScrollAnchor(prev => (prev === null ? prev : null));
        return;
      }

      const headerBottom = header.getBoundingClientRect().bottom;
      const scopeBarHeight = scopeBarRef.current?.getBoundingClientRect().height ?? 0;
      // 非表示から表示へ切り替わる瞬間に宣言行が押し戻されて再表示・再非表示を繰り返さないよう、
      // バー未表示時はバー高さ分だけ宣言行が上に抜けてから切り替える。
      const thresholdY = scopeBarHeight > 0 ? headerBottom + scopeBarHeight + 1 : headerBottom - 26;

      const lineNodes = card.querySelectorAll<HTMLElement>('[data-scope-line]');
      if (!lineNodes.length) return;

      let lo = 0;
      let hi = lineNodes.length - 1;
      let matchIdx = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (lineNodes[mid].getBoundingClientRect().bottom > thresholdY) {
          matchIdx = mid;
          hi = mid - 1;
        } else {
          lo = mid + 1;
        }
      }
      if (matchIdx < 0) return;

      const raw = lineNodes[matchIdx].dataset.scopeLine;
      if (!raw) return;
      const sep = raw.indexOf(':');
      const side = raw.slice(0, sep);
      const line = Number(raw.slice(sep + 1));
      if ((side !== 'before' && side !== 'after') || !Number.isSafeInteger(line)) return;

      setScrollAnchor(prev => (prev && prev.side === side && prev.line === line ? prev : { side, line }));
    };

    const schedule = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(updateAnchor);
    };

    schedule();
    pane.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      pane.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [collapsed, diffData, hasScopes, layout, mainPaneRef]);

  const activeAnchor = scrollAnchor ?? initialAnchor;
  const stickyScopes = useMemo(() => {
    if (collapsed || !diffData?.scopes || !activeAnchor) return [];
    return enclosingScopesAt(diffData.scopes, activeAnchor.side, activeAnchor.line);
  }, [activeAnchor, collapsed, diffData?.scopes]);

  const lineLookup = useMemo(() => {
    const map = new Map<string, LineLookupEntry>();
    if (diffEntry?.status === 'loaded' && diffEntry.data) {
      for (const hunk of diffEntry.data.hunks) {
        for (const row of hunk.rows) {
          if (row.left) map.set(`before:${row.left.number}`, { text: row.left.text, kind: row.left.kind });
          if (row.right) map.set(`after:${row.right.number}`, { text: row.right.text, kind: row.right.kind });
        }
      }
    }
    return map;
  }, [diffEntry]);

  const finishDrag = useCallback(() => {
    const current = dragRef.current;
    if (!current) return;
    setDrag(null);
    const startLine = Math.min(current.anchorLine, current.currentLine);
    const endLine = Math.max(current.anchorLine, current.currentLine);
    const codeLines: string[] = [];
    const codeLineKinds: QuoteLineKind[] = [];
    for (let ln = startLine; ln <= endLine; ln++) {
      const entry = lineLookup.get(`${current.side}:${ln}`);
      if (entry !== undefined) {
        codeLines.push(entry.text);
        codeLineKinds.push(entry.kind);
      }
    }
    setComposer({ side: current.side, startLine, endLine, codeLines, codeLineKinds });
  }, [lineLookup]);

  useEffect(() => {
    if (!drag) return;
    window.addEventListener('mouseup', finishDrag);
    return () => window.removeEventListener('mouseup', finishDrag);
  }, [drag, finishDrag]);

  const handleStartLineDrag = useCallback((side: CommentSide, line: number) => {
    setComposer(null);
    setDrag({ side, anchorLine: line, currentLine: line });
  }, []);

  const handleHoverLineDrag = useCallback((side: CommentSide, line: number) => {
    setDrag(prev => (prev && prev.side === side ? { ...prev, currentLine: line } : prev));
  }, []);

  const activeRange = useMemo(() => {
    if (drag) {
      return {
        side: drag.side,
        startLine: Math.min(drag.anchorLine, drag.currentLine),
        endLine: Math.max(drag.anchorLine, drag.currentLine),
      };
    }
    if (composer) {
      return { side: composer.side, startLine: composer.startLine, endLine: composer.endLine };
    }
    return null;
  }, [composer, drag]);

  const { threadsByAnchor, unanchoredThreads } = useMemo(() => {
    const map = new Map<string, ReviewThread[]>();
    for (const thread of threads) {
      const key = `${thread.side}:${thread.endLine}`;
      const list = map.get(key) ?? [];
      list.push(thread);
      map.set(key, list);
    }
    const unanchored = diffEntry?.status === 'loaded'
      ? threads.filter(t => !lineLookup.has(`${t.side}:${t.endLine}`))
      : [];
    return { threadsByAnchor: map, unanchoredThreads: unanchored };
  }, [diffEntry?.status, lineLookup, threads]);

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(filePath);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      // Clipboard may be unavailable.
    }
  };

  return (
    <article
      ref={node => {
        cardNodeRef.current = node;
        registerCard(index, node);
      }}
      data-file-index={index}
      className={`file-card${collapsed ? ' collapsed' : ''}${viewed ? ' viewed' : ''}`}
    >
      <div className="file-card-sticky">
        <header ref={headerRef} className="file-card-header">
          <div className="file-card-left">
            <button
              type="button"
              className="icon-btn collapse-btn"
              title="折りたたむ / 展開"
              aria-label={`${filePath} を折りたたむ / 展開`}
              onClick={() => onToggleCollapse(index)}
            >
              <ChevronIcon />
            </button>
            <span className={`status-badge ${file.status}`}>{file.status}</span>
            <PathLabel file={file} />
            <button type="button" className="icon-btn copy-path-btn" title="ファイルパスをコピー" onClick={copyPath}>
              {copied ? '済' : 'コピー'}
            </button>
          </div>

          <div className="file-card-right">
            {openCount > 0 && (
              <span className="file-comment-badge" title={`Open コメント ${openCount} 件`}>
                <CommentIcon />
                {openCount}
              </span>
            )}
            <span className="file-card-stat">
              <Diffstat additions={file.additions} deletions={file.deletions} />
            </span>
            <label className={`viewed-toggle${viewed ? ' checked' : ''}`}>
              <input
                type="checkbox"
                checked={viewed}
                onChange={e => onToggleViewed(index, filePath, e.target.checked)}
              />
              <span>確認済み</span>
            </label>
          </div>
        </header>

        {!collapsed && stickyScopes.length > 0 && (
          <div
            ref={scopeBarRef}
            className="file-scope-bar"
            title={formatScopePath(stickyScopes)}
          >
            <ScopeBreadcrumbs scopes={stickyScopes} />
          </div>
        )}
      </div>

      {!collapsed && (
        <div className="file-card-body">
          {!diffEntry && <div className="file-card-state">スクロールで差分を読み込みます…</div>}
          {diffEntry?.status === 'loading' && <div className="file-card-state">差分を読み込み中…</div>}
          {diffEntry?.status === 'error' && (
            <div className="file-card-state">
              <span>{diffEntry.error}</span>
              <button type="button" className="ghost-btn" onClick={() => onRetryDiff(index)}>
                再試行
              </button>
            </div>
          )}
          {diffEntry?.status === 'loaded' && diffEntry.data && (
            diffEntry.data.binary ? (
              <div className="file-card-state">バイナリファイルのため差分を表示できません。</div>
            ) : !diffEntry.data.hunks.length ? (
              <div className="file-card-state">本文の差分はありません（リネームまたは権限のみの変更）。</div>
            ) : resolveFileDiffLayout(layout, diffEntry.data) === 'split' ? (
              <SplitDiff
                data={diffEntry.data}
                filePath={filePath}
                lineLookup={lineLookup}
                threadsByAnchor={threadsByAnchor}
                activeRange={activeRange}
                composer={composer}
                commentActions={commentActions}
                onStartLineDrag={handleStartLineDrag}
                onHoverLineDrag={handleHoverLineDrag}
                onCloseComposer={() => setComposer(null)}
                onSymbolClick={onSymbolClick}
              />
            ) : (
              <UnifiedDiff
                data={diffEntry.data}
                filePath={filePath}
                lineLookup={lineLookup}
                threadsByAnchor={threadsByAnchor}
                activeRange={activeRange}
                composer={composer}
                commentActions={commentActions}
                onStartLineDrag={handleStartLineDrag}
                onHoverLineDrag={handleHoverLineDrag}
                onCloseComposer={() => setComposer(null)}
                onSymbolClick={onSymbolClick}
              />
            )
          )}
          {unanchoredThreads.length > 0 && (
            <div className="unanchored-threads">
              <div className="unanchored-title">現在の差分範囲外のコメント (Outdated)</div>
              {unanchoredThreads.map(thread => (
                <InlineThreadCard
                  key={thread.id}
                  thread={thread}
                  fallbackCodeLineKinds={resolveThreadLineKinds(thread, lineLookup)}
                  outdated
                  actions={commentActions}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </article>
  );
});
