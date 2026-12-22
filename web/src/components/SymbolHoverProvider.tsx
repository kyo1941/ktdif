import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from '../api';
import type { AnalysisState, HoverInfo, HoverTypeResult, Occurrence, SourcePosition, SourceRevision } from '../api';
import { clearOccurrences, highlightOccurrences } from '../lib/occurrences';
import { kotlinPath, tokenizeHoverSignatureLine } from '../lib/diff';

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

interface RectSnapshot {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
}

interface HoverCardItem {
  key: string;
  info: HoverInfo;
  revision: string;
  origin: { path: string; line: number; character: number } | null;
  anchorRect: RectSnapshot;
  parentCardRect?: RectSnapshot;
}

interface SymbolHoverProviderProps {
  repoId: string | null;
  analysisStates: Record<string, { status: AnalysisState['status']; detail: string }>;
  children: ReactNode;
}

const HOVER_DELAY_MS = 260;
const NESTED_HOVER_DELAY_MS = 200;
const HIDE_DELAY_MS = 180;
const PRUNE_DELAY_MS = 240;
const MAX_HOVER_DEPTH = 4;
const CACHE_LIMIT = 500;

function snapshotRect(rect: DOMRect): RectSnapshot {
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
  };
}

function HighlightedSignature({
  text,
  canNest,
  activeChildKey,
  depth,
  onTypeEnter,
  onTypeLeave,
}: {
  text: string;
  canNest: boolean;
  activeChildKey: string | null;
  depth: number;
  onTypeEnter: (depth: number, element: HTMLElement, typeName: string, qualifier: string) => void;
  onTypeLeave: (depth: number) => void;
}) {
  const lines = text.split(/\r?\n/);
  return (
    <pre className="symbol-hover-code">
      {lines.map((line, lineIdx) => {
        const tokens = tokenizeHoverSignatureLine(line);
        return (
          <div key={lineIdx} className="symbol-hover-code-line">
            {tokens.length ? tokens.map((token, idx) => {
              if (token.kind === 'plain') return <span key={idx}>{token.text}</span>;
              if (token.kind === 'comment') return <span key={idx} className="tok-comment">{token.text}</span>;
              if (token.kind === 'literal') return <span key={idx} className="tok-literal">{token.text}</span>;
              if (token.kind === 'annotation') return <span key={idx} className="tok-annotation">{token.text}</span>;
              if (token.kind === 'number') return <span key={idx} className="tok-number">{token.text}</span>;
              if (token.kind === 'keyword') return <span key={idx} className="tok-keyword">{token.text}</span>;
              if (token.kind === 'type') {
                if (canNest && token.hoverType) {
                  const { typeName, qualifier } = token.hoverType;
                  const childKey = `${depth + 1}:${qualifier}`;
                  const isActive = activeChildKey === childKey;
                  return (
                    <span
                      key={idx}
                      className={`tok-type hover-type-link${isActive ? ' active' : ''}`}
                      onMouseEnter={event => onTypeEnter(depth, event.currentTarget, typeName, qualifier)}
                      onMouseLeave={() => onTypeLeave(depth)}
                    >
                      {token.text}
                    </span>
                  );
                }
                return <span key={idx} className="tok-type">{token.text}</span>;
              }
              return <span key={idx}>{token.text}</span>;
            }) : '\u00A0'}
          </div>
        );
      })}
    </pre>
  );
}

