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

interface DraftRange {
  anchor: number;
  end: number;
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
  const [draft, setDraft] = useState<DraftRange | null>(null);

  const commitKey = useMemo(() => commits.map(c => c.revision).join(','), [commits]);
  useEffect(() => {
    setDraft(null);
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
  const draftMin = draft ? Math.min(draft.anchor, draft.end) : -1;
  const draftMax = draft ? Math.max(draft.anchor, draft.end) : -1;
  const draftCount = draft ? draftMax - draftMin + 1 : 0;
  // Commits are ordered newest-first, so draftMax is oldest and draftMin is newest.
  const draftNewest = draft ? commits[draftMin] : null;
  const draftOldest = draft ? commits[draftMax] : null;

  const newIndices = commits
    .map((commit, idx) => (newRevisions.has(commit.revision) ? idx : -1))
    .filter(idx => idx >= 0);

  const toggleCheckbox = (idx: number) => {
    setDraft(prev => {
      if (!prev) return { anchor: idx, end: idx };
      const min = Math.min(prev.anchor, prev.end);
      const max = Math.max(prev.anchor, prev.end);
      if (min === max) {
        return idx === min ? null : { anchor: prev.anchor, end: idx };
      }
      if (idx === min) return { anchor: max, end: min + 1 };
      if (idx === max) return { anchor: min, end: max - 1 };
      return { anchor: prev.anchor, end: idx };
    });
  };

  const handleCardClick = (idx: number, extendRange: boolean) => {
    const clicked = commits[idx];
    if (!clicked) return;
    if (!extendRange) {
      onSelectCommit(clicked.revision);
      return;
    }

    if (draft) {
      if (draft.anchor === idx) {
        setDraft({ anchor: idx, end: idx });
        return;
      }
      const min = Math.min(draft.anchor, idx);
      const max = Math.max(draft.anchor, idx);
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

    setDraft({ anchor: idx, end: idx });
  };

  const openDraftDiff = () => {
    if (!draftOldest || !draftNewest) return;
    if (draftCount === 1) {
      onSelectCommit(draftNewest.revision);
    } else {
      onSelectCommitRange(draftOldest.revision, draftNewest.revision);
    }
  };

  return (
    <div className="pr-commits">
      <div className={`pr-commits-toolbar${draft ? ' active' : ''}`}>
        {draft && draftOldest && draftNewest ? (
          <>
            <div className="pr-commits-toolbar-info">
              <span className="count-pill range-selection-pill">{draftCount} コミット選択中</span>
              {draftCount > 1 ? (
                <code className="sha-range">
                  {shortSha(draftOldest.revision)}…{shortSha(draftNewest.revision)}
                </code>
              ) : (
                <span className="pr-commits-hint">もう 1 つ選ぶと区間の差分を比較できます</span>
              )}
            </div>
            <div className="pr-commits-toolbar-actions">
              <button type="button" className="ghost-btn small-btn" onClick={() => setDraft(null)}>
                クリア
              </button>
              <button type="button" className="primary small-btn" onClick={openDraftDiff}>
                {draftCount > 1 ? 'この区間の差分を見る' : 'このコミットの差分を見る'}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="pr-commits-toolbar-info">
              <span className="pr-commits-hint">
                クリックで 1 コミット表示 · チェックボックスまたは Shift+クリックで複数コミットの区間を比較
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
        const isDraftSelected = draft !== null && idx >= draftMin && idx <= draftMax;
        const isActiveScope = !draft && (
          commit.revision === activeSingleRevision || activeRangeRevisions.has(commit.revision)
        );
        return (
          <Fragment key={commit.revision}>
            {idx === boundary && (
              <div className="new-commits-divider" role="separator" aria-label="ここまで新規コミット">
                <span>新規</span>
              </div>
            )}
            <div
              className={`commit-card${isNew ? ' is-new' : ''}${isDraftSelected ? ' is-selected' : ''}${isActiveScope ? ' is-active-scope' : ''}`}
            >
              <label
                className="commit-card-check"
                title="複数コミットの区間を選択"
                onClick={event => event.stopPropagation()}
              >
                <input
                  type="checkbox"
                  checked={isDraftSelected}
                  aria-label={`${shortSha(commit.revision)} を区間選択に含める`}
                  onChange={() => toggleCheckbox(idx)}
                />
              </label>
              <button
                type="button"
                className="commit-card-body"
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
                  {isActiveScope && <span className="commit-active-pill">表示中</span>}
                  <code className="sha-pill">{shortSha(commit.revision)}</code>
                </div>
              </button>
            </div>
          </Fragment>
        );
      })}
      {moreCommits && <p className="folder-status">先頭 200 件のコミットを表示しています。</p>}
    </div>
  );
}
