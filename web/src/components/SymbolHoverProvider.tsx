import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from '../api';
import type { AnalysisState, HoverInfo, SourcePosition, SourceRevision } from '../api';
import { kotlinPath, tokenizeKotlinLine } from '../lib/diff';

interface SymbolHoverContextValue {
  onSymbolEnter: (element: HTMLElement, source: SourceRevision, position: SourcePosition) => void;
  onSymbolLeave: () => void;
  dismissHover: () => void;
}

const noop = () => {};
const SymbolHoverContext = createContext<SymbolHoverContextValue>({
  onSymbolEnter: noop,
  onSymbolLeave: noop,
  dismissHover: noop,
});

export function useSymbolHover(): SymbolHoverContextValue {
  return useContext(SymbolHoverContext);
}

interface ActiveHover {
  info: HoverInfo;
  rect: { left: number; top: number; bottom: number; width: number };
}

interface SymbolHoverProviderProps {
  repoId: string | null;
  analysisStates: Record<string, { status: AnalysisState['status']; detail: string }>;
  children: ReactNode;
}

const HOVER_DELAY_MS = 260;
const HIDE_DELAY_MS = 140;
const CACHE_LIMIT = 500;

function HighlightedSignature({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  return (
    <pre className="symbol-hover-code">
      {lines.map((line, lineIdx) => {
        const tokens = tokenizeKotlinLine(line, true);
        return (
          <div key={lineIdx} className="symbol-hover-code-line">
            {tokens.length ? tokens.map((token, idx) => {
              if (token.kind === 'plain') return <span key={idx}>{token.text}</span>;
              if (token.kind === 'comment') return <span key={idx} className="tok-comment">{token.text}</span>;
              if (token.kind === 'literal') return <span key={idx} className="tok-literal">{token.text}</span>;
              if (token.kind === 'annotation') return <span key={idx} className="tok-annotation">{token.text}</span>;
              if (token.kind === 'number') return <span key={idx} className="tok-number">{token.text}</span>;
              if (token.kind === 'keyword') return <span key={idx} className="tok-keyword">{token.text}</span>;
              if (token.kind === 'type') return <span key={idx} className="tok-type">{token.text}</span>;
              return <span key={idx}>{token.text}</span>;
            }) : '\u00A0'}
          </div>
        );
      })}
    </pre>
  );
}

export function SymbolHoverProvider({ repoId, analysisStates, children }: SymbolHoverProviderProps) {
  const [active, setActive] = useState<ActiveHover | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const cacheRef = useRef<Map<string, HoverInfo | null>>(new Map());
  const openTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const hoverAbortRef = useRef<AbortController | null>(null);
  const reqIdRef = useRef(0);
  const analysisStatesRef = useRef(analysisStates);
  analysisStatesRef.current = analysisStates;

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const dismissHover = useCallback(() => {
    clearTimers();
    hoverAbortRef.current?.abort();
    hoverAbortRef.current = null;
    reqIdRef.current++;
    setActive(null);
    setCoords(null);
  }, [clearTimers]);

  useEffect(() => {
    cacheRef.current.clear();
    dismissHover();
  }, [dismissHover, repoId]);

  useEffect(() => {
    const onScroll = (event: Event) => {
      if (cardRef.current && event.target instanceof Node && cardRef.current.contains(event.target)) {
        return;
      }
      dismissHover();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismissHover();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      clearTimers();
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [clearTimers, dismissHover]);

  const onSymbolLeave = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    hoverAbortRef.current?.abort();
    hoverAbortRef.current = null;
    reqIdRef.current++;
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      setActive(null);
      setCoords(null);
    }, HIDE_DELAY_MS);
  }, []);

  const onSymbolEnter = useCallback((element: HTMLElement, source: SourceRevision, position: SourcePosition) => {
    if (!repoId || !kotlinPath(source.path)) return;
    if (analysisStatesRef.current[source.revision]?.status !== 'ready') return;

    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }

    const reqId = ++reqIdRef.current;
    const cacheKey = `${source.revision}:${source.path}:${position.line}:${position.character}`;

    const showForElement = (info: HoverInfo | null) => {
      if (reqId !== reqIdRef.current) return;
      if (!info) {
        setActive(null);
        setCoords(null);
        return;
      }
      const rect = element.getBoundingClientRect();
      setActive({
        info,
        rect: { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width },
      });
    };

    openTimerRef.current = window.setTimeout(async () => {
      openTimerRef.current = null;
      if (reqId !== reqIdRef.current) return;
      if (cacheRef.current.has(cacheKey)) {
        showForElement(cacheRef.current.get(cacheKey) ?? null);
        return;
      }
      try {
        hoverAbortRef.current?.abort();
        const controller = new AbortController();
        hoverAbortRef.current = controller;
        const { hover } = await api.hover(repoId, source, position, controller.signal);
        if (hoverAbortRef.current === controller) hoverAbortRef.current = null;
        if (reqId !== reqIdRef.current) return;
        if (cacheRef.current.size >= CACHE_LIMIT) {
          const oldest = cacheRef.current.keys().next().value;
          if (oldest !== undefined) cacheRef.current.delete(oldest);
        }
        cacheRef.current.set(cacheKey, hover);
        showForElement(hover);
      } catch {
        // Silently ignore hover lookup errors or cancellations.
      }
    }, HOVER_DELAY_MS);
  }, [repoId]);

  useLayoutEffect(() => {
    if (!active || !cardRef.current) return;
    const margin = 12;
    const gap = 6;
    const cardRect = cardRef.current.getBoundingClientRect();
    let left = active.rect.left;
    if (left + cardRect.width > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - cardRect.width - margin);
    }
    let top = active.rect.top - cardRect.height - gap;
    if (top < margin) {
      top = active.rect.bottom + gap;
    }
    if (top + cardRect.height > window.innerHeight - margin) {
      top = Math.max(margin, window.innerHeight - cardRect.height - margin);
    }
    setCoords({ left: Math.round(left), top: Math.round(top) });
  }, [active]);

  const contextValue = useMemo<SymbolHoverContextValue>(() => ({
    onSymbolEnter,
    onSymbolLeave,
    dismissHover,
  }), [dismissHover, onSymbolEnter, onSymbolLeave]);

  return (
    <SymbolHoverContext.Provider value={contextValue}>
      {children}
      {active && (
        <div
          ref={cardRef}
          className="symbol-hover-card"
          role="tooltip"
          style={coords ? { left: `${coords.left}px`, top: `${coords.top}px`, visibility: 'visible' } : { left: 0, top: 0, visibility: 'hidden' }}
          onMouseEnter={() => {
            if (hideTimerRef.current !== null) {
              window.clearTimeout(hideTimerRef.current);
              hideTimerRef.current = null;
            }
          }}
          onMouseLeave={onSymbolLeave}
        >
          <HighlightedSignature text={active.info.signature} />
          {active.info.docs && (
            <div className="symbol-hover-docs">{active.info.docs}</div>
          )}
        </div>
      )}
    </SymbolHoverContext.Provider>
  );
}