function HoverCardView({
  card,
  depth,
  activeChildKey,
  registerNode,
  onCardEnter,
  onCardLeave,
  onTypeEnter,
  onTypeLeave,
}: {
  card: HoverCardItem;
  depth: number;
  activeChildKey: string | null;
  registerNode: (depth: number, node: HTMLDivElement | null) => void;
  onCardEnter: (depth: number) => void;
  onCardLeave: () => void;
  onTypeEnter: (depth: number, element: HTMLElement, typeName: string, qualifier: string) => void;
  onTypeLeave: (depth: number) => void;
}) {
  const localRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const node = localRef.current;
    if (!node) return;
    const margin = 12;
    const cardRect = node.getBoundingClientRect();

    let left: number;
    let top: number;

    if (depth === 0 || !card.parentCardRect) {
      const gap = 6;
      left = card.anchorRect.left;
      if (left + cardRect.width > window.innerWidth - margin) {
        left = Math.max(margin, window.innerWidth - cardRect.width - margin);
      }
      top = card.anchorRect.top - cardRect.height - gap;
      if (top < margin) {
        top = card.anchorRect.bottom + gap;
      }
      if (top + cardRect.height > window.innerHeight - margin) {
        top = Math.max(margin, window.innerHeight - cardRect.height - margin);
      }
    } else {
      const parent = card.parentCardRect;
      const gap = 4;
      const belowTop = parent.bottom + gap;
      const aboveTop = parent.top - cardRect.height - gap;
      const fitsBelow = belowTop + cardRect.height <= window.innerHeight - margin;
      const fitsAbove = aboveTop >= margin;

      if (fitsBelow || fitsAbove) {
        top = fitsBelow ? belowTop : aboveTop;
        left = card.anchorRect.left - 8;
        if (left + cardRect.width > window.innerWidth - margin) {
          left = Math.max(margin, window.innerWidth - cardRect.width - margin);
        }
        if (left < margin) left = margin;
      } else {
        const rightLeft = parent.right + 6;
        const leftLeft = parent.left - cardRect.width - 6;
        left = rightLeft + cardRect.width <= window.innerWidth - margin
          ? rightLeft
          : Math.max(margin, leftLeft);
        top = Math.max(margin, Math.min(parent.top, window.innerHeight - cardRect.height - margin));
      }
    }

    setCoords({ left: Math.round(left), top: Math.round(top) });
  }, [card, depth]);

  return (
    <div
      ref={node => {
        localRef.current = node;
        registerNode(depth, node);
      }}
      className={`symbol-hover-card${depth > 0 ? ' is-nested' : ''}`}
      role="tooltip"
      style={coords
        ? { left: `${coords.left}px`, top: `${coords.top}px`, zIndex: 60 + depth, visibility: 'visible' }
        : { left: 0, top: 0, zIndex: 60 + depth, visibility: 'hidden' }}
      onMouseEnter={() => onCardEnter(depth)}
      onMouseLeave={onCardLeave}
    >
      <HighlightedSignature
        text={card.info.signature}
        canNest={depth + 1 < MAX_HOVER_DEPTH}
        activeChildKey={activeChildKey}
        depth={depth}
        onTypeEnter={onTypeEnter}
        onTypeLeave={onTypeLeave}
      />
      {card.info.docs && (
        <div className="symbol-hover-docs">{card.info.docs}</div>
      )}
    </div>
  );
}

