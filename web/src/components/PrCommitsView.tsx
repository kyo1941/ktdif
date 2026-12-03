import type { CommitEntry } from '../api';
import { shortSha } from '../lib/diff';

interface PrCommitsViewProps {
  commits: CommitEntry[];
  moreCommits: boolean;
  onSelectCommit: (revision: string) => void;
}

export function PrCommitsView({ commits, moreCommits, onSelectCommit }: PrCommitsViewProps) {
  if (!commits.length) {
    return (
      <div className="pr-commits">
        <div className="stream-placeholder">
          <h2>この比較範囲にコミットはありません</h2>
        </div>
      </div>
    );
  }
  return (
    <div className="pr-commits">
      {commits.map(commit => (
        <button
          key={commit.revision}
          type="button"
          className="commit-card"
          onClick={() => onSelectCommit(commit.revision)}
        >
          <div className="commit-card-main">
            <div className="commit-card-subject">{commit.subject || '件名なし'}</div>
            <div className="commit-card-meta">
              {commit.author} · {commit.date.slice(0, 10)}
            </div>
          </div>
          <div className="commit-card-right">
            <code className="sha-pill">{shortSha(commit.revision)}</code>
          </div>
        </button>
      ))}
      {moreCommits && <p className="folder-status">先頭 200 件のコミットを表示しています。</p>}
    </div>
  );
}
