import { Fragment, useMemo, useState } from 'react';
import type { HTMLAttributes, RefObject } from 'react';
import type {
  Change,
  CommitDetail,
  CommitEntry,
  CommitRange,
  DiagramKind,
  DiagramResult,
  DiagramSide,
  GitRef,
  PrTab,
  ReviewMode,
} from '../api';
import { findNewCommitBoundary, shortSha } from '../lib/diff';
import type { DiagramInspectTarget } from './DiagramView';
import { FileTree } from './FileTree';
import { GitGraphView } from './GitGraphView';

interface SidebarProps {
  sidebarRef: RefObject<HTMLElement | null>;
  mode: ReviewMode;
  activeTab: PrTab;
  refs: GitRef[];
  historyRef: string;
  history: CommitEntry[];
  newHistoryRevisions: ReadonlySet<string>;
  moreHistory: boolean;
  loadingHistory: boolean;
  selectedCommit: CommitDetail | null;
  selectedCommitRange: CommitRange | null;
  historyHeight: number;
  draggingHistory: boolean;
  historyDividerProps: HTMLAttributes<HTMLDivElement>;
  files: Change[];
  activeFileIndex: number | null;
  viewedFiles: Set<string>;
  openCommentCounts: Record<string, number>;
  fileFilter: string;
  diagramKind: DiagramKind;
  diagramSide: DiagramSide;
  canSelectBeforeDiagram: boolean;
  canSelectAfterDiagram: boolean;
  diagram: DiagramResult | null;
  selectedSequenceEntryId: string | null;
  focusedDiagramNodeId: string | null;
  onHistoryRefChange: (ref: string) => void;
  onSelectCommit: (revision: string, extendRange?: boolean) => void;
  onLoadMoreHistory: () => void;
  onFileFilterChange: (value: string) => void;
  onSelectFile: (index: number) => void;
  onDiagramKindChange: (kind: DiagramKind) => void;
  onDiagramSideChange: (side: DiagramSide) => void;
  onSelectSequenceEntry: (entryId: string) => void;
  onFocusDiagramNode: (nodeId: string, inspect: DiagramInspectTarget) => void;
}