export function SymbolHoverProvider({ repoId, analysisStates, children }: SymbolHoverProviderProps) {
  const [stack, setStack] = useState<HoverCardItem[]>([]);
  const stackRef = useRef<HoverCardItem[]>(stack);
  stackRef.current = stack;
  const cardNodesRef = useRef<Map<number, HTMLDivElement>>(new Map());

  const cacheRef = useRef<Map<string, HoverInfo | null>>(new Map());
  const occurrencesCacheRef = useRef<Map<string, Occurrence[]>>(new Map());
  const occurrencesAbortRef = useRef<AbortController | null>(null);
  const typeCacheRef = useRef<Map<string, HoverTypeResult>>(new Map());
  const openTimerRef = useRef<number | null>(null);
  const nestedOpenTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const pruneTimerRef = useRef<number | null>(null);
  const pruneTargetDepthRef = useRef<number | null>(null);
  const hoverAbortRef = useRef<AbortController | null>(null);
  const nestedAbortRef = useRef<AbortController | null>(null);
  const reqIdRef = useRef(0);
  const nestedReqIdRef = useRef(0);
  const analysisStatesRef = useRef(analysisStates);
  analysisStatesRef.current = analysisStates;

  const clearTimer = (ref: { current: number | null }) => {
    if (ref.current !== null) {
      window.clearTimeout(ref.current);
      ref.current = null;
    }
  };

  const clearPruneTimer = useCallback(() => {
    clearTimer(pruneTimerRef);
    pruneTargetDepthRef.current = null;
  }, []);

  const clearAllTimers = useCallback(() => {
    clearTimer(openTimerRef);
    clearTimer(nestedOpenTimerRef);
    clearTimer(hideTimerRef);
    clearPruneTimer();
  }, [clearPruneTimer]);

  const stopHighlighting = useCallback(() => {
    occurrencesAbortRef.current?.abort();
    occurrencesAbortRef.current = null;
    clearOccurrences();
  }, []);

  const startHighlighting = useCallback(async (source: SourceRevision, position: SourcePosition, cacheKey: string) => {
    if (!repoId) return;
    stopHighlighting();
    const controller = new AbortController();
    occurrencesAbortRef.current = controller;
    try {
      const known = occurrencesCacheRef.current.get(cacheKey);
      const occurrences = known ?? (await api.variableOccurrences(repoId, source, position, controller.signal)).occurrences;
      if (!occurrences || controller.signal.aborted) return;
      if (!known) {
        if (occurrencesCacheRef.current.size >= CACHE_LIMIT) {
          const oldest = occurrencesCacheRef.current.keys().next().value;
          if (oldest !== undefined) occurrencesCacheRef.current.delete(oldest);
        }
        occurrencesCacheRef.current.set(cacheKey, occurrences);
      }
      highlightOccurrences(source, position, occurrences);
    } catch {
      // Silently ignore occurrence lookup errors or cancellations.
    }
  }, [repoId, stopHighlighting]);

  const dismissHover = useCallback(() => {
    clearAllTimers();
    stopHighlighting();
    hoverAbortRef.current?.abort();
    hoverAbortRef.current = null;
    nestedAbortRef.current?.abort();
    nestedAbortRef.current = null;
    reqIdRef.current++;
    nestedReqIdRef.current++;
    setStack([]);
  }, [clearAllTimers, stopHighlighting]);

  useEffect(() => {
    cacheRef.current.clear();
    occurrencesCacheRef.current.clear();
    typeCacheRef.current.clear();
    dismissHover();
  }, [dismissHover, repoId]);

  useEffect(() => {
    const onScroll = (event: Event) => {
      if (event.target instanceof Node) {
        for (const node of cardNodesRef.current.values()) {
          if (node.contains(event.target)) return;
        }
      }
      dismissHover();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismissHover();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      clearAllTimers();
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [clearAllTimers, dismissHover]);

  const registerCardNode = useCallback((depth: number, node: HTMLDivElement | null) => {
    if (node) cardNodesRef.current.set(depth, node);
    else cardNodesRef.current.delete(depth);
  }, []);

  const scheduleHideAll = useCallback(() => {
    clearTimer(hideTimerRef);
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      clearPruneTimer();
      setStack([]);
    }, HIDE_DELAY_MS);
  }, [clearPruneTimer]);

  const schedulePruneTo = useCallback((keepCount: number) => {
    clearPruneTimer();
    pruneTargetDepthRef.current = keepCount;
    pruneTimerRef.current = window.setTimeout(() => {
      pruneTimerRef.current = null;
      pruneTargetDepthRef.current = null;
      setStack(prev => (prev.length > keepCount ? prev.slice(0, keepCount) : prev));
    }, PRUNE_DELAY_MS);
  }, [clearPruneTimer]);

  const onSymbolLeave = useCallback(() => {
    clearTimer(openTimerRef);
    stopHighlighting();
    hoverAbortRef.current?.abort();
    hoverAbortRef.current = null;
    reqIdRef.current++;
    scheduleHideAll();
  }, [scheduleHideAll, stopHighlighting]);

  const onSymbolEnter = useCallback((element: HTMLElement, source: SourceRevision, position: SourcePosition) => {
    if (!repoId || !kotlinPath(source.path)) return;
    if (analysisStatesRef.current[source.revision]?.status !== 'ready') return;

    clearTimer(hideTimerRef);
    clearTimer(openTimerRef);

    const reqId = ++reqIdRef.current;
    const cacheKey = `${source.revision}:${source.path}:${position.line}:${position.character}`;

    const showForElement = (info: HoverInfo | null) => {
      if (reqId !== reqIdRef.current) return;
      clearTimer(nestedOpenTimerRef);
      clearPruneTimer();
      nestedAbortRef.current?.abort();
      nestedAbortRef.current = null;
      nestedReqIdRef.current++;
      if (!info) {
        setStack([]);
        return;
      }
      setStack([{
        key: `0:${cacheKey}`,
        info,
        revision: source.revision,
        origin: { path: source.path, line: position.line, character: position.character },
        anchorRect: snapshotRect(element.getBoundingClientRect()),
      }]);
    };

    openTimerRef.current = window.setTimeout(async () => {
      openTimerRef.current = null;
      if (reqId !== reqIdRef.current) return;
      void startHighlighting(source, position, cacheKey);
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
  }, [clearPruneTimer, repoId, startHighlighting]);

  const onCardEnter = useCallback((depth: number) => {
    clearTimer(hideTimerRef);
    if (pruneTargetDepthRef.current !== null && depth >= pruneTargetDepthRef.current) {
      clearPruneTimer();
    } else if (depth < stackRef.current.length - 1) {
      schedulePruneTo(depth + 1);
    }
  }, [clearPruneTimer, schedulePruneTo]);

  const onCardLeave = useCallback(() => {
    clearTimer(nestedOpenTimerRef);
    nestedAbortRef.current?.abort();
    nestedAbortRef.current = null;
    nestedReqIdRef.current++;
    scheduleHideAll();
  }, [scheduleHideAll]);

  const onTypeEnter = useCallback((depth: number, element: HTMLElement, typeName: string, qualifier: string) => {
    if (!repoId || depth + 1 >= MAX_HOVER_DEPTH) return;
    const parentCard = stackRef.current[depth];
    if (!parentCard) return;
    if (analysisStatesRef.current[parentCard.revision]?.status !== 'ready') return;

    clearTimer(hideTimerRef);
    clearPruneTimer();
    clearTimer(nestedOpenTimerRef);

    const childKey = `${depth + 1}:${qualifier}`;
    if (stackRef.current[depth + 1]?.key === childKey) {
      return;
    }

    const reqId = ++nestedReqIdRef.current;
    const originKey = parentCard.origin
      ? `${parentCard.origin.path}:${parentCard.origin.line}:${parentCard.origin.character}`
      : 'none';
    const cacheKey = `${parentCard.revision}:${originKey}:${qualifier}`;

    const showChild = (result: HoverTypeResult) => {
      if (reqId !== nestedReqIdRef.current) return;
      if (!result.hover) return;
      const parentNode = cardNodesRef.current.get(depth);
      if (!parentNode || !element.isConnected) return;
      const nextCard: HoverCardItem = {
        key: childKey,
        info: result.hover,
        revision: parentCard.revision,
        origin: result.target
          ? { path: result.target.path, line: result.target.line, character: result.target.character }
          : null,
        anchorRect: snapshotRect(element.getBoundingClientRect()),
        parentCardRect: snapshotRect(parentNode.getBoundingClientRect()),
      };
      setStack(prev => {
        if (prev.length <= depth || prev[depth].key !== parentCard.key) return prev;
        return [...prev.slice(0, depth + 1), nextCard];
      });
    };

    nestedOpenTimerRef.current = window.setTimeout(async () => {
      nestedOpenTimerRef.current = null;
      if (reqId !== nestedReqIdRef.current) return;
      const cached = typeCacheRef.current.get(cacheKey);
      if (cached !== undefined) {
        showChild(cached);
        return;
      }
      try {
        nestedAbortRef.current?.abort();
        const controller = new AbortController();
        nestedAbortRef.current = controller;
        const result = await api.hoverType(repoId, {
          revision: parentCard.revision,
          typeName,
          qualifier,
          origin: parentCard.origin,
        }, controller.signal);
        if (nestedAbortRef.current === controller) nestedAbortRef.current = null;
        if (reqId !== nestedReqIdRef.current) return;
        if (typeCacheRef.current.size >= CACHE_LIMIT) {
          const oldest = typeCacheRef.current.keys().next().value;
          if (oldest !== undefined) typeCacheRef.current.delete(oldest);
        }
        typeCacheRef.current.set(cacheKey, result);
        showChild(result);
      } catch {
        // Silently ignore nested hover lookup errors or cancellations.
      }
    }, NESTED_HOVER_DELAY_MS);
  }, [clearPruneTimer, repoId]);

  const onTypeLeave = useCallback((depth: number) => {
    clearTimer(nestedOpenTimerRef);
    nestedAbortRef.current?.abort();
    nestedAbortRef.current = null;
    nestedReqIdRef.current++;
    if (stackRef.current.length > depth + 1) {
      schedulePruneTo(depth + 1);
    }
  }, [schedulePruneTo]);

  const contextValue = useMemo<SymbolHoverContextValue>(() => ({
    onSymbolEnter,
    onSymbolLeave,
    dismissHover,
  }), [dismissHover, onSymbolEnter, onSymbolLeave]);

  return (
    <SymbolHoverContext.Provider value={contextValue}>
      {children}
      {stack.map((card, depth) => (
        <HoverCardView
          key={card.key}
          card={card}
          depth={depth}
          activeChildKey={stack[depth + 1]?.key ?? null}
          registerNode={registerCardNode}
          onCardEnter={onCardEnter}
          onCardLeave={onCardLeave}
          onTypeEnter={onTypeEnter}
          onTypeLeave={onTypeLeave}
        />
      ))}
    </SymbolHoverContext.Provider>
  );
}
