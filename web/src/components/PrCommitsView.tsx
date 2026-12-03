import { Fragment } from 'react';
import type { CommitEntry } from '../api';
import { findNewCommitBoundary, shortSha } from '../lib/diff';

interface PrCommitsViewProps {
  commits: CommitEntry[];
  newRevisions: ReadonlySet<string>;
  moreCommits: boolean;
  onSelectCommit: (revision: string) => void;
}

export function PrCommitsView({ commits, newRevisions, moreCommits, onSelectCommit }: PrCommitsViewProps) {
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

  return (
    <div className="pr-commits">
      {commits.map((commit, idx) => {
        const isNew = newRevisions.has(commit.revision);
        return (
          <Fragment key={commit.revision}>
            {idx === boundary && (
              <div className="new-commits-divider" role="separator" aria-label="ここまで新規コミット">
                <span>新規</span>
              </div>
            )}
            <button
              type="button"
              className={`commit-card${isNew ? ' is-new' : ''}`}
              onClick={() => onSelectCommit(commit.revision)}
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
