import { useMemo, useState } from 'react';
import type { CommitDecoration, CommitEntry, GitRef } from '../api';
import { shortSha } from '../lib/diff';
import { buildGitGraph } from '../lib/gitGraph';
import type { GitGraphRow, GraphSegment } from '../lib/gitGraph';

interface GitGraphViewProps {
  commits: CommitEntry[];
  selectedRevision: string | null;
  refs: GitRef[];
  historyRef: string;
  moreHistory: boolean;
  loadingHistory: boolean;
  onHistoryRefChange: (ref: string) => void;
  onSelectCommit: (revision: string) => void;
  onOpenCommitDiff: (revision: string) => void;
  onLoadMoreHistory: () => void;
}

const ROW_HEIGHT = 34;
const MID_Y = ROW_HEIGHT / 2;
const LANE_WIDTH = 14;
const PAD_LEFT = 12;
const COLOR_COUNT = 8;

function laneX(lane: number): number {
  return PAD_LEFT + lane * LANE_WIDTH;
}

function laneColor(colorIndex: number): string {
  return `var(--graph-${colorIndex % COLOR_COUNT})`;
}

function renderSegment(seg: GraphSegment, half: 'upper' | 'lower', key: string) {
  const x1 = laneX(seg.fromLane);
  const x2 = laneX(seg.toLane);
  const color = laneColor(seg.colorIndex);
  const y1 = half === 'upper' ? 0 : MID_Y;
  const y2 = half === 'upper' ? MID_Y : ROW_HEIGHT;

  if (seg.fromLane === seg.toLane) {
    return (
      <line
        key={key}
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke={color}
        strokeWidth={2}
        strokeLinecap="butt"
      />
    );
  }

  const dy = y2 - y1;
  const d = `M ${x1} ${y1} C ${x1} ${y1 + dy * 0.65}, ${x2} ${y1 + dy * 0.35}, ${x2} ${y2}`;
  return (
    <path
      key={key}
      d={d}
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="butt"
    />
  );
}

function formatCommitDate(iso: string): string {
  if (!iso) return '';
  return iso.slice(0, 16).replace('T', ' ');
}

function RefBadge({ refItem }: { refItem: CommitDecoration }) {
  const classes = [
    'graph-ref-badge',
    `kind-${refItem.kind}`,
    refItem.head ? 'is-head' : '',
  ].filter(Boolean).join(' ');
  return (
    <span className={classes} title={refItem.head && refItem.kind === 'local' ? `HEAD → ${refItem.name}` : refItem.name}>
      {refItem.head && refItem.kind === 'local' && <span className="graph-head-dot" aria-hidden="true" />}
      {refItem.name}
    </span>
  );
}

function matchesQuery(commit: CommitEntry, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  if (commit.subject.toLowerCase().includes(q)) return true;
  if (commit.author.toLowerCase().includes(q)) return true;
  if (commit.revision.toLowerCase().startsWith(q)) return true;
  if (commit.refs?.some(r => r.name.toLowerCase().includes(q))) return true;
  return false;
}

