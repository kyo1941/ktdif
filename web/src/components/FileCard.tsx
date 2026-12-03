import { memo, useState } from 'react';
import type { Change, DiffHunk, DiffLayout, DiffLine, FileDiff } from '../api';
import { inlineDiffRanges, shortSha } from '../lib/diff';
import { CodeSource } from './CodeSource';
import type { SymbolSelectHandler } from './CodeSource';
import { Diffstat } from './Diffstat';
import { ChevronIcon } from './Icons';

export interface DiffCacheEntry {
  status: 'loading' | 'loaded' | 'error';
  data?: FileDiff;
  error?: string;
}

interface FileCardProps {
  file: Change;
  index: number;
  layout: DiffLayout;
  collapsed: boolean;
  viewed: boolean;
  diffEntry: DiffCacheEntry | undefined;
  registerCard: (index: number, node: HTMLElement | null) => void;
  onToggleCollapse: (index: number) => void;
  onToggleViewed: (index: number, filePath: string, checked: boolean) => void;
  onRetryDiff: (index: number) => void;
  onSymbolClick: SymbolSelectHandler;
}

function PathLabel({ file }: { file: Change }) {
  const format = (path: string) => {
    const slash = path.lastIndexOf('/');
    if (slash >= 0) {
      return (
        <>
          <span className="dir-part">{path.slice(0, slash + 1)}</span>
          <span className="name-part">{path.slice(slash + 1)}</span>
        </>
      );
    }
    return <span className="name-part">{path}</span>;
  };
  if (file.before && file.after && file.before !== file.after) {
    return (
      <span className="file-card-path" title={`${file.before} → ${file.after}`}>
        {format(file.before)}
        <span className="rename-arrow">→</span>
        {format(file.after)}
      </span>
    );
  }
  const path = file.after ?? file.before ?? '';
  return (
    <span className="file-card-path" title={path}>
      {format(path)}
    </span>
  );
}