export function Sidebar({
  sidebarRef,
  mode,
  activeTab,
  refs,
  historyRef,
  history,
  newHistoryRevisions,
  moreHistory,
  loadingHistory,
  selectedCommit,
  selectedCommitRange,
  historyHeight,
  draggingHistory,
  historyDividerProps,
  files,
  activeFileIndex,
  viewedFiles,
  openCommentCounts,
  fileFilter,
  diagramKind,
  diagramSide,
  canSelectBeforeDiagram,
  canSelectAfterDiagram,
  diagram,
  selectedSequenceEntryId,
  focusedDiagramNodeId,
  onHistoryRefChange,
  onSelectCommit,
  onLoadMoreHistory,
  onFileFilterChange,
  onSelectFile,
  onDiagramKindChange,
  onDiagramSideChange,
  onSelectSequenceEntry,
  onFocusDiagramNode,
}: SidebarProps) {
  const [historyTab, setHistoryTab] = useState<'list' | 'graph'>('list');
  const [diagramFilter, setDiagramFilter] = useState('');

  const entries = useMemo(() => {
    const missing: CommitEntry[] = [];
    if (selectedCommit && !history.some(entry => entry.revision === selectedCommit.revision)) {
      missing.push(selectedCommit);
    }
    if (selectedCommitRange) {
      if (!history.some(entry => entry.revision === selectedCommitRange.to.revision)) {
        missing.push(selectedCommitRange.to);
      }
      if (
        selectedCommitRange.from.revision !== selectedCommitRange.to.revision &&
        !history.some(entry => entry.revision === selectedCommitRange.from.revision)
      ) {
        missing.push(selectedCommitRange.from);
      }
    }
    return missing.length ? [...missing, ...history] : history;
  }, [history, selectedCommit, selectedCommitRange]);

  const selectedRevisions = useMemo(() => {
    const set = new Set<string>();
    if (selectedCommitRange) {
      set.add(selectedCommitRange.from.revision);
      set.add(selectedCommitRange.to.revision);
      for (const item of selectedCommitRange.commits) {
        set.add(item.revision);
      }
      if (selectedCommitRange.moreCommits) {
        const fromIdx = entries.findIndex(e => e.revision === selectedCommitRange.from.revision);
        const toIdx = entries.findIndex(e => e.revision === selectedCommitRange.to.revision);
        if (fromIdx >= 0 && toIdx >= 0) {
          const [start, end] = fromIdx < toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx];
          for (let i = start; i <= end; i++) set.add(entries[i].revision);
        }
      }
    } else if (selectedCommit) {
      set.add(selectedCommit.revision);
    }
    return set;
  }, [entries, selectedCommit, selectedCommitRange]);

  const newBoundary = findNewCommitBoundary(entries, newHistoryRevisions);

  const refGroups: Array<['local' | 'remote' | 'tag', string]> = [
    ['local', 'ローカルブランチ'],
    ['remote', 'リモートブランチ'],
    ['tag', 'タグ'],
  ];

  return (
    <aside
      ref={sidebarRef}
      className="sidebar"
      aria-label="ナビゲーション"
      style={{ '--history-height': `${historyHeight}%` } as React.CSSProperties}
    >
      {mode === 'commit' && (
        <>
          <section className="history panel">
            <div className="panel-header history-panel-header">
              <div className="segmented small sidebar-history-tabs" role="tablist" aria-label="コミット表示切替">
                <button
                  type="button"
                  role="tab"
                  aria-selected={historyTab === 'list'}
                  className={`segmented-btn${historyTab === 'list' ? ' active' : ''}`}
                  onClick={() => setHistoryTab('list')}
                >
                  履歴
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={historyTab === 'graph'}
                  className={`segmented-btn${historyTab === 'graph' ? ' active' : ''}`}
                  onClick={() => setHistoryTab('graph')}
                >
                  グラフ
                </button>
              </div>
              <span className="history-header-counts">
                {selectedCommitRange && (
                  <span className="count-pill range-selection-pill" title="Shift+クリックで区間を変更できます">
                    {selectedCommitRange.direct
                      ? '2点比較'
                      : `${selectedCommitRange.commits.length}${selectedCommitRange.moreCommits ? '+' : ''}件選択`}
                  </span>
                )}
                <span className="count-pill">{entries.length}{moreHistory ? '+' : ''}</span>
              </span>
            </div>
            <div className="ref-filter">
              <label className="sr-only" htmlFor="ref-filter">ブランチ・タグで絞り込む</label>
              <select
                id="ref-filter"
                value={historyRef}
                disabled={!refs.length}
                onChange={e => onHistoryRefChange(e.target.value)}
              >
                <option value="">すべての履歴</option>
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
            </div>
            <div className="history-range-hint">
              {selectedCommitRange
                ? 'Shift+クリックで区間を変更 · 通常クリックで単一表示'
                : 'Shift+クリックで複数コミットを区間比較'}
            </div>
            <div className="scroll-list">
              {historyTab === 'list' ? (
                <div className="history-list-inner">
                  {entries.map((entry, idx) => {
                    const isNew = newHistoryRevisions.has(entry.revision);
                    const isSelected = selectedRevisions.has(entry.revision);
                    const prevSelected = idx > 0 && selectedRevisions.has(entries[idx - 1].revision);
                    const nextSelected = idx < entries.length - 1 && selectedRevisions.has(entries[idx + 1].revision);
                    const rangeClass = isSelected && selectedCommitRange
                      ? [
                        'in-range',
                        prevSelected ? 'range-connect-top' : '',
                        nextSelected ? 'range-connect-bottom' : '',
                      ].filter(Boolean).join(' ')
                      : '';
                    return (
                      <Fragment key={entry.revision}>
                        {idx === newBoundary && (
                          <div className="new-commits-divider compact" role="separator" aria-label="ここまで新規コミット">
                            <span>新規</span>
                          </div>
                        )}
                        <button
                          type="button"
                          className={`list-button${isNew ? ' is-new' : ''}${rangeClass ? ` ${rangeClass}` : ''}`}
                          title={`${entry.subject}\nShift+クリックで複数コミットの区間を比較`}
                          aria-current={isSelected ? 'true' : 'false'}
                          onMouseDown={event => {
                            if (event.shiftKey) event.preventDefault();
                          }}
                          onClick={event => onSelectCommit(entry.revision, event.shiftKey || event.metaKey || event.ctrlKey)}
                        >
                          <span className="entry-subject">{entry.subject || '件名なし'}</span>
                          <span className="entry-meta">
                            {isNew && <span className="commit-new-pill">新規</span>}
                            <code>{shortSha(entry.revision)}</code>
                            <span>{entry.date.slice(0, 10)}</span>
                            <span>{entry.author}</span>
                          </span>
                        </button>
                      </Fragment>
                    );
                  })}
                </div>
              ) : (
                <GitGraphView
                  commits={entries}
                  selectedRevisions={selectedRevisions}
                  newRevisions={newHistoryRevisions}
                  onSelectCommit={onSelectCommit}
                />
              )}
            </div>
            {moreHistory && (
              <button
                type="button"
                className="more-btn"
                disabled={loadingHistory}
                onClick={onLoadMoreHistory}
              >
                さらに表示
              </button>
            )}
          </section>

          <div
            className={`resize-divider horizontal${draggingHistory ? ' resizing' : ''}`}
            role="separator"
            tabIndex={0}
            aria-label="コミットと変更ファイルの高さ"
            aria-orientation="horizontal"
            aria-valuemin={20}
            aria-valuemax={80}
            aria-valuenow={historyHeight}
            {...historyDividerProps}
          />
        </>
      )}

      {activeTab === 'diagram' ? (
        <section className="files panel diagram-sidebar-panel">
          <div className="panel-header">
            <h2>図の種類</h2>
          </div>
          <div className="diagram-sidebar-section">
            <div className="diagram-kind-list" role="radiogroup" aria-label="図の種類">
              {([
                ['class', 'クラス図', '継承・実装・型依存'],
                ['callGraph', 'コールグラフ', '変更関数の呼出元・呼出先'],
                ['sequence', 'シーケンス図', '関数起点の静的呼出順'],
              ] as const).map(([kind, title, desc]) => (
                <button
                  key={kind}
                  type="button"
                  role="radio"
                  aria-checked={diagramKind === kind}
                  className={`diagram-kind-btn${diagramKind === kind ? ' active' : ''}`}
                  onClick={() => onDiagramKindChange(kind)}
                >
                  <span className="diagram-kind-title">{title}</span>
                  <span className="diagram-kind-desc">{desc}</span>
                </button>
              ))}
            </div>

            <div className="diagram-side-switch">
              <span className="diagram-section-label">対象リビジョン</span>
              <div className="segmented small" role="tablist" aria-label="図の対象リビジョン">
                <button
                  type="button"
                  role="tab"
                  aria-selected={diagramSide === 'after'}
                  className={`segmented-btn${diagramSide === 'after' ? ' active' : ''}`}
                  disabled={!canSelectAfterDiagram}
                  onClick={() => onDiagramSideChange('after')}
                >
                  変更後
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={diagramSide === 'before'}
                  className={`segmented-btn${diagramSide === 'before' ? ' active' : ''}`}
                  disabled={!canSelectBeforeDiagram}
                  onClick={() => onDiagramSideChange('before')}
                >
                  変更前
                </button>
              </div>
            </div>

            <div className="diagram-legend" aria-label="凡例">
              <span className="legend-chip status-added">追加</span>
              <span className="legend-chip status-modified">変更</span>
              {diagramSide === 'before' && <span className="legend-chip status-deleted">削除</span>}
              <span className="legend-chip status-context">関連</span>
            </div>
          </div>

          <div className="panel-header diagram-list-header">
            <h2>{diagramKind === 'sequence' ? '起点関数' : '図の要素'}</h2>
            <span className="count-pill">
              {diagram?.kind === 'sequence'
                ? diagram.entries.length
                : diagram
                  ? diagram.nodes.length
                  : 0}
            </span>
          </div>

          <div className="file-filter-wrap">
            <input
              type="search"
              placeholder={diagramKind === 'sequence' ? '関数を絞り込む…' : 'ノードを絞り込む…'}
              aria-label="図の要素を絞り込む"
              value={diagramFilter}
              onChange={e => setDiagramFilter(e.target.value)}
            />
          </div>

          <div className="scroll-list diagram-element-list">
            {diagram?.kind === 'sequence' ? (
              diagram.entries
                .filter(entry => {
                  const q = diagramFilter.trim().toLowerCase();
                  return !q || entry.name.toLowerCase().includes(q) || entry.container.toLowerCase().includes(q);
                })
                .map(entry => {
                  const active = (selectedSequenceEntryId ?? diagram.selectedEntryId) === entry.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className={`list-button diagram-element-item${active ? ' active' : ''}`}
                      aria-current={active ? 'true' : 'false'}
                      title={`${entry.path}:${entry.line + 1}`}
                      onClick={() => onSelectSequenceEntry(entry.id)}
                    >
                      <span className="diagram-el-row">
                        <span className={`diagram-status-dot status-${entry.status}`} />
                        <span className="entry-subject">{entry.name}()</span>
                      </span>
                      <span className="entry-meta">
                        <span>{entry.container}</span>
                      </span>
                    </button>
                  );
                })
            ) : diagram?.kind === 'class' ? (
              diagram.nodes
                .filter(node => {
                  const q = diagramFilter.trim().toLowerCase();
                  return !q || node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q);
                })
                .map(node => (
                  <button
                    key={node.id}
                    type="button"
                    className={`list-button diagram-element-item${focusedDiagramNodeId === node.id ? ' active' : ''}`}
                    aria-current={focusedDiagramNodeId === node.id ? 'true' : 'false'}
                    title={node.path}
                    onClick={() => onFocusDiagramNode(node.id, {
                      source: { revision: diagram.revision, path: node.path },
                      position: { line: node.line, character: node.character },
                      side: diagram.side,
                      symbol: node.name,
                    })}
                  >
                    <span className="diagram-el-row">
                      <span className={`diagram-status-dot status-${node.status}`} />
                      <span className="entry-subject">{node.name}</span>
                    </span>
                    <span className="entry-meta">
                      <span>{node.stereotype}</span>
                    </span>
                  </button>
                ))
            ) : diagram?.kind === 'callGraph' ? (
              diagram.nodes
                .filter(node => {
                  const q = diagramFilter.trim().toLowerCase();
                  return !q || node.name.toLowerCase().includes(q) || node.container.toLowerCase().includes(q);
                })
                .map(node => (
                  <button
                    key={node.id}
                    type="button"
                    className={`list-button diagram-element-item${focusedDiagramNodeId === node.id ? ' active' : ''}`}
                    aria-current={focusedDiagramNodeId === node.id ? 'true' : 'false'}
                    title={`${node.path}:${node.line + 1}`}
                    onClick={() => onFocusDiagramNode(node.id, {
                      source: { revision: diagram.revision, path: node.path },
                      position: { line: node.line, character: node.character },
                      side: diagram.side,
                      symbol: node.name,
                    })}
                  >
                    <span className="diagram-el-row">
                      <span className={`diagram-status-dot status-${node.status}`} />
                      <span className="entry-subject">{node.name}()</span>
                    </span>
                    <span className="entry-meta">
                      <span>{node.container}</span>
                    </span>
                  </button>
                ))
            ) : null}
          </div>
        </section>
      ) : (
        <section className="files panel">
          <div className="panel-header">
            <h2>変更ファイル</h2>
            <span className="count-pill">{files.length}</span>
          </div>
          <div className="file-filter-wrap">
            <input
              type="search"
              placeholder="ファイルを絞り込む…"
              aria-label="ファイルを絞り込む"
              value={fileFilter}
              onChange={e => onFileFilterChange(e.target.value)}
            />
          </div>
          <div className="scroll-list file-tree" role="tree" aria-label="変更ファイルツリー">
            <FileTree
              files={files}
              activeFileIndex={activeFileIndex}
              viewedFiles={viewedFiles}
              openCommentCounts={openCommentCounts}
              filter={fileFilter}
              onSelectFile={onSelectFile}
            />
          </div>
        </section>
      )}
    </aside>
  );
}
