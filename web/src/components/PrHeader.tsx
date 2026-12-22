import { useEffect, useMemo, useRef, useState } from 'react';
import type { Change, CommitDetail, CommitRange, Comparison, DiffLayout, GitRef, PrTab, PullRequest, ReviewMode } from '../api';
import { collectPendingReviewGroups, formatLineRange } from '../lib/comments';
import type { ReviewDecision, ReviewThread } from '../lib/comments';
import { baseName, computeTotals, shortSha } from '../lib/diff';
import { Diffstat } from './Diffstat';
import { CaretDownIcon, CommentIcon, PullRequestIcon, RefreshIcon, RightSidebarIcon, SidebarIcon, SwapIcon, TrashIcon } from './Icons';
import type { PullRequestList } from '../hooks/usePullRequests';
import { PullRequestDescription } from './PullRequestDescription';
import { fetchedPullRequestNumber } from '../lib/pullRequests';
import { PullRequestMenu } from './PullRequestMenu';
import { RefPicker } from './RefPicker';

interface PrHeaderProps {
  repoId: string;
  pullRequests: PullRequestList;
  pullRequest: PullRequest | null;
  onPullRequestsShown: () => void;
  onOpenPullRequest: (number: number) => void;
  mode: ReviewMode;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  hasRepoUpdates: boolean;
  refreshing: boolean;
  newPrCommitCount: number;
  refs: GitRef[];
  baseRef: string;
  headRef: string;
  comparison: Comparison | null;
  prCommit: CommitDetail | null;
  prCommitRange: CommitRange | null;
  prTab: PrTab;
  commit: CommitDetail | null;
  commitRange: CommitRange | null;
  files: Change[];
  viewedFiles: Set<string>;
  layout: DiffLayout;
  allCollapsed: boolean;
  openCommentCount: number;
  pendingCommentCount: number;
  threads: ReviewThread[];
  currentScopeKey: string;
  outdatedThreadIds: ReadonlySet<string>;
  onToggleSidebar: () => void;
  onToggleInspector: () => void;
  onRefreshRepo: () => void;
  onDismissUpdates: () => void;
  onBaseChange: (ref: string) => void;
  onHeadChange: (ref: string) => void;
  onSwapRefs: () => void;
  onPrTabChange: (tab: PrTab) => void;
  onResetPrCommit: () => void;
  onResetCommitRange: () => void;
  onLayoutChange: (layout: DiffLayout) => void;
  onToggleCollapseAll: () => void;
  onSubmitReview: (decision: ReviewDecision, summary: string) => Promise<boolean>;
  onCloseAllComments: () => void;
  onDeleteAllComments: () => void;
  onJumpToThread: (thread: ReviewThread) => void;
}

