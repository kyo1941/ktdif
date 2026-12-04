import { useMemo } from 'react';
import type { CommitDecoration, CommitEntry } from '../api';
import { findNewCommitBoundary, shortSha } from '../lib/diff';
import { buildGitGraph } from '../lib/gitGraph';
import type { GitGraphRow, GraphSegment } from '../lib/gitGraph';

interface GitGraphViewProps {
  commits: CommitEntry[];
  selectedRevisions: ReadonlySet<string>;
  newRevisions?: ReadonlySet<string>;
  onSelectCommit: (revision: string, extendRange?: boolean) => void;
}

const ROW_HEIGHT = 44;
const MID_Y = ROW_HEIGHT / 2;
const LANE_WIDTH = 12;
const PAD_LEFT = 10;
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
        strokeWidth={1.8}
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
      strokeWidth={1.8}
      strokeLinecap="butt"
    />
  );
}

function RefBadge({ refItem }: { refItem: CommitDecoration }) {
  const classes = [
    'graph-ref-badge',
    `kind-${refItem.kind}`,
    refItem.head ? 'is-head' : '',
  ].filter(Boolean).join(' ');
  return (
    <span className={classes}>
      {refItem.head && refItem.kind === 'local' && <span className="graph-head-dot" aria-hidden="true" />}
      {refItem.name}
    </span>
  );
}

function buildRowTooltip(commit: CommitEntry): string {
  const lines = [commit.subject || '件名なし'];
  if (commit.refs?.length) {
    lines.push(commit.refs.map(r => (r.head && r.kind === 'local' ? `HEAD → ${r.name}` : r.name)).join(', '));
  }
  lines.push(`${shortSha(commit.revision)} · ${commit.date.slice(0, 10)} · ${commit.author}`);
  return lines.join('\n');
}

export function GitGraphView({ commits, selectedRevisions, newRevisions, onSelectCommit }: GitGraphViewProps) {
  const graph = useMemo(() => buildGitGraph(commits), [commits]);
  const svgWidth = Math.max(22, PAD_LEFT + Math.max(1, graph.laneCount) * LANE_WIDTH + 4);
  const newBoundary = useMemo(
    () => (newRevisions ? findNewCommitBoundary(commits, newRevisions) : -1),
    [commits, newRevisions],
  );
  const isRangeSelection = selectedRevisions.size > 1;

  const renderRow = (row: GitGraphRow, rowIdx: number) => {
    const { commit } = row;
    const selected = selectedRevisions.has(commit.revision);
    const isNew = Boolean(newRevisions?.has(commit.revision));
    const isAfterBoundary = rowIdx === newBoundary;
    const cx = laneX(row.lane);
    const dotColor = laneColor(row.colorIndex);

    return (
      <button
        key={commit.revision}
        type="button"
        className={`graph-row${selected ? ' selected' : ''}${selected && isRangeSelection ? ' in-range' : ''}${isNew ? ' is-new' : ''}${isAfterBoundary ? ' after-new-boundary' : ''}`}
        aria-current={selected ? 'true' : 'false'}
        title={`${buildRowTooltip(commit)}\nShift+クリックで複数コミットの区間を比較`}
        onMouseDown={event => {
          if (event.shiftKey) event.preventDefault();
        }}
        onClick={event => onSelectCommit(commit.revision, event.shiftKey || event.metaKey || event.ctrlKey)}
      >
        {isAfterBoundary && (
          <span className="graph-new-boundary-pill" aria-hidden="true">新規</span>
        )}
        <span className="graph-lanes" style={{ width: `${svgWidth}px` }} aria-hidden="true">
          <svg width={svgWidth} height={ROW_HEIGHT} viewBox={`0 0 ${svgWidth} ${ROW_HEIGHT}`}>
            {row.upperSegments.map((seg, idx) => renderSegment(seg, 'upper', `u-${idx}`))}
            {row.lowerSegments.map((seg, idx) => renderSegment(seg, 'lower', `l-${idx}`))}
            {selected && (
              <circle
                cx={cx}
                cy={MID_Y}
                r={6.5}
                fill="none"
                stroke={dotColor}
                strokeOpacity={0.35}
                strokeWidth={2}
              />
            )}
            {row.isMerge ? (
              <circle
                cx={cx}
                cy={MID_Y}
                r={4}
                fill="var(--bg-subtle)"
                stroke={dotColor}
                strokeWidth={2}
              />
            ) : (
              <circle
                cx={cx}
                cy={MID_Y}
                r={3.5}
                fill={dotColor}
                stroke="var(--bg-subtle)"
                strokeWidth={1.2}
              />
            )}
          </svg>
        </span>

        <span className="graph-body">
          <span className="graph-subject">{commit.subject || '件名なし'}</span>
          <span className="graph-sub">
            {isNew && <span className="commit-new-pill">新規</span>}
            {commit.refs && commit.refs.length > 0 && (
              <span className="graph-refs">
                {commit.refs.map((refItem, idx) => (
                  <RefBadge key={`${refItem.kind}:${refItem.name}:${idx}`} refItem={refItem} />
                ))}
              </span>
            )}
            <code className="graph-sha">{shortSha(commit.revision)}</code>
            <span className="graph-date">{commit.date.slice(5, 10)}</span>
          </span>
        </span>
      </button>
    );
  };

  return (
    <div className="sidebar-git-graph" role="list" aria-label="Git コミットグラフ">
      {graph.rows.map((row, idx) => renderRow(row, idx))}
    </div>
  );
}