export function GitGraphView({
  commits,
  selectedRevision,
  refs,
  historyRef,
  moreHistory,
  loadingHistory,
  onHistoryRefChange,
  onSelectCommit,
  onOpenCommitDiff,
  onLoadMoreHistory,
}: GitGraphViewProps) {
  const [query, setQuery] = useState('');

  const graph = useMemo(() => buildGitGraph(commits), [commits]);
  const svgWidth = Math.max(28, PAD_LEFT + Math.max(1, graph.laneCount) * LANE_WIDTH + 6);
  const trimmedQuery = query.trim();

  const matchCount = useMemo(() => {
    if (!trimmedQuery) return commits.length;
    return commits.filter(c => matchesQuery(c, trimmedQuery)).length;
  }, [commits, trimmedQuery]);

  const refGroups: Array<['local' | 'remote' | 'tag', string]> = [
    ['local', 'ローカルブランチ'],
    ['remote', 'リモートブランチ'],
    ['tag', 'タグ'],
  ];

  const renderRow = (row: GitGraphRow) => {
    const { commit } = row;
    const selected = commit.revision === selectedRevision;
    const matched = matchesQuery(commit, trimmedQuery);
    const dimmed = Boolean(trimmedQuery) && !matched;
    const cx = laneX(row.lane);
    const dotColor = laneColor(row.colorIndex);

    return (
      <div
        key={commit.revision}
        role="option"
        tabIndex={0}
        aria-selected={selected}
        className={`graph-row${selected ? ' selected' : ''}${dimmed ? ' dimmed' : ''}${trimmedQuery && matched ? ' matched' : ''}`}
        onClick={() => onSelectCommit(commit.revision)}
        onDoubleClick={() => onOpenCommitDiff(commit.revision)}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            onOpenCommitDiff(commit.revision);
          } else if (event.key === ' ') {
            event.preventDefault();
            onSelectCommit(commit.revision);
          }
        }}
      >
        <div className="graph-lanes" style={{ width: `${svgWidth}px` }} aria-hidden="true">
          <svg width={svgWidth} height={ROW_HEIGHT} viewBox={`0 0 ${svgWidth} ${ROW_HEIGHT}`}>
            {row.upperSegments.map((seg, idx) => renderSegment(seg, 'upper', `u-${idx}`))}
            {row.lowerSegments.map((seg, idx) => renderSegment(seg, 'lower', `l-${idx}`))}
            {selected && (
              <circle
                cx={cx}
                cy={MID_Y}
                r={7}
                fill="none"
                stroke={dotColor}
                strokeOpacity={0.35}
                strokeWidth={2.5}
              />
            )}
            {row.isMerge ? (
              <circle
                cx={cx}
                cy={MID_Y}
                r={4.5}
                fill="var(--surface)"
                stroke={dotColor}
                strokeWidth={2.2}
              />
            ) : (
              <circle
                cx={cx}
                cy={MID_Y}
                r={4}
                fill={dotColor}
                stroke="var(--surface)"
                strokeWidth={1.4}
              />
            )}
          </svg>
        </div>

        <div className="graph-main">
          {commit.refs && commit.refs.length > 0 && (
            <span className="graph-refs">
              {commit.refs.map((refItem, idx) => (
                <RefBadge key={`${refItem.kind}:${refItem.name}:${idx}`} refItem={refItem} />
              ))}
            </span>
          )}
          <span className="graph-subject" title={commit.subject}>
            {commit.subject || '件名なし'}
          </span>
        </div>

        <div className="graph-meta">
          <span className="graph-author" title={commit.author}>{commit.author}</span>
          <span className="graph-date">{formatCommitDate(commit.date)}</span>
          <code className="graph-sha">{shortSha(commit.revision)}</code>
          <button
            type="button"
            className="ghost-btn graph-diff-btn"
            title="このコミットの差分を開く"
            onClick={event => {
              event.stopPropagation();
              onOpenCommitDiff(commit.revision);
            }}
          >
            差分
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="git-graph-view">
      <div className="git-graph-toolbar">
        <div className="git-graph-toolbar-left">
          <select
            aria-label="グラフの対象ブランチ・タグ"
            className="git-graph-ref-select"
            value={historyRef}
            disabled={!refs.length}
            onChange={e => onHistoryRefChange(e.target.value)}
          >
            <option value="">すべてのブランチ・タグ</option>
            {refGroups.map(([kind, label]) => {
              const group = refs.filter(r => r.kind === kind);
              if (!group.length) return null;
              return (
                <optgroup key={kind} label={label}>
                  {group.map(ref => (
                    <option key={ref.id} value={ref.id}>
                      {ref.name}{ref.current ? ' (現在)' : ''}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
          <input
            type="search"
            className="git-graph-search"
            placeholder="件名・ブランチ・作成者・SHA でハイライト…"
            aria-label="コミットグラフを検索"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
          {trimmedQuery && (
            <span className="git-graph-match-count">
              {matchCount} / {commits.length}件
            </span>
          )}
        </div>
        <span className="git-graph-hint">クリックで左の変更ファイル表示 · ダブルクリックで差分へ移動</span>
      </div>

      {!commits.length ? (
        <div className="stream-placeholder">
          <h2>{loadingHistory ? 'コミットグラフを読み込み中…' : '表示できるコミットがありません'}</h2>
        </div>
      ) : (
        <div className="git-graph-card">
          <div className="git-graph-list" role="listbox" aria-label="Git コミットグラフ">
            {graph.rows.map(renderRow)}
          </div>
          {moreHistory && (
            <div className="git-graph-footer">
              <button
                type="button"
                className="ghost-btn"
                disabled={loadingHistory}
                onClick={onLoadMoreHistory}
              >
                {loadingHistory ? '読み込み中…' : 'さらに表示'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