export function PrHeader({
  repoId,
  pullRequests,
  pullRequest,
  onPullRequestsShown,
  onOpenPullRequest,
  mode,
  sidebarOpen,
  inspectorOpen,
  hasRepoUpdates,
  refreshing,
  newPrCommitCount,
  refs,
  baseRef,
  headRef,
  comparison,
  prCommit,
  prCommitRange,
  prTab,
  commit,
  commitRange,
  files,
  viewedFiles,
  layout,
  allCollapsed,
  openCommentCount,
  pendingCommentCount,
  threads,
  currentScopeKey,
  outdatedThreadIds,
  onToggleSidebar,
  onToggleInspector,
  onRefreshRepo,
  onDismissUpdates,
  onBaseChange,
  onHeadChange,
  onSwapRefs,
  onPrTabChange,
  onResetPrCommit,
  onResetCommitRange,
  onLayoutChange,
  onToggleCollapseAll,
  onSubmitReview,
  onCloseAllComments,
  onDeleteAllComments,
  onJumpToThread,
}: PrHeaderProps) {
  const [reviewMenuOpen, setReviewMenuOpen] = useState(false);
  const [openMenuOpen, setOpenMenuOpen] = useState(false);
  const [decision, setDecision] = useState<ReviewDecision>('comment');
  const [summary, setSummary] = useState('');
  const [describedNumber, setDescribedNumber] = useState<number | null>(null);
  const describedPullRequest = mode === 'pr' && pullRequest?.number === describedNumber ? pullRequest : null;
  const newerPullRequest = pullRequests.status === 'ready' && pullRequest && comparison?.head.ref === headRef
    && fetchedPullRequestNumber(headRef) === pullRequest.number && comparison.head.revision !== pullRequest.headRevision
    ? pullRequest
    : null;
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const openPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!reviewMenuOpen && !openMenuOpen) return;
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (reviewMenuOpen && popoverRef.current && !popoverRef.current.contains(target)) {
        setReviewMenuOpen(false);
      }
      if (openMenuOpen && openPopoverRef.current && !openPopoverRef.current.contains(target)) {
        setOpenMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setReviewMenuOpen(false);
        setOpenMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openMenuOpen, reviewMenuOpen]);

  const totals = computeTotals(files);
  const viewedCount = files.filter(f => viewedFiles.has(f.after ?? f.before ?? '')).length;
  const showDiffControls = prTab === 'files';
  const suggestedBaseRef = useMemo(() => {
    const suggestedId = comparison && comparison.head.ref === headRef ? comparison.suggestedBase : null;
    if (!suggestedId || suggestedId === baseRef || suggestedId === headRef) return null;
    return refs.find(r => r.id === suggestedId) ?? null;
  }, [baseRef, comparison, headRef, refs]);
  const pendingGroups = useMemo(() => collectPendingReviewGroups(threads), [threads]);
  const openThreads = useMemo(() =>
    threads
      .filter(thread => thread.status === 'open')
      .sort((a, b) =>
        a.path.localeCompare(b.path) ||
        a.startLine - b.startLine ||
        a.endLine - b.endLine ||
        a.side.localeCompare(b.side) ||
        a.createdAt.localeCompare(b.createdAt)),
  [threads]);
  const totalCommentCount = threads.length;

  const handleSubmit = async () => {
    const ok = await onSubmitReview(decision, summary);
    if (ok) {
      setSummary('');
      setReviewMenuOpen(false);
    }
  };

  return (
    <section className="pr-header" aria-label="レビューヘッダー">
      {mode === 'pr' ? (
        <div className="pr-top-row">
          <div className="compare-picker">
            <RefPicker
              ariaLabel="比較元ブランチ"
              prefixLabel="base"
              refs={refs}
              value={baseRef}
              disabled={!refs.length}
              onChange={onBaseChange}
            />
            <span className="compare-arrow" aria-hidden="true">←</span>
            <RefPicker
              ariaLabel="比較先ブランチ"
              prefixLabel="compare"
              refs={refs}
              value={headRef}
              disabled={!refs.length}
              onChange={onHeadChange}
            />
            <button
              type="button"
              className="icon-btn"
              title="base と compare を入れ替える"
              aria-label="base と compare を入れ替える"
              disabled={!baseRef || !headRef}
              onClick={onSwapRefs}
            >
              <SwapIcon />
            </button>
            {suggestedBaseRef && (
              <button
                type="button"
                className="parent-base-btn"
                title={`推定された親ブランチ ${suggestedBaseRef.name} を base にセット`}
                onClick={() => onBaseChange(suggestedBaseRef.id)}
              >
                <span className="parent-base-label">親に合わせる:</span>
                <span className="parent-base-name">{suggestedBaseRef.name}</span>
              </button>
            )}
            {comparison && (
              <code className="sha-range">
                {shortSha(comparison.mergeBase)}…{shortSha(comparison.head.revision)}
              </code>
            )}
            <div className="pull-picker">
              {pullRequest && (
                <button
                  type="button"
                  className="pull-toggle"
                  aria-expanded={describedPullRequest !== null}
                  title={describedPullRequest ? 'PR の説明を閉じる' : `PR の説明を表示\n${pullRequest.title}${pullRequest.stack ? `\nStack の ${pullRequest.stack.size} 件中 ${pullRequest.stack.position} 番目（1 が土台側）` : ''}`}
                  onClick={() => setDescribedNumber(describedPullRequest ? null : pullRequest.number)}
                >
                  <PullRequestIcon />
                  <span className="pull-toggle-number">#{pullRequest.number}</span>
                  {pullRequest.stack && (
                    <span className="pull-stack">Stack {pullRequest.stack.position}/{pullRequest.stack.size}</span>
                  )}
                  <span className="pull-toggle-title">{pullRequest.title}</span>
                </button>
              )}
              {newerPullRequest && (
                <button
                  type="button"
                  className="pull-newer"
                  title="この PR に新しいコミットがあります"
                  onClick={() => onOpenPullRequest(newerPullRequest.number)}
                >
                  最新を開く
                </button>
              )}
              <PullRequestMenu
                pullRequests={pullRequests}
                shownNumber={pullRequest?.number ?? null}
                onOpen={onPullRequestsShown}
                onSelect={onOpenPullRequest}
              />
            </div>
          </div>
          <div className="diffstat-summary">
            <Diffstat additions={totals.additions} deletions={totals.deletions} />
          </div>
        </div>
      ) : (
        <div className="pr-top-row">
          <div className="commit-summary-info">
            {commitRange ? (
              <>
                <code className="sha-pill">
                  {shortSha(commitRange.from.revision)}{commitRange.direct ? ' ↔ ' : '…'}{shortSha(commitRange.to.revision)}
                </code>
                <h1
                  className="commit-subject"
                  title={`${commitRange.from.subject || '件名なし'} 〜 ${commitRange.to.subject || '件名なし'}`}
                >
                  {commitRange.direct
                    ? '2 コミット間の差分'
                    : `${commitRange.commits.length}${commitRange.moreCommits ? '+' : ''} 件のコミット差分`}
                </h1>
                <span
                  className="commit-meta commit-range-meta"
                  title={`${commitRange.from.subject || '件名なし'}\n〜\n${commitRange.to.subject || '件名なし'}`}
                >
                  {commitRange.to.subject || '件名なし'}
                </span>
                <button type="button" className="link-btn" onClick={onResetCommitRange}>
                  単一に戻す
                </button>
              </>
            ) : commit && (
              <>
                <code className="sha-pill">{shortSha(commit.revision)}</code>
                <h1 className="commit-subject">{commit.subject || '件名なし'}</h1>
                <span className="commit-meta">{commit.author} · {commit.date.slice(0, 10)}</span>
              </>
            )}
          </div>
          {(commit || commitRange) && (
            <div className="diffstat-summary">
              <Diffstat additions={totals.additions} deletions={totals.deletions} />
            </div>
          )}
        </div>
      )}

      <div className="pr-sub-row">
        <div className="pr-tabs-group">
          <button
            type="button"
            className={`icon-btn sidebar-toggle pr-sidebar-toggle${sidebarOpen ? ' active' : ''}`}
            title={sidebarOpen ? '左サイドバーを閉じる (⌘B)' : '左サイドバーを開く (⌘B)'}
            aria-label={sidebarOpen ? '左サイドバーを閉じる (⌘B)' : '左サイドバーを開く (⌘B)'}
            aria-expanded={sidebarOpen}
            onClick={onToggleSidebar}
          >
            <SidebarIcon />
          </button>
          {mode === 'pr' ? (
            <div className="pr-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={prTab === 'files'}
                className={`pr-tab${prTab === 'files' ? ' active' : ''}`}
                onClick={() => onPrTabChange('files')}
              >
                Files changed <span className="count-pill">{comparison?.files.length ?? 0}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={prTab === 'commits'}
                className={`pr-tab${prTab === 'commits' ? ' active' : ''}`}
                onClick={() => onPrTabChange('commits')}
              >
                Commits <span className="count-pill">{comparison?.commits.length ?? 0}</span>
                {newPrCommitCount > 0 && (
                  <span className="tab-new-badge" title={`新規コミット ${newPrCommitCount} 件`}>
                    +{newPrCommitCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={prTab === 'diagram'}
                className={`pr-tab${prTab === 'diagram' ? ' active' : ''}`}
                onClick={() => onPrTabChange('diagram')}
              >
                Diagram
              </button>
            </div>
          ) : (
            <div className="pr-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={prTab !== 'diagram'}
                className={`pr-tab${prTab !== 'diagram' ? ' active' : ''}`}
                onClick={() => onPrTabChange('files')}
              >
                Files changed <span className="count-pill">{files.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={prTab === 'diagram'}
                className={`pr-tab${prTab === 'diagram' ? ' active' : ''}`}
                onClick={() => onPrTabChange('diagram')}
              >
                Diagram
              </button>
            </div>
          )}

          {mode === 'pr' && prCommit && (
            <div className="scope-banner">
              <span className="scope-dot" aria-hidden="true" />
              <code>{shortSha(prCommit.revision)}</code>
              <span className="scope-subject" title={prCommit.subject || '件名なし'}>
                {prCommit.subject || '件名なし'}
              </span>
              <button type="button" className="link-btn" onClick={onResetPrCommit}>
                すべての変更に戻る
              </button>
            </div>
          )}
          {mode === 'pr' && prCommitRange && (
            <div className="scope-banner">
              <span className="scope-dot" aria-hidden="true" />
              <code>
                {shortSha(prCommitRange.from.revision)}{prCommitRange.direct ? ' ↔ ' : '…'}{shortSha(prCommitRange.to.revision)}
              </code>
              <span
                className="scope-subject"
                title={`${prCommitRange.from.subject || '件名なし'}\n→\n${prCommitRange.to.subject || '件名なし'}`}
              >
                {prCommitRange.direct
                  ? '2 コミット間'
                  : `${prCommitRange.commits.length}${prCommitRange.moreCommits ? '+' : ''} コミット`} · {prCommitRange.from.subject || '件名なし'} → {prCommitRange.to.subject || '件名なし'}
              </span>
              <button type="button" className="link-btn" onClick={onResetPrCommit}>
                すべての変更に戻る
              </button>
            </div>
          )}
        </div>

        <div className="pr-sub-right">
          <div className="comment-bulk-bar" role="group" aria-label="レビューコメント操作">
            <div ref={popoverRef} className="review-submit-wrap">
              <button
                type="button"
                className={`review-submit-trigger${pendingCommentCount > 0 ? ' primary' : ' ghost-btn'}`}
                aria-expanded={reviewMenuOpen}
                onClick={() => {
                  setOpenMenuOpen(false);
                  setReviewMenuOpen(prev => !prev);
                }}
              >
                <CommentIcon />
                <span>{pendingCommentCount > 0 ? 'Finish review' : 'Review'}</span>
                {pendingCommentCount > 0 && (
                  <span className="review-count-badge pending">
                    {pendingCommentCount}
                  </span>
                )}
                <CaretDownIcon />
              </button>

              {reviewMenuOpen && (
                <div className="review-popover" role="dialog" aria-label="レビューを提出">
                  <div className="review-popover-title">
                    <span>Finish your review</span>
                    <span className="review-popover-counts">
                      Pending {pendingCommentCount}件
                    </span>
                  </div>
                  <textarea
                    className="comment-textarea"
                    rows={3}
                    autoFocus
                    placeholder="Submit コメント（空欄でも OK）"
                    value={summary}
                    onChange={e => setSummary(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        void handleSubmit();
                      }
                    }}
                  />
                  <div className="review-decision-list" role="radiogroup" aria-label="レビュー種別">
                    <label className={`review-decision-item${decision === 'comment' ? ' selected' : ''}`}>
                      <input
                        type="radio"
                        name="review-decision"
                        checked={decision === 'comment'}
                        onChange={() => setDecision('comment')}
                      />
                      <span>
                        <strong>Comment</strong>
                        <small>一般的なフィードバック・確認事項として渡す</small>
                      </span>
                    </label>
                    <label className={`review-decision-item${decision === 'request_changes' ? ' selected' : ''}`}>
                      <input
                        type="radio"
                        name="review-decision"
                        checked={decision === 'request_changes'}
                        onChange={() => setDecision('request_changes')}
                      />
                      <span>
                        <strong>Request changes</strong>
                        <small>修正が必要な指摘として AI に渡す</small>
                      </span>
                    </label>
                  </div>
                  <div className="review-popover-footer">
                    <button type="button" className="ghost-btn" onClick={() => setReviewMenuOpen(false)}>
                      閉じる
                    </button>
                    <button type="button" className="primary" onClick={() => void handleSubmit()}>
                      Submit &amp; コピー
                    </button>
                  </div>

                  {pendingGroups.length > 0 && (
                    <div className="review-pending-section">
                      <div className="review-pending-heading">
                        送信対象のコメント ({pendingCommentCount}件)
                      </div>
                      <div className="review-pending-list">
                        {pendingGroups.map(({ thread, messages }) => {
                          const isOutdated = outdatedThreadIds.has(thread.id);
                          const isOtherScope = Boolean(
                            thread.origin?.scopeKey && currentScopeKey && thread.origin.scopeKey !== currentScopeKey,
                          );
                          return (
                            <button
                              key={thread.id}
                              type="button"
                              className="review-pending-item"
                              title={`${thread.path} ${formatLineRange(thread.startLine, thread.endLine)}${thread.origin?.label ? ` (${thread.origin.label})` : ''}`}
                              onClick={() => {
                                setReviewMenuOpen(false);
                                onJumpToThread(thread);
                              }}
                            >
                              <div className="review-pending-item-head">
                                <span className="review-pending-file">{baseName(thread.path)}</span>
                                <code className="review-pending-line">
                                  {formatLineRange(thread.startLine, thread.endLine)}
                                </code>
                                {thread.origin?.label && (
                                  <code
                                    className={`review-origin-badge${isOtherScope ? ' other-scope' : ''}`}
                                    title={isOtherScope ? 'クリックでこのコミット／差分に切り替えてジャンプ' : undefined}
                                  >
                                    {thread.origin.label}
                                  </code>
                                )}
                                {isOutdated && <span className="outdated-pill">Outdated</span>}
                                <span className={`side-badge ${thread.side}`}>
                                  {thread.side === 'before' ? '変更前' : '変更後'}
                                </span>
                              </div>
                              <div className="review-pending-bodies">
                                {messages.map(message => (
                                  <div key={message.id} className="review-pending-body">
                                    {message.body}
                                  </div>
                                ))}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {totalCommentCount > 0 && (
              <>
                <div ref={openPopoverRef} className="review-submit-wrap">
                  <button
                    type="button"
                    className="ghost-btn comment-bulk-btn"
                    disabled={openCommentCount === 0}
                    aria-expanded={openMenuOpen}
                    title="Open スレッド一覧を開いてジャンプ"
                    onClick={() => {
                      setReviewMenuOpen(false);
                      setOpenMenuOpen(prev => !prev);
                    }}
                  >
                    <span>Open</span>
                    <span className="count-pill comment-bulk-count">{openCommentCount}</span>
                    <CaretDownIcon />
                  </button>

                  {openMenuOpen && openThreads.length > 0 && (
                    <div className="review-popover open-threads-popover" role="dialog" aria-label="Open スレッド一覧">
                      <div className="review-popover-title">
                        <span>Open スレッド</span>
                        <span className="review-popover-counts">{openThreads.length}件</span>
                      </div>
                      <div className="review-pending-list open-threads-list">
                        {openThreads.map(thread => {
                          const hasPending = thread.messages.some(m => m.pending);
                          const isOutdated = outdatedThreadIds.has(thread.id);
                          const isOtherScope = Boolean(
                            thread.origin?.scopeKey && currentScopeKey && thread.origin.scopeKey !== currentScopeKey,
                          );
                          const preview = thread.messages[thread.messages.length - 1]?.body ?? '';
                          return (
                            <button
                              key={thread.id}
                              type="button"
                              className={`review-pending-item${hasPending ? '' : ' is-submitted'}`}
                              title={`${thread.path} ${formatLineRange(thread.startLine, thread.endLine)}${thread.origin?.label ? ` (${thread.origin.label})` : ''}`}
                              onClick={() => {
                                setOpenMenuOpen(false);
                                onJumpToThread(thread);
                              }}
                            >
                              <div className="review-pending-item-head">
                                <span className="review-pending-file">{baseName(thread.path)}</span>
                                <code className="review-pending-line">
                                  {formatLineRange(thread.startLine, thread.endLine)}
                                </code>
                                {thread.origin?.label && (
                                  <code
                                    className={`review-origin-badge${isOtherScope ? ' other-scope' : ''}`}
                                    title={isOtherScope ? 'クリックでこのコミット／差分に切り替えてジャンプ' : undefined}
                                  >
                                    {thread.origin.label}
                                  </code>
                                )}
                                {hasPending && <span className="pending-pill">Pending</span>}
                                {isOutdated && <span className="outdated-pill">Outdated</span>}
                                <span className={`side-badge ${thread.side}`}>
                                  {thread.side === 'before' ? '変更前' : '変更後'}
                                </span>
                              </div>
                              <div className="review-pending-body">{preview}</div>
                              {thread.messages.length > 1 && (
                                <div className="open-thread-replies">全 {thread.messages.length} 件のコメント</div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  className="ghost-btn comment-bulk-btn"
                  disabled={openCommentCount === 0}
                  title={`Open スレッド ${openCommentCount} 件をすべて Close にする`}
                  onClick={onCloseAllComments}
                >
                  すべてClose
                </button>
                <button
                  type="button"
                  className="ghost-btn comment-bulk-btn danger"
                  title="このリポジトリのコメントをすべて削除する"
                  onClick={onDeleteAllComments}
                >
                  <TrashIcon />
                  すべて削除
                </button>
              </>
            )}
          </div>

          {showDiffControls && (
            <div className="diff-controls">

            {files.length > 0 && (
              <div className="viewed-progress">
                <span className="viewed-text">{viewedCount} / {files.length} 確認済み</span>
                <span className="progress-track">
                  <span
                    className="progress-fill"
                    style={{ width: `${Math.round((viewedCount / files.length) * 100)}%` }}
                  />
                </span>
              </div>
            )}
            <div className="segmented small" role="group" aria-label="差分表示形式">
              <button
                type="button"
                className={`segmented-btn${layout === 'split' ? ' active' : ''}`}
                aria-pressed={layout === 'split'}
                title="Split 表示に切替 (S)"
                onClick={() => onLayoutChange('split')}
              >
                Split
              </button>
              <button
                type="button"
                className={`segmented-btn${layout === 'unified' ? ' active' : ''}`}
                aria-pressed={layout === 'unified'}
                title="Unified 表示に切替 (S)"
                onClick={() => onLayoutChange('unified')}
              >
                Unified
              </button>
            </div>
              <button
                type="button"
                className="ghost-btn"
                disabled={!files.length}
                onClick={onToggleCollapseAll}
              >
                {allCollapsed ? 'すべて展開' : 'すべて折りたたむ'}
              </button>
            </div>
          )}
          <button
            type="button"
            className={`icon-btn pr-sidebar-toggle refresh-btn${refreshing ? ' spinning' : ''}${hasRepoUpdates ? ' has-updates' : ''}`}
            title="最新のコミット・ブランチを読み込む"
            aria-label="最新のコミット・ブランチを読み込む"
            disabled={refreshing}
            onClick={onRefreshRepo}
          >
            <RefreshIcon />
          </button>
          <button
            type="button"
            className={`icon-btn sidebar-toggle pr-sidebar-toggle${inspectorOpen ? ' active' : ''}`}
            title={inspectorOpen ? '右サイドバーを閉じる (⌘⌥B)' : '右サイドバーを開く (⌘⌥B)'}
            aria-label={inspectorOpen ? '右サイドバーを閉じる (⌘⌥B)' : '右サイドバーを開く (⌘⌥B)'}
            aria-expanded={inspectorOpen}
            onClick={onToggleInspector}
          >
            <RightSidebarIcon />
          </button>
        </div>
      </div>

      {hasRepoUpdates && (
        <div className="repo-update-banner" role="status" aria-live="polite">
          <div className="repo-update-text">
            <span className="repo-update-dot" aria-hidden="true" />
            <span>新しいコミットまたはブランチの更新があります</span>
          </div>
          <div className="repo-update-actions">
            <button
              type="button"
              className="primary repo-update-btn"
              disabled={refreshing}
              onClick={onRefreshRepo}
            >
              {refreshing ? '更新中…' : '今すぐ更新'}
            </button>
            <button
              type="button"
              className="ghost-btn repo-update-dismiss"
              onClick={onDismissUpdates}
            >
              閉じる
            </button>
          </div>
        </div>
      )}
      {describedPullRequest && (
        <PullRequestDescription
          key={describedPullRequest.number}
          repoId={repoId}
          pullRequest={describedPullRequest}
          shownRevision={comparison?.head.revision ?? null}
          onOpenPullRequest={() => onOpenPullRequest(describedPullRequest.number)}
        />
      )}
    </section>
  );
}
