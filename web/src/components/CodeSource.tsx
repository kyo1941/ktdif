import { createContext, memo, useContext } from 'react';
import type { ReactNode } from 'react';
import type { NavigateMode, SourcePosition, SourceRevision } from '../api';
import { kotlinPath, tokenizeKotlinLine } from '../lib/diff';

export interface SymbolMeta {
  side: 'before' | 'after' | '';
  symbol: string;
}

export type SymbolSelectHandler = (
  source: SourceRevision,
  position: SourcePosition,
  meta: SymbolMeta,
  mode?: NavigateMode,
) => void;

export interface SymbolContextMenuRequest {
  x: number;
  y: number;
  source: SourceRevision;
  position: SourcePosition;
  meta: SymbolMeta;
}

export const SymbolContextMenuContext = createContext<((req: SymbolContextMenuRequest) => void) | null>(null);

interface CodeSourceProps {
  text: string;
  source: SourceRevision | null;
  lineNumber: number;
  range?: [number, number] | null;
  markClass?: string;
  side?: 'before' | 'after' | '';
  onSymbolClick?: SymbolSelectHandler;
}

function renderWithMark(
  text: string,
  start: number,
  range: [number, number] | null | undefined,
  markClass: string,
): ReactNode {
  if (!text || !range) return text;
  const [from, to] = range;
  const end = start + text.length;
  if (end <= from || start >= to) return text;
  const localStart = Math.max(0, from - start);
  const localEnd = Math.min(text.length, to - start);
  return (
    <>
      {localStart > 0 ? text.slice(0, localStart) : null}
      <mark className={markClass}>{text.slice(localStart, localEnd)}</mark>
      {localEnd < text.length ? text.slice(localEnd) : null}
    </>
  );
}

export const CodeSource = memo(function CodeSource({
  text,
  source,
  lineNumber,
  range = null,
  markClass = '',
  side = '',
  onSymbolClick,
}: CodeSourceProps) {
  const openContextMenu = useContext(SymbolContextMenuContext);
  const isKotlin = kotlinPath(source?.path);
  const tokens = tokenizeKotlinLine(text, isKotlin);

  return (
    <code className="line-code">
      {tokens.map((token, idx) => {
        const content = renderWithMark(token.text, token.start, range, markClass);
        if (token.kind === 'plain') return <span key={idx}>{content}</span>;
        if (token.kind === 'comment') return <span key={idx} className="tok-comment">{content}</span>;
        if (token.kind === 'literal') return <span key={idx} className="tok-literal">{content}</span>;
        if (token.kind === 'annotation') return <span key={idx} className="tok-annotation">{content}</span>;
        if (token.kind === 'number') return <span key={idx} className="tok-number">{content}</span>;
        if (token.kind === 'keyword') return <span key={idx} className="tok-keyword">{content}</span>;

        const position: SourcePosition = { line: lineNumber - 1, character: token.start };
        const meta: SymbolMeta = { side, symbol: token.text };
        return (
          <span
            key={idx}
            className={token.kind === 'type' ? 'symbol tok-type' : 'symbol'}
            role="link"
            tabIndex={0}
            title={`クリック: 定義/参照 · Alt: 具体 · Shift: 抽象 · 右クリック: メニュー (${token.text})`}
            onClick={event => {
              event.stopPropagation();
              if (!window.getSelection()?.toString() && source && onSymbolClick) {
                const mode: NavigateMode = event.altKey
                  ? 'implementations'
                  : event.shiftKey
                    ? 'supertypes'
                    : 'auto';
                onSymbolClick(source, position, meta, mode);
              }
            }}
            onContextMenu={event => {
              if (!source || !openContextMenu) return;
              event.preventDefault();
              event.stopPropagation();
              openContextMenu({ x: event.clientX, y: event.clientY, source, position, meta });
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' && source && onSymbolClick) {
                event.preventDefault();
                const mode: NavigateMode = event.altKey
                  ? 'implementations'
                  : event.shiftKey
                    ? 'supertypes'
                    : 'auto';
                onSymbolClick(source, position, meta, mode);
              }
            }}
          >
            {content}
          </span>
        );
      })}
    </code>
  );
});
