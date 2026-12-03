import type { HTMLAttributes, RefObject } from 'react';
import type { Change, CommitDetail, CommitEntry, GitRef, ReviewMode } from '../api';
import { shortSha } from '../lib/diff';
import { FileTree } from './FileTree';
import { SidebarIcon } from './Icons';

interface SidebarProps {
  sidebarRef: RefObject<HTMLElement | null>;
  mode: ReviewMode;
  refs: GitRef[];
  historyRef: string;
  history: CommitEntry[];
  moreHistory: boolean;
  loadingHistory: boolean;
  selectedCommit: CommitDetail | null;
  historyHeight: number;
  draggingHistory: boolean;
  historyDividerProps: HTMLAttributes<HTMLDivElement>;
  files: Change[];
  activeFileIndex: number | null;
  viewedFiles: Set<string>;
  openCommentCounts: Record<string, number>;
  fileFilter: string;
  onToggleSidebar: () => void;
  onHistoryRefChange: (ref: string) => void;
  onSelectCommit: (revision: string) => void;
  onLoadMoreHistory: () => void;
  onFileFilterChange: (value: string) => void;
  onSelectFile: (index: number) => void;
}

export function Sidebar({
  sidebarRef,
  mode,
  refs,
  historyRef,
  history,
  moreHistory,
  loadingHistory,
  selectedCommit,
  historyHeight,
  draggingHistory,
  historyDividerProps,
  files,
  activeFileIndex,
  viewedFiles,
  openCommentCounts,
  fileFilter,
  onToggleSidebar,
  onHistoryRefChange,
  onSelectCommit,
  onLoadMoreHistory,
  onFileFilterChange,
  onSelectFile,
}: SidebarProps) {
  const entries = selectedCommit && !history.some(entry => entry.revision === selectedCommit.revision)
    ? [selectedCommit, ...history]
    : history;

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
            <div className="panel-header">
              <h2>コミット履歴</h2>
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
            <div className="scroll-list">
              {entries.map(entry => (
                <button
                  key={entry.revision}
                  type="button"
                  className="list-button"
                  title={entry.subject}
                  aria-current={entry.revision === selectedCommit?.revision ? 'true' : 'false'}
                  onClick={() => onSelectCommit(entry.revision)}
                >
                  <span className="entry-subject">{entry.subject || '件名なし'}</span>
                  <span className="entry-meta">
                    <code>{shortSha(entry.revision)}</code>
                    <span>{entry.date.slice(0, 10)}</span>
                    <span>{entry.author}</span>
                  </span>
                </button>
              ))}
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

      <section className="files panel">
        <div className="panel-header">
          <div className="panel-header-title">
            <button
              type="button"
              className="icon-btn sidebar-toggle"
              title="左サイドバーを閉じる (⌘B)"
              aria-label="左サイドバーを閉じる (⌘B)"
              aria-expanded={true}
              onClick={onToggleSidebar}
            >
              <SidebarIcon />
            </button>
            <h2>変更ファイル</h2>
          </div>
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
    </aside>
  );
}
