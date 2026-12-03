import { useMemo, useState } from 'react';
import type { Change } from '../api';
import { buildFileTree } from '../lib/diff';
import type { FileTreeNode } from '../lib/diff';
import { ChevronIcon } from './Icons';

interface FileTreeProps {
  files: Change[];
  activeFileIndex: number | null;
  viewedFiles: Set<string>;
  openCommentCounts: Record<string, number>;
  filter: string;
  onSelectFile: (index: number) => void;
}

export function FileTree({ files, activeFileIndex, viewedFiles, openCommentCounts, filter, onSelectFile }: FileTreeProps) {
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());

  const tree = useMemo(() => {
    const query = filter.trim().toLowerCase();
    const filtered = files
      .map((file, index) => ({ ...file, originalIndex: index }))
      .filter(file => {
        if (!query) return true;
        return ((file.after ?? '') + ' ' + (file.before ?? '')).toLowerCase().includes(query);
      });
    return buildFileTree(filtered);
  }, [files, filter]);

  const toggleDir = (path: string) => {
    setCollapsedDirs(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  if (!tree.length) {
    return (
      <p className="folder-status">
        {files.length ? '一致するファイルがありません。' : '変更ファイルはありません。'}
      </p>
    );
  }

  const renderNodes = (nodes: FileTreeNode[], depth: number) =>
    nodes.map(node => {
      if (node.kind === 'dir') {
        const collapsed = collapsedDirs.has(node.path);
        return (
          <div key={'dir:' + node.path}>
            <button
              type="button"
              className="tree-dir-row"
              style={{ paddingLeft: 6 + depth * 12 }}
              aria-expanded={!collapsed}
              title={node.path}
              onClick={() => toggleDir(node.path)}
            >
              <ChevronIcon />
              <span className="tree-dir-name">{node.name}</span>
            </button>
            {!collapsed && renderNodes(node.children, depth + 1)}
          </div>
        );
      }

      const filePath = node.after ?? node.before ?? '';
      const viewed = viewedFiles.has(filePath);
      const commentCount = openCommentCounts[filePath] ?? 0;
      const isActive = activeFileIndex === node.originalIndex;
      const title = node.before && node.after && node.before !== node.after
        ? `${node.before} → ${node.after}`
        : filePath;

      return (
        <button
          key={'file:' + node.originalIndex}
          type="button"
          className={`tree-file-row${isActive ? ' active' : ''}${viewed ? ' viewed' : ''}`}
          style={{ paddingLeft: 10 + depth * 12 }}
          title={title}
          onClick={() => onSelectFile(node.originalIndex)}
        >
          <span className={`status-badge ${node.status}`}>{node.status}</span>
          <span className="tree-file-name">{node.name}</span>
          {commentCount > 0 && (
            <span className="tree-comment-count" title={`Open コメント ${commentCount} 件`}>
              {commentCount}
            </span>
          )}
          {viewed && <span className="tree-file-check">✓</span>}
        </button>
      );
    });

  return <div className="file-tree-inner">{renderNodes(tree, 0)}</div>;
}
