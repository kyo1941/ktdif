import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { Change, Comparison, DiffLayout, ReviewMode } from '../api';
import type { ReviewThread } from '../lib/comments';
import type { SymbolSelectHandler } from './CodeSource';
import { FileCard } from './FileCard';
import type { DiffCacheEntry } from './FileCard';
import type { CommentActions } from './InlineCommentThread';

interface DiffStreamProps {
  mainPaneRef: RefObject<HTMLElement | null>;
  scopeKey: string;
  mode: ReviewMode;
  comparison: Comparison | null;
  files: Change[];
  layout: DiffLayout;
  collapsedFiles: Set<number>;
  viewedFiles: Set<string>;
  diffCache: Record<number, DiffCacheEntry>;
  threadsByFile: Record<string, ReviewThread[]>;
  commentActions: CommentActions;
  onEnsureDiff: (index: number) => void;
  onActiveFileChange: (index: number) => void;
  onToggleCollapse: (index: number) => void;
  onToggleViewed: (index: number, filePath: string, checked: boolean) => void;
  onSymbolClick: SymbolSelectHandler;
  registerCardNode: (index: number, node: HTMLElement | null) => void;
}

export function DiffStream({
  mainPaneRef,
  scopeKey,
  mode,
  comparison,
  files,
  layout,
  collapsedFiles,
  viewedFiles,
  diffCache,
  threadsByFile,
  commentActions,
  onEnsureDiff,
  onActiveFileChange,
  onToggleCollapse,
  onToggleViewed,
  onSymbolClick,
  registerCardNode,
}: DiffStreamProps) {
  const localNodesRef = useRef<Map<number, HTMLElement>>(new Map());
  const collapsedRef = useRef(collapsedFiles);
  collapsedRef.current = collapsedFiles;
  const ensureDiffRef = useRef(onEnsureDiff);
  ensureDiffRef.current = onEnsureDiff;
  const activeChangeRef = useRef(onActiveFileChange);
  activeChangeRef.current = onActiveFileChange;

  const registerCard = useCallback((index: number, node: HTMLElement | null) => {
    if (node) localNodesRef.current.set(index, node);
    else localNodesRef.current.delete(index);
    registerCardNode(index, node);
  }, [registerCardNode]);

  useEffect(() => {
    const root = mainPaneRef.current;
    if (!root || !files.length) return;

    const loadObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const idx = Number((entry.target as HTMLElement).dataset.fileIndex);
        if (!collapsedRef.current.has(idx)) ensureDiffRef.current(idx);
      }
    }, { root, rootMargin: '600px 0px' });

    const spyObserver = new IntersectionObserver(entries => {
      const visible = entries
        .filter(e => e.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      if (visible.length) {
        activeChangeRef.current(Number((visible[0].target as HTMLElement).dataset.fileIndex));
      }
    }, { root, rootMargin: '-48px 0px -65% 0px' });

    for (const node of localNodesRef.current.values()) {
      loadObserver.observe(node);
      spyObserver.observe(node);
    }

    for (let i = 0; i < Math.min(8, files.length); i++) {
      if (!collapsedRef.current.has(i)) ensureDiffRef.current(i);
    }

    return () => {
      loadObserver.disconnect();
      spyObserver.disconnect();
    };
  }, [files.length, mainPaneRef, scopeKey]);

  if (!files.length) {
    return (
      <div className="diff-stream">
        <div className="stream-placeholder">
          {mode === 'pr' && comparison ? (
            <>
              <h2>比較する差分がありません</h2>
              <p>
                選択中の base と compare は同じ内容か、compare に新しい変更がありません。
                別のブランチを選ぶか「コミット」モードで履歴を閲覧できます。
              </p>
            </>
          ) : (
            <h2>変更ファイルがありません</h2>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="diff-stream">
      {files.map((file, index) => {
        const filePath = file.after ?? file.before ?? '';
        return (
          <FileCard
            key={`${scopeKey}:${index}`}
            file={file}
            index={index}
            layout={layout}
            mainPaneRef={mainPaneRef}
            collapsed={collapsedFiles.has(index)}
            viewed={viewedFiles.has(filePath)}
            diffEntry={diffCache[index]}
            threads={threadsByFile[filePath] ?? []}
            commentActions={commentActions}
            registerCard={registerCard}
            onToggleCollapse={onToggleCollapse}
            onToggleViewed={onToggleViewed}
            onRetryDiff={onEnsureDiff}
            onSymbolClick={onSymbolClick}
          />
        );
      })}
    </div>
  );
}
