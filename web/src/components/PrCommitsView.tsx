import { Fragment, useEffect, useMemo, useState } from 'react';
import type { CommitEntry } from '../api';
import { findNewCommitBoundary, shortSha } from '../lib/diff';

interface PrCommitsViewProps {
  commits: CommitEntry[];
  newRevisions: ReadonlySet<string>;
  moreCommits: boolean;
  activeSingleRevision: string | null;
  activeRangeRevisions: ReadonlySet<string>;
  activeRangeAnchor: string | null;
  onSelectCommit: (revision: string) => void;
  onSelectCommitRange: (from: string, to: string) => void;
}

export function PrCommitsView({
  commits,
  newRevisions,
  moreCommits,
  activeSingleRevision,
  activeRangeRevisions,
  activeRangeAnchor,
  onSelectCommit,
  onSelectCommitRange,
}: PrCommitsViewProps) {
  const [draftAnchorIdx, setDraftAnchorIdx] = useState<number | null>(null);

  const commitKey = useMemo(() => commits.map(c => c.revision).join(','), [commits]);
  useEffect(() => {
    setDraftAnchorIdx(null);
  }, [commitKey]);

  if (!commits.length) {
    return (
      <div className="pr-commits">
        <div className="stream-placeholder">
          <h2>この比較範囲にコミットはありません</h2>
        </div>
      </div>
    );
  }

  const boundary = findNewCommitBoundary(commits, newRevisions);
  const draftAnchor = draftAnchorIdx !== null ? commits[draftAnchorIdx] ?? null : null;

  const newIndices = commits
    .map((commit, idx) => (newRevisions.has(commit.revision) ? idx : -1))
    .filter(idx => idx >= 0);

  const handleCardClick = (idx: number, extendRange: boolean) => {
    const clicked = commits[idx];
    if (!clicked) return;
    if (!extendRange) {
      setDraftAnchorIdx(null);
      onSelectCommit(clicked.revision);
      return;
    }

    if (draftAnchorIdx !== null) {
      if (draftAnchorIdx === idx) {
        setDraftAnchorIdx(null);
        return;
      }
      const min = Math.min(draftAnchorIdx, idx);
      const max = Math.max(draftAnchorIdx, idx);
      setDraftAnchorIdx(null);
      onSelectCommitRange(commits[max].revision, commits[min].revision);
      return;
    }

    const existingAnchorRev = activeRangeAnchor ?? activeSingleRevision;
    const existingAnchorIdx = existingAnchorRev
      ? commits.findIndex(c => c.revision === existingAnchorRev)
      : -1;
    if (existingAnchorIdx >= 0 && existingAnchorIdx !== idx) {
      const min = Math.min(existingAnchorIdx, idx);
      const max = Math.max(existingAnchorIdx, idx);
      onSelectCommitRange(commits[max].revision, commits[min].revision);
      return;
    }

    setDraftAnchorIdx(idx);
  };

  return (
    <div className="pr-commits">
      <div className={`pr-commits-toolbar${draftAnchor ? ' active' : ''}`}>
        {draftAnchor ? (
          <>
            <div className="pr-commits-toolbar-info">
              <span className="count-pill range-selection-pill">起点を選択中</span>
              <code className="sha-range">{shortSha(draftAnchor.revision)}</code>
              <span className="pr-commits-hint">もう 1 つのコミットを Shift+クリックすると区間差分を表示します</span>
            </div>
            <div className="pr-commits-toolbar-actions">
              <button type="button" className="ghost-btn small-btn" onClick={() => setDraftAnchorIdx(null)}>
                キャンセル
              </button>
              <button type="button" className="primary small-btn" onClick={() => onSelectCommit(draftAnchor.revision)}>
                このコミットを見る
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="pr-commits-toolbar-info">
              <span className="pr-commits-hint">
                クリックで 1 コミット表示 · Shift+クリックで 2 点選んで複数コミットの区間を比較
              </span>
            </div>
            {newIndices.length >= 2 && (
              <div className="pr-commits-toolbar-actions">
                <button
                  type="button"
                  className="ghost-btn small-btn"
                  onClick={() => {
                    const oldest = commits[newIndices[newIndices.length - 1]];
                    const newest = commits[newIndices[0]];
                    if (oldest && newest) onSelectCommitRange(oldest.revision, newest.revision);
                  }}
                >
                  新規 {newIndices.length} 件の差分を見る
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {commits.map((commit, idx) => {
        const isNew = newRevisions.has(commit.revision);
        const isDraftAnchor = draftAnchorIdx === idx;
        const isActiveScope = draftAnchorIdx === null && (
          commit.revision === activeSingleRevision || activeRangeRevisions.has(commit.revision)
        );
        return (
          <Fragment key={commit.revision}>
            {idx === boundary && (
              <div className="new-commits-divider" role="separator" aria-label="ここまで新規コミット">
                <span>新規</span>
              </div>
            )}
            <button
              type="button"
              className={`commit-card${isNew ? ' is-new' : ''}${isDraftAnchor ? ' is-selected' : ''}${isActiveScope ? ' is-active-scope' : ''}`}
              title={`${commit.subject || '件名なし'}\nShift+クリックで複数コミットの区間を比較`}
              onMouseDown={event => {
                if (event.shiftKey) event.preventDefault();
              }}
              onClick={event => handleCardClick(idx, event.shiftKey || event.metaKey || event.ctrlKey)}
            >
              <div className="commit-card-main">
                <div className="commit-card-subject">
                  {isNew && <span className="commit-new-pill">新規</span>}
                  <span>{commit.subject || '件名なし'}</span>
                </div>
                <div className="commit-card-meta">
                  {commit.author} · {commit.date.slice(0, 10)}
                </div>
              </div>
              <div className="commit-card-right">
                {isDraftAnchor && <span className="commit-active-pill">起点</span>}
                {isActiveScope && <span className="commit-active-pill">表示中</span>}
                <code className="sha-pill">{shortSha(commit.revision)}</code>
              </div>
            </button>
          </Fragment>
        );
      })}
      {moreCommits && <p className="folder-status">先頭 200 件のコミットを表示しています。</p>}
    </div>
  );
}