function SplitDiff({ data, onSymbolClick }: { data: FileDiff; onSymbolClick: SymbolSelectHandler }) {
  const { left, right, hunks } = data;
  return (
    <>
      <div className="diff-versions-bar">
        <div className="diff-version-cell">
          <strong>変更前</strong>
          {left ? <code>{shortSha(left.revision)}</code> : <span>なし</span>}
        </div>
        <div className="diff-version-cell">
          <strong>変更後</strong>
          {right ? <code>{shortSha(right.revision)}</code> : <span>なし</span>}
        </div>
      </div>
      <div className="diff-grid">
        {hunks.map((hunk: DiffHunk, hunkIndex: number) => (
          <div key={hunkIndex} style={{ display: 'contents' }}>
            {hunk.header && <div className="hunk-row">{hunk.header}</div>}
            {hunk.rows.map((row, rowIndex) => {
              const inline = row.left?.kind === 'deletion' && row.right?.kind === 'addition'
                ? inlineDiffRanges(row.left.text, row.right.text)
                : null;
              return (
                <div key={rowIndex} style={{ display: 'contents' }}>
                  <div className={`code-line ${row.left?.kind ?? 'blank'}`}>
                    {row.left && (
                      <>
                        <span className="line-num">{row.left.number}</span>
                        <span className="line-sign">{row.left.kind === 'deletion' ? '−' : ''}</span>
                        <CodeSource
                          text={row.left.text}
                          source={left}
                          lineNumber={row.left.number}
                          range={inline?.left ?? null}
                          markClass={row.left.kind === 'deletion' ? 'word-del' : ''}
                          side="before"
                          onSymbolClick={onSymbolClick}
                        />
                      </>
                    )}
                  </div>
                  <div className={`code-line right-side ${row.right?.kind ?? 'blank'}`}>
                    {row.right && (
                      <>
                        <span className="line-num">{row.right.number}</span>
                        <span className="line-sign">{row.right.kind === 'addition' ? '+' : ''}</span>
                        <CodeSource
                          text={row.right.text}
                          source={right}
                          lineNumber={row.right.number}
                          range={inline?.right ?? null}
                          markClass={row.right.kind === 'addition' ? 'word-add' : ''}
                          side="after"
                          onSymbolClick={onSymbolClick}
                        />
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}

interface UnifiedItem {
  leftNum: number | null;
  rightNum: number | null;
  line: DiffLine;
  side: 'before' | 'after';
  range: [number, number] | null;
}

function buildUnifiedRows(hunk: DiffHunk): UnifiedItem[] {
  const items: UnifiedItem[] = [];
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const flush = () => {
    for (let i = 0; i < removed.length; i++) {
      const paired = removed.length === added.length ? inlineDiffRanges(removed[i].text, added[i].text) : null;
      items.push({ leftNum: removed[i].number, rightNum: null, line: removed[i], side: 'before', range: paired?.left ?? null });
    }
    for (let i = 0; i < added.length; i++) {
      const paired = removed.length === added.length ? inlineDiffRanges(removed[i].text, added[i].text) : null;
      items.push({ leftNum: null, rightNum: added[i].number, line: added[i], side: 'after', range: paired?.right ?? null });
    }
    removed = [];
    added = [];
  };
  for (const row of hunk.rows) {
    if (row.left?.kind === 'context' && row.right?.kind === 'context') {
      flush();
      items.push({ leftNum: row.left.number, rightNum: row.right.number, line: row.right, side: 'after', range: null });
    } else {
      if (row.left) removed.push(row.left);
      if (row.right) added.push(row.right);
    }
  }
  flush();
  return items;
}

function UnifiedDiff({ data, onSymbolClick }: { data: FileDiff; onSymbolClick: SymbolSelectHandler }) {
  const { left, right, hunks } = data;
  return (
    <div className="diff-unified">
      {hunks.map((hunk, hunkIndex) => (
        <div key={hunkIndex}>
          {hunk.header && <div className="hunk-row">{hunk.header}</div>}
          {buildUnifiedRows(hunk).map((item, idx) => (
            <div key={idx} className={`code-line ${item.line.kind}`}>
              <span className="line-num">{item.leftNum ?? ''}</span>
              <span className="line-num">{item.rightNum ?? ''}</span>
              <span className="line-sign">
                {item.line.kind === 'addition' ? '+' : item.line.kind === 'deletion' ? '−' : ''}
              </span>
              <CodeSource
                text={item.line.text}
                source={item.side === 'before' ? left : right}
                lineNumber={item.line.number}
                range={item.range}
                markClass={item.line.kind === 'addition' ? 'word-add' : item.line.kind === 'deletion' ? 'word-del' : ''}
                side={item.side}
                onSymbolClick={onSymbolClick}
              />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export const FileCard = memo(function FileCard({
  file,
  index,
  layout,
  collapsed,
  viewed,
  diffEntry,
  registerCard,
  onToggleCollapse,
  onToggleViewed,
  onRetryDiff,
  onSymbolClick,
}: FileCardProps) {
  const [copied, setCopied] = useState(false);
  const filePath = file.after ?? file.before ?? '';

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(filePath);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      // Clipboard may be unavailable.
    }
  };

  return (
    <article
      ref={node => registerCard(index, node)}
      data-file-index={index}
      className={`file-card${collapsed ? ' collapsed' : ''}${viewed ? ' viewed' : ''}`}
    >
      <header className="file-card-header">
        <div className="file-card-left">
          <button
            type="button"
            className="icon-btn collapse-btn"
            title="折りたたむ / 展開"
            aria-label={`${filePath} を折りたたむ / 展開`}
            onClick={() => onToggleCollapse(index)}
          >
            <ChevronIcon />
          </button>
          <span className={`status-badge ${file.status}`}>{file.status}</span>
          <PathLabel file={file} />
          <button type="button" className="icon-btn copy-path-btn" title="ファイルパスをコピー" onClick={copyPath}>
            {copied ? '済' : 'コピー'}
          </button>
        </div>

        <div className="file-card-right">
          <span className="file-card-stat">
            <Diffstat additions={file.additions} deletions={file.deletions} />
          </span>
          <label className={`viewed-toggle${viewed ? ' checked' : ''}`}>
            <input
              type="checkbox"
              checked={viewed}
              onChange={e => onToggleViewed(index, filePath, e.target.checked)}
            />
            <span>確認済み</span>
          </label>
        </div>
      </header>

      {!collapsed && (
        <div className="file-card-body">
          {!diffEntry && <div className="file-card-state">スクロールで差分を読み込みます…</div>}
          {diffEntry?.status === 'loading' && <div className="file-card-state">差分を読み込み中…</div>}
          {diffEntry?.status === 'error' && (
            <div className="file-card-state">
              <span>{diffEntry.error}</span>
              <button type="button" className="ghost-btn" onClick={() => onRetryDiff(index)}>
                再試行
              </button>
            </div>
          )}
          {diffEntry?.status === 'loaded' && diffEntry.data && (
            diffEntry.data.binary ? (
              <div className="file-card-state">バイナリファイルのため差分を表示できません。</div>
            ) : !diffEntry.data.hunks.length ? (
              <div className="file-card-state">本文の差分はありません（リネームまたは権限のみの変更）。</div>
            ) : layout === 'split' ? (
              <SplitDiff data={diffEntry.data} onSymbolClick={onSymbolClick} />
            ) : (
              <UnifiedDiff data={diffEntry.data} onSymbolClick={onSymbolClick} />
            )
          )}
        </div>
      )}
    </article>
  );
});
