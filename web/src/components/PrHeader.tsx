import type { Change, CommitDetail, Comparison, DiffLayout, GitRef, PrTab, ReviewMode } from '../api';
import { computeTotals, shortSha } from '../lib/diff';
import { Diffstat } from './Diffstat';
import { SwapIcon } from './Icons';

interface PrHeaderProps {
  mode: ReviewMode;
  refs: GitRef[];
  baseRef: string;
  headRef: string;
  comparison: Comparison | null;
  prCommit: CommitDetail | null;
  prTab: PrTab;
  commit: CommitDetail | null;
  files: Change[];
  viewedFiles: Set<string>;
  layout: DiffLayout;
  allCollapsed: boolean;
  onBaseChange: (ref: string) => void;
  onHeadChange: (ref: string) => void;
  onSwapRefs: () => void;
  onPrTabChange: (tab: PrTab) => void;
  onResetPrCommit: () => void;
  onLayoutChange: (layout: DiffLayout) => void;
  onToggleCollapseAll: () => void;
}

function RefOptions({ refs }: { refs: GitRef[] }) {
  const groups: Array<['local' | 'remote' | 'tag', string]> = [
    ['local', 'ローカルブランチ'],
    ['remote', 'リモートブランチ'],
    ['tag', 'タグ'],
  ];
  return (
    <>
      {groups.map(([kind, label]) => {
        const entries = refs.filter(r => r.kind === kind);
        if (!entries.length) return null;
        return (
          <optgroup key={kind} label={label}>
            {entries.map(ref => (
              <option key={ref.id} value={ref.id}>
                {ref.name}{ref.current ? ' (現在)' : ''}
              </option>
            ))}
          </optgroup>
        );
      })}
    </>
  );
}

export function PrHeader({
  mode,
  refs,
  baseRef,
  headRef,
  comparison,
  prCommit,
  prTab,
  commit,
  files,
  viewedFiles,
  layout,
  allCollapsed,
  onBaseChange,
  onHeadChange,
  onSwapRefs,
  onPrTabChange,
  onResetPrCommit,
  onLayoutChange,
  onToggleCollapseAll,
}: PrHeaderProps) {
  const totals = computeTotals(files);
  const viewedCount = files.filter(f => viewedFiles.has(f.after ?? f.before ?? '')).length;
  const showDiffControls = mode === 'commit' || prTab === 'files';

  return (
    <section className="pr-header" aria-label="レビューヘッダー">
      {mode === 'pr' ? (
        <div className="pr-top-row">
          <div className="compare-picker">
            <label className="ref-select-group">
              <span className="ref-label">base</span>
              <select
                aria-label="比較元ブランチ"
                value={baseRef}
                disabled={!refs.length}
                onChange={e => onBaseChange(e.target.value)}
              >
                <RefOptions refs={refs} />
              </select>
            </label>
            <span className="compare-arrow" aria-hidden="true">←</span>
            <label className="ref-select-group">
              <span className="ref-label">compare</span>
              <select
                aria-label="比較先ブランチ"
                value={headRef}
                disabled={!refs.length}
                onChange={e => onHeadChange(e.target.value)}
              >
                <RefOptions refs={refs} />
              </select>
            </label>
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
            {comparison && (
              <code className="sha-range">
                {shortSha(comparison.mergeBase)}…{shortSha(comparison.head.revision)}
              </code>
            )}
          </div>
          <div className="diffstat-summary">
            <Diffstat additions={totals.additions} deletions={totals.deletions} />
          </div>
        </div>
      ) : (
        <div className="pr-top-row">
          <div className="commit-summary-info">
            {commit && (
              <>
                <code className="sha-pill">{shortSha(commit.revision)}</code>
                <h1 className="commit-subject">{commit.subject || '件名なし'}</h1>
                <span className="commit-meta">{commit.author} · {commit.date.slice(0, 10)}</span>
              </>
            )}
          </div>
          {commit && (
            <div className="diffstat-summary">
              <Diffstat additions={totals.additions} deletions={totals.deletions} />
            </div>
          )}
        </div>
      )}

      <div className="pr-sub-row">
        <div className="pr-tabs-group">
          {mode === 'pr' && (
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
              </button>
            </div>
          )}

          {mode === 'pr' && prCommit && (
            <div className="scope-banner">
              <span className="scope-dot" aria-hidden="true" />
              <code>{shortSha(prCommit.revision)}</code>
              <span className="scope-subject">{prCommit.subject}</span>
              <button type="button" className="link-btn" onClick={onResetPrCommit}>
                すべての変更に戻る
              </button>
            </div>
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
                onClick={() => onLayoutChange('split')}
              >
                Split
              </button>
              <button
                type="button"
                className={`segmented-btn${layout === 'unified' ? ' active' : ''}`}
                aria-pressed={layout === 'unified'}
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
      </div>
    </section>
  );
}
