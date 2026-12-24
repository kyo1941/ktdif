import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import type {
  AnalysisProgress,
  ClassDiagram,
  DiagramSide,
  SourcePosition,
  SourceRevision,
} from '../api';
import { ClassDiagramSvg, RELATION_LABELS } from './ClassDiagramSvg';
import type { DiagramLocation } from './ClassDiagramSvg';
import { LinkedText } from './LinkedText';
import { useDiagramArrangement } from '../hooks/useDiagramArrangement';
import { boundsOf, boxesOf, connectDirectly, groupOf, moveBoxes } from '../lib/diagramLayout';
import type { CardGrouping, Offset, ClassDiagramLayout } from '../lib/diagramLayout';
import { selectNeighborhood, selectVisibleDiagram } from '../lib/diagramRelations';
import type { NeighborReach, VisibleDiagram } from '../lib/diagramRelations';
import { isEditableTarget, resolveDiagramZoomAction } from '../lib/diagramShortcuts';

export interface DiagramInspectTarget {
  source: SourceRevision;
  position: SourcePosition;
  side: DiagramSide;
  symbol: string;
}

interface DiagramViewProps {
  side: DiagramSide;
  revision: string | null;
  hasKotlinFiles: boolean;
  analysisState?: AnalysisProgress;
  statusSynced: boolean;
  warmPending: boolean;
  loading: boolean;
  error: string;
  diagram: ClassDiagram | null;
  focusedNodeId: string | null;
  onWarmNow: () => void;
  onShowLspUpdate: () => void;
  onRetry: () => void;
  onFocusNode: (nodeId: string) => void;
  onInspect: (target: DiagramInspectTarget) => void;
  onJumpToDiff: (target: DiagramInspectTarget) => void;
}

const READABLE_SCALE = 0.72;
const MIN_SCALE = 0.12;
const MAX_SCALE = 2.5;
const LEGEND_HEIGHT = 44;

const GROUPINGS: ReadonlyArray<{ value: CardGrouping; label: string }> = [
  { value: 'module', label: 'モジュール' },
  { value: 'package', label: 'パッケージ' },
  { value: 'none', label: 'なし' },
];

const REACHES: ReadonlyArray<{ value: NeighborReach; label: string }> = [
  { value: 1, label: '1つ隣' },
  { value: 2, label: '2つ隣' },
];

interface Canvas {
  viewport: { scale: number; x: number; y: number };
  expandedIds: ReadonlySet<string>;
  foldedGroupIds: ReadonlySet<string>;
  offsets: Readonly<Record<string, Offset>>;
}

interface Spotlight {
  centerId: string;
  reach: NeighborReach;
  canvas: Canvas;
}

const UNTOUCHED_CANVAS: Canvas = {
  viewport: { scale: 1, x: 0, y: 0 },
  expandedIds: new Set(),
  foldedGroupIds: new Set(),
  offsets: {},
};

function toggled(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
}

export function DiagramView({
  side,
  revision,
  hasKotlinFiles,
  analysisState,
  statusSynced,
  warmPending,
  loading,
  error,
  diagram,
  focusedNodeId,
  onWarmNow,
  onShowLspUpdate,
  onRetry,
  onFocusNode,
  onInspect,
  onJumpToDiff,
}: DiagramViewProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [draggingCanvas, setDraggingCanvas] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [modPressed, setModPressed] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [showAllRelations, setShowAllRelations] = useState(false);
  const [showTests, setShowTests] = useState(false);
  const [grouping, setGrouping] = useState<CardGrouping>('module');
  const [{ overview, spotlight }, setViews] = useState<{ overview: Canvas; spotlight: Spotlight | null }>({
    overview: UNTOUCHED_CANVAS,
    spotlight: null,
  });
  const overviewDiagram = useMemo(
    () => (diagram ? selectVisibleDiagram(diagram, { showTests, showAllRelations }) : null),
    [diagram, showAllRelations, showTests],
  );
  const centerId = spotlight?.centerId ?? null;
  const reach = spotlight?.reach ?? 1;
  const neighborhood = useMemo(
    () => (diagram && centerId !== null ? selectNeighborhood(diagram, { centerId, reach, showTests }) : null),
    [centerId, diagram, reach, showTests],
  );
  const overviewArrangement = useDiagramArrangement(
    diagram, overviewDiagram, grouping, overview.expandedIds, overview.foldedGroupIds,
  );
  const spotlightCanvas = spotlight?.canvas ?? UNTOUCHED_CANVAS;
  const spotlightArrangement = useDiagramArrangement(
    diagram, neighborhood, grouping, spotlightCanvas.expandedIds, spotlightCanvas.foldedGroupIds,
  );
  const shownSpotlight = spotlightArrangement.arranged ? spotlight : null;
  const arranged = shownSpotlight ? spotlightArrangement.arranged : overviewArrangement.arranged;
  const layoutError = overviewArrangement.error || spotlightArrangement.error;
  const { viewport, offsets } = shownSpotlight?.canvas ?? overview;

  const updateCanvas = useCallback((update: (canvas: Canvas) => Partial<Canvas>) => {
    setViews(previous => {
      const { overview: whole, spotlight: narrowed } = previous;
      return narrowed
        ? { ...previous, spotlight: { ...narrowed, canvas: { ...narrowed.canvas, ...update(narrowed.canvas) } } }
        : { ...previous, overview: { ...whole, ...update(whole) } };
    });
  }, []);
  const setViewport = useCallback((next: Canvas['viewport'] | ((previous: Canvas['viewport']) => Canvas['viewport'])) => {
    updateCanvas(canvas => ({ viewport: typeof next === 'function' ? next(canvas.viewport) : next }));
  }, [updateCanvas]);

  const viewportScaleRef = useRef(1);
  viewportScaleRef.current = viewport.scale;
  const canvasDragRef = useRef<{ clientX: number; clientY: number; ox: number; oy: number; moved: boolean } | null>(null);
  const boxDragRef = useRef<{
    boxId: string;
    startX: number;
    startY: number;
    baseDx: number;
    baseDy: number;
    moved: boolean;
  } | null>(null);
  const suppressNextClickRef = useRef(false);
  const awaitsPointerMoveRef = useRef(false);

  const isMac = useMemo(
    () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent),
    [],
  );
  const modLabel = isMac ? '⌘' : 'Ctrl+';
  const optionLabel = isMac ? '⌥' : 'Alt+';

  const layout = useMemo(
    () => (arranged ? moveBoxes(arranged.layout, offsets) : null),
    [arranged, offsets],
  );
  const layoutRef = useRef<ClassDiagramLayout | null>(null);
  layoutRef.current = layout;

  const emphasizedIds = useMemo(() => {
    if (!hoveredId || !arranged) return null;
    const related = [...arranged.visible.edges, ...arranged.visible.impliedEdges]
      .filter(edge => edge.from === hoveredId || edge.to === hoveredId);
    return new Set([hoveredId, ...related.flatMap(edge => [edge.from, edge.to])]);
  }, [arranged, hoveredId]);
  const impliedEdges = useMemo(() => {
    if (!hoveredId || !arranged || !layout) return [];
    const boxes = boxesOf(layout);
    return arranged.visible.impliedEdges
      .filter(edge => edge.from === hoveredId || edge.to === hoveredId)
      .flatMap(edge => {
        const points = connectDirectly(edge, boxes);
        return points ? [{ edge, points }] : [];
      });
  }, [arranged, hoveredId, layout]);
  const shownRelationKinds = useMemo(
    () => new Set(arranged?.visible.edges.map(edge => edge.kind)),
    [arranged],
  );
  const hasChangedRelations = Boolean(arranged?.visible.edges.some(edge => edge.changed));
  const hasCustomOffsets = Object.keys(offsets).length > 0;

  const zoomAt = useCallback((computeNextScale: (prevScale: number) => number, anchor?: { x: number; y: number }) => {
    const el = viewportRef.current;
    const ax = anchor ? anchor.x : (el ? el.clientWidth / 2 : 0);
    const ay = anchor ? anchor.y : (el ? el.clientHeight / 2 : 0);
    setViewport(prev => {
      const nextScale = Number(Math.min(MAX_SCALE, Math.max(MIN_SCALE, computeNextScale(prev.scale))).toFixed(3));
      if (nextScale === prev.scale) return prev;
      if (!el && !anchor) return { ...prev, scale: nextScale };
      const ratio = nextScale / prev.scale;
      return {
        scale: nextScale,
        x: Math.round(ax - (ax - prev.x) * ratio),
        y: Math.round(ay - (ay - prev.y) * ratio),
      };
    });
  }, [setViewport]);

  const zoomIn = useCallback(() => {
    zoomAt(prev => prev * 1.2);
  }, [zoomAt]);

  const zoomOut = useCallback(() => {
    zoomAt(prev => prev / 1.2);
  }, [zoomAt]);

  const resetZoom = useCallback(() => zoomAt(() => 1), [zoomAt]);

  const centerOn = useCallback((nodeId: string, minimumScale: number) => {
    const el = viewportRef.current;
    const card = layoutRef.current?.cards.find(({ node }) => node.id === nodeId);
    if (!el || !card) return;
    setViewport(prev => {
      const scale = Math.max(prev.scale, minimumScale);
      return {
        scale,
        x: Math.round(el.clientWidth / 2 - (card.x + card.width / 2) * scale),
        y: Math.round(el.clientHeight / 2 - (card.y + Math.min(card.height, 240) / 2) * scale),
      };
    });
  }, [setViewport]);

  const fitToView = useCallback(() => {
    const el = viewportRef.current;
    const arrangedLayout = layoutRef.current;
    if (!el?.clientWidth || !el.clientHeight || !arrangedLayout) return;
    const { x, y, width, height } = boundsOf(arrangedLayout);
    const scale = Math.min(1, Math.max(MIN_SCALE, Math.min(el.clientWidth / width, (el.clientHeight - LEGEND_HEIGHT) / height)));
    setViewport({
      scale,
      x: Math.round((el.clientWidth - width * scale) / 2 - x * scale),
      y: Math.round(LEGEND_HEIGHT + (el.clientHeight - LEGEND_HEIGHT - height * scale) / 2 - y * scale),
    });
  }, [setViewport]);

  useEffect(() => {
    setHoveredId(null);
    setViews({ overview: UNTOUCHED_CANVAS, spotlight: null });
    setDraggingId(null);
    boxDragRef.current = null;
  }, [diagram]);

  const centeredIdRef = useRef<string | null>(null);
  const fittedRef = useRef<Record<'overview' | 'spotlight', { visible: VisibleDiagram; grouping: CardGrouping; allFolded: boolean } | null>>({
    overview: null,
    spotlight: null,
  });
  const shownCenterId = shownSpotlight?.centerId ?? null;
  useLayoutEffect(() => {
    if (!arranged) return;
    const view = shownCenterId === null ? 'overview' : 'spotlight';
    if (view === 'overview') fittedRef.current.spotlight = null;
    const { visible: shown, layout: { cards: { length: cardCount } } } = arranged;
    const next = { visible: shown, grouping, allFolded: cardCount === 0 };
    const previous = fittedRef.current[view];
    if (previous?.visible === next.visible && previous.grouping === next.grouping && previous.allFolded === next.allFolded) return;
    fittedRef.current[view] = next;
    fitToView();
    if (view === 'spotlight') return;
    const el = viewportRef.current;
    const { cards, edges, width, height } = arranged.layout;
    if (!el || Math.min(el.clientWidth / width, (el.clientHeight - LEGEND_HEIGHT) / height) >= READABLE_SCALE) return;
    const relationCount = ({ node }: { node: { id: string } }) =>
      edges.filter(({ edge }) => edge.from === node.id || edge.to === node.id).length;
    const changed = cards.filter(({ node }) => node.status !== 'context');
    const [start] = (changed.length ? changed : cards).toSorted((a, b) => relationCount(b) - relationCount(a));
    if (start) centerOn(start.node.id, READABLE_SCALE);
  }, [arranged, centerOn, fitToView, grouping, shownCenterId]);

  const concentrateOn = useCallback((nodeId: string) => {
    centeredIdRef.current = nodeId;
    onFocusNode(nodeId);
    setHoveredId(null);
    awaitsPointerMoveRef.current = true;
    setViews(previous => ({
      ...previous,
      spotlight: {
        centerId: nodeId,
        reach: previous.spotlight?.reach ?? 1,
        canvas: { ...UNTOUCHED_CANVAS, viewport: (previous.spotlight?.canvas ?? previous.overview).viewport },
      },
    }));
  }, [onFocusNode]);

  const returnToOverview = useCallback(() => {
    setHoveredId(null);
    awaitsPointerMoveRef.current = true;
    setViews(previous => ({ ...previous, spotlight: null }));
  }, []);

  const toggleSpotlight = useCallback((nodeId: string) => {
    if (nodeId === centerId) returnToOverview();
    else concentrateOn(nodeId);
  }, [centerId, concentrateOn, returnToOverview]);

  useEffect(() => {
    if (!focusedNodeId || !arranged) {
      centeredIdRef.current = null;
      return;
    }
    if (centeredIdRef.current === focusedNodeId) return;
    if (centerId !== null) {
      concentrateOn(focusedNodeId);
      return;
    }
    const focused = arranged.visible.nodes.find(node => node.id === focusedNodeId);
    if (arranged.layout.cards.some(({ node }) => node.id === focusedNodeId)) {
      centeredIdRef.current = focusedNodeId;
      centerOn(focusedNodeId, READABLE_SCALE);
    } else if (focused) {
      const groupId = groupOf(focused, grouping).id;
      updateCanvas(({ foldedGroupIds }) => ({ foldedGroupIds: new Set([...foldedGroupIds].filter(id => id !== groupId)) }));
    } else {
      setShowTests(true);
    }
  }, [arranged, centerId, centerOn, concentrateOn, focusedNodeId, grouping, updateCanvas]);

  useEffect(() => {
    if (centerId === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('dialog[open]') || isEditableTarget(event.target)) return;
      returnToOverview();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [centerId, returnToOverview]);

  const hasRenderableDiagram = Boolean(
    hasKotlinFiles &&
    revision &&
    statusSynced &&
    analysisState?.status === 'ready' &&
    !loading &&
    !error &&
    diagram &&
    layout &&
    layout.cards.length + layout.frames.length > 0,
  );

  useEffect(() => {
    if (!hasRenderableDiagram) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (isEditableTarget(event.target)) return;
      const action = resolveDiagramZoomAction(event, isMac);
      if (!action) return;
      event.preventDefault();
      if (action === 'zoomIn') zoomIn();
      else if (action === 'zoomOut') zoomOut();
      else if (action === 'resetZoom') resetZoom();
      else if (action === 'fitToView') fitToView();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fitToView, hasRenderableDiagram, isMac, resetZoom, zoomIn, zoomOut]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || !hasRenderableDiagram) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const rect = el.getBoundingClientRect();
        const factor = event.deltaY < 0 ? 1.12 : 0.9;
        zoomAt(prev => prev * factor, {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
        });
        return;
      }
      setViewport(prev => ({
        ...prev,
        x: prev.x - event.deltaX,
        y: prev.y - event.deltaY,
      }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [hasRenderableDiagram, setViewport, zoomAt]);

  useEffect(() => {
    const onWindowPointerUp = () => {
      if (boxDragRef.current && !boxDragRef.current.moved) {
        boxDragRef.current = null;
      }
      if (canvasDragRef.current && !canvasDragRef.current.moved) {
        canvasDragRef.current = null;
      }
    };
    const syncMod = (event: KeyboardEvent) => {
      setModPressed(isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
    };
    const clearMod = () => {
      setModPressed(false);
      onWindowPointerUp();
    };
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('keydown', syncMod);
    window.addEventListener('keyup', syncMod);
    window.addEventListener('blur', clearMod);
    return () => {
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('keydown', syncMod);
      window.removeEventListener('keyup', syncMod);
      window.removeEventListener('blur', clearMod);
    };
  }, [isMac]);

  const handleBoxPointerDown = useCallback((boxId: string, event: ReactPointerEvent<SVGGElement>) => {
    const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (event.button !== 0 || !mod) return;
    event.stopPropagation();
    const existing = offsets[boxId] ?? { dx: 0, dy: 0 };
    boxDragRef.current = {
      boxId,
      startX: event.clientX,
      startY: event.clientY,
      baseDx: existing.dx,
      baseDy: existing.dy,
      moved: false,
    };
    // Defer setPointerCapture until actual movement (>= 4px) so Cmd+click without drag doesn't hijack events.
  }, [isMac, offsets]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.ctrlKey) return;
    const target = event.target as HTMLElement;
    if (target.closest('.diagram-class-node, button')) {
      return;
    }
    canvasDragRef.current = {
      clientX: event.clientX,
      clientY: event.clientY,
      ox: viewport.x,
      oy: viewport.y,
      moved: false,
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (awaitsPointerMoveRef.current && (event.movementX || event.movementY)) {
      awaitsPointerMoveRef.current = false;
      setHoveredId((event.target as Element).closest<SVGGElement>('.diagram-class-node')?.dataset.nodeId ?? null);
    }
    const boxDrag = boxDragRef.current;
    if (boxDrag) {
      const dxScreen = event.clientX - boxDrag.startX;
      const dyScreen = event.clientY - boxDrag.startY;
      if (!boxDrag.moved && Math.hypot(dxScreen, dyScreen) < 4) return;
      if (!boxDrag.moved) {
        boxDrag.moved = true;
        viewportRef.current?.setPointerCapture(event.pointerId);
        setDraggingId(boxDrag.boxId);
        if (layoutRef.current?.cards.some(({ node }) => node.id === boxDrag.boxId)) setHoveredId(boxDrag.boxId);
      }
      const scale = viewportScaleRef.current || 1;
      const nextDx = Math.round(boxDrag.baseDx + dxScreen / scale);
      const nextDy = Math.round(boxDrag.baseDy + dyScreen / scale);
      updateCanvas(canvas => ({ offsets: { ...canvas.offsets, [boxDrag.boxId]: { dx: nextDx, dy: nextDy } } }));
      return;
    }

    const start = canvasDragRef.current;
    if (!start) return;
    if (!start.moved) {
      if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 4) return;
      start.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDraggingCanvas(true);
    }
    setViewport(prev => ({
      ...prev,
      x: start.ox + (event.clientX - start.clientX),
      y: start.oy + (event.clientY - start.clientY),
    }));
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (viewportRef.current?.hasPointerCapture(event.pointerId)) {
      viewportRef.current.releasePointerCapture(event.pointerId);
    }
    if (boxDragRef.current) {
      if (boxDragRef.current.moved) {
        suppressNextClickRef.current = true;
        window.requestAnimationFrame(() => {
          suppressNextClickRef.current = false;
        });
      }
      boxDragRef.current = null;
      setDraggingId(null);
    }
    setDraggingCanvas(false);
    canvasDragRef.current = null;
  };

  const targetOf = useCallback(({ node, line, character, symbol }: DiagramLocation): DiagramInspectTarget => ({
    source: { revision: diagram?.revision ?? '', path: node.path },
    position: { line, character },
    side,
    symbol,
  }), [diagram, side]);

  const handleInspect = useCallback((location: DiagramLocation) => {
    if (!suppressNextClickRef.current) onInspect(targetOf(location));
  }, [onInspect, targetOf]);

  const handleJumpToDiff = useCallback(
    (location: DiagramLocation) => onJumpToDiff(targetOf(location)),
    [onJumpToDiff, targetOf],
  );

  const handleHover = useCallback((id: string | null) => {
    if (!boxDragRef.current?.moved && !awaitsPointerMoveRef.current) setHoveredId(id);
  }, []);

  const toggleGroup = useCallback((id: string) => {
    if (suppressNextClickRef.current) return;
    updateCanvas(({ foldedGroupIds }) => ({ foldedGroupIds: toggled(foldedGroupIds, id) }));
  }, [updateCanvas]);

  const toggleMembers = useCallback((id: string) => {
    updateCanvas(({ expandedIds }) => ({ expandedIds: toggled(expandedIds, id) }));
  }, [updateCanvas]);

  if (!hasKotlinFiles || !revision) {
    return (
      <div className="diagram-empty-state">
        <h2>{side === 'before' ? '変更前' : '変更後'}に Kotlin ファイルがありません</h2>
        <p>クラス図は、diff に含まれる Kotlin ファイルから生成されます。</p>
      </div>
    );
  }

  const progress: AnalysisProgress = analysisState ?? { status: 'idle' };
  if (!statusSynced || (progress.status === 'idle' && warmPending)) {
    return (
      <div className="diagram-empty-state">
        <span className="analysis-dot spinning diagram-loading-spinner" aria-hidden="true" />
        <h2>Kotlin LSP を準備中…</h2>
        <p>{side === 'before' ? '変更前' : '変更後'}リビジョンの解析を準備しています。完了するとクラス図を自動で生成します。</p>
      </div>
    );
  }

  if (progress.status === 'idle') {
    return (
      <div className="diagram-empty-state">
        <h2>Kotlin LSP の解析が必要です</h2>
        <p>{side === 'before' ? '変更前' : '変更後'}リビジョンの Kotlin LSP 解析が完了すると、クラス図を自動で生成します。</p>
        <button type="button" className="primary" onClick={onWarmNow}>
          Kotlin 解析を開始する
        </button>
      </div>
    );
  }

  if (progress.status === 'updating') {
    return (
      <div className="diagram-empty-state">
        <span className="analysis-dot spinning diagram-loading-spinner" aria-hidden="true" />
        <h2>Kotlin LSP を更新中…</h2>
        <p>{`使用期限が切れたため、最新版に更新しています。終わると自動で解析します。\n${progress.detail}`}</p>
      </div>
    );
  }

  if (progress.status === 'queued' || progress.status === 'preparing') {
    const stepLabels = ['worktree準備', 'LSP起動', 'Gradle取込', 'インデックス'];
    const currentStep = progress.status === 'preparing' ? Math.max(1, Math.min(4, progress.step)) : 0;
    const heading = progress.status === 'preparing'
      ? `Kotlin LSP を解析中 (${currentStep}/${stepLabels.length} ${progress.stage})`
      : 'Kotlin LSP の解析順番を待機中…';
    return (
      <div className="diagram-empty-state">
        <span className="analysis-dot spinning diagram-loading-spinner" aria-hidden="true" />
        <h2>{heading}</h2>
        <ol className="diagram-stepper" aria-label="解析ステップ">
          {stepLabels.map((label, idx) => {
            const num = idx + 1;
            const stateClass = currentStep === 0
              ? 'pending'
              : num < currentStep
                ? 'done'
                : num === currentStep
                  ? 'active'
                  : 'pending';
            return (
              <li key={label} className={`diagram-stepper-item is-${stateClass}`}>
                <span className="diagram-stepper-num">{`${num}/${stepLabels.length}`}</span>
                <span>{label}</span>
              </li>
            );
          })}
        </ol>
        <p>{progress.detail}</p>
      </div>
    );
  }

  if (progress.status === 'error' && progress.failure.kind === 'lsp-expired') {
    return (
      <div className="diagram-empty-state">
        <h2>Kotlin LSP の更新が必要です</h2>
        <p>{progress.failure.message}</p>
        <button type="button" className="primary" onClick={onShowLspUpdate}>
          対処方法を見る
        </button>
      </div>
    );
  }

  if (progress.status === 'error') {
    return (
      <div className="diagram-empty-state">
        <h2>Kotlin LSP の解析に失敗しました</h2>
        <p><LinkedText text={progress.failure.message} /></p>
        <button type="button" className="primary" onClick={onWarmNow}>
          解析を再試行
        </button>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="diagram-empty-state">
        <span className="analysis-dot spinning diagram-loading-spinner" aria-hidden="true" />
        <h2>クラス図を生成中…</h2>
        <p>Kotlin LSP からシンボル・型階層・依存関係を取得しています。</p>
      </div>
    );
  }

  if (error || layoutError) {
    return (
      <div className="diagram-empty-state">
        <h2>クラス図の生成に失敗しました</h2>
        <p>{error || layoutError}</p>
        <button type="button" className="primary" onClick={onRetry}>
          再試行
        </button>
      </div>
    );
  }

  if (!diagram) return null;

  if (diagram.nodes.length === 0) {
    return (
      <div className="diagram-empty-state">
        <h2>表示できるクラス・型が見つかりませんでした</h2>
        <p>この diff 範囲に Kotlin の型定義が含まれていません。</p>
      </div>
    );
  }

  if (!layout || !arranged) {
    return (
      <div className="diagram-empty-state">
        <span className="analysis-dot spinning diagram-loading-spinner" aria-hidden="true" />
        <h2>クラス図を配置中…</h2>
      </div>
    );
  }

  const centerName = diagram.nodes.find(node => node.id === shownCenterId)?.name;
  const hasTests = diagram.nodes.some(node => node.isTest) && diagram.nodes.some(node => !node.isTest);
  const allFolded = layout.frames.length > 0 && layout.frames.every(frame => frame.folded);
  const testCount = diagram.nodes.filter(node => node.isTest).length;
  const omissions = [
    diagram.omittedTypes.length
      ? `関係の少ない ${diagram.omittedTypes.length} 型を省略しました:\n${diagram.omittedTypes.join(', ')}`
      : '',
    diagram.unansweredLookups
      ? `Kotlin LSP から ${diagram.unansweredLookups} 件の応答がなく、一部の関係を確認できませんでした。開き直すと再取得します。`
      : '',
  ].filter(Boolean);

  return (
    <div className="diagram-shell">
      <div className="diagram-toolbar">
        <div className="diagram-toolbar-left">
          <strong className="diagram-toolbar-title">クラス図</strong>
          <span className={`side-badge ${diagram.side}`}>
            {diagram.side === 'before' ? '変更前' : '変更後'}
          </span>
          <span className="diagram-toolbar-meta">
            {`${arranged.visible.nodes.length} 型 · ${arranged.visible.edges.length} 関係`}
          </span>
          {shownSpotlight ? (
            <>
              <button type="button" className="ghost-btn small-btn" title="全体の図に戻る (Esc)" onClick={returnToOverview}>
                ← 全体に戻る
              </button>
              <button
                type="button"
                className="diagram-spotlight-name"
                title="集中しているクラスを画面の中央に表示"
                onClick={() => centerOn(shownSpotlight.centerId, 0)}
              >
                <span className="diagram-spotlight-label">集中</span>
                {centerName}
              </button>
              <span className="segmented small" role="group" aria-label="集中する範囲">
                {REACHES.map(({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    className={`segmented-btn${shownSpotlight.reach === value ? ' active' : ''}`}
                    aria-pressed={shownSpotlight.reach === value}
                    onClick={() => setViews(previous => ({
                      ...previous,
                      spotlight: previous.spotlight && { ...previous.spotlight, reach: value },
                    }))}
                  >
                    {label}
                  </button>
                ))}
              </span>
            </>
          ) : (
              <button
                type="button"
                className={`ghost-btn small-btn diagram-filter-chip${showAllRelations ? ' active' : ''}`}
                aria-pressed={showAllRelations}
                title="ほかの関係をたどれば分かる「引数・戻り値」「利用」の線も表示します。省いた線は、カードにカーソルを合わせると表示されます。"
                onClick={() => setShowAllRelations(prev => !prev)}
              >
                {arranged.visible.impliedEdges.length ? `すべての関係 (+${arranged.visible.impliedEdges.length})` : 'すべての関係'}
              </button>
          )}
          {hasTests && (
            <button
              type="button"
              className={`ghost-btn small-btn diagram-filter-chip${showTests ? ' active' : ''}`}
              aria-pressed={showTests}
              onClick={() => setShowTests(prev => !prev)}
            >
              {`テスト (${testCount})`}
            </button>
          )}
          <span className="diagram-grouping">
            枠
            <span className="segmented small" role="group" aria-label="カードをまとめる単位">
              {GROUPINGS.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  className={`segmented-btn${grouping === value ? ' active' : ''}`}
                  aria-pressed={grouping === value}
                  onClick={() => {
                    setGrouping(value);
                    setViews(previous => ({
                      overview: { ...previous.overview, foldedGroupIds: new Set(), offsets: {} },
                      spotlight: previous.spotlight && {
                        ...previous.spotlight,
                        canvas: { ...previous.spotlight.canvas, foldedGroupIds: new Set(), offsets: {} },
                      },
                    }));
                  }}
                >
                  {label}
                </button>
              ))}
            </span>
          </span>
          {!shownSpotlight && layout.frames.length > 0 && (
            <button
              type="button"
              className={`ghost-btn small-btn diagram-filter-chip${allFolded ? ' active' : ''}`}
              aria-pressed={allFolded}
              title="枠を1枚ずつにまとめ、枠どうしの依存だけを表示します。枠をクリックすると個別に開閉できます。"
              onClick={() => updateCanvas(() => ({ foldedGroupIds: allFolded ? new Set() : new Set(layout.frames.map(frame => frame.id)) }))}
            >
              全体構成
            </button>
          )}
          {omissions.length > 0 && (
            <span className="diagram-warning-pill" title={omissions.join('\n\n')}>
              {diagram.omittedTypes.length ? `${diagram.omittedTypes.length} 型を省略` : '一部の関係が未確認'}
            </span>
          )}
        </div>
        <div className="diagram-toolbar-right">
          <span className="diagram-hint">{`カーソル: 関係 · 左クリック: コード · ${optionLabel}クリック: ${shownSpotlight ? '集中の中心を移す' : '集中'} · 右クリック: 差分 · ${modLabel}ドラッグ: カード・枠を移動 · ;/−/0/F: ズーム`}</span>
          {hasCustomOffsets && (
            <button
              type="button"
              className="ghost-btn small-btn"
              title="ドラッグで動かしたカードと枠を自動配置に戻す"
              onClick={() => {
                updateCanvas(() => ({ offsets: {} }));
                window.requestAnimationFrame(fitToView);
              }}
            >
              配置リセット
            </button>
          )}
          <div className="diagram-zoom-group" role="group" aria-label="ズーム操作">
            <button
              type="button"
              className="ghost-btn small-btn"
              title={`縮小 (- / ${modLabel}-)`}
              onClick={zoomOut}
            >
              −
            </button>
            <button
              type="button"
              className="ghost-btn small-btn diagram-zoom-readout"
              title={`100% にリセット (0 / ${modLabel}0)`}
              onClick={resetZoom}
            >
              {Math.round(viewport.scale * 100)}%
            </button>
            <button
              type="button"
              className="ghost-btn small-btn"
              title={`拡大 (; / + / ${modLabel}+)`}
              onClick={zoomIn}
            >
              +
            </button>
            <button
              type="button"
              className="ghost-btn small-btn"
              title="全体表示 (F)"
              onClick={fitToView}
            >
              全体表示
            </button>
          </div>
        </div>
      </div>

      <div
        ref={viewportRef}
        className={`diagram-canvas side-${side}${draggingCanvas || draggingId ? ' dragging' : ''}${modPressed ? ' mod-drag-ready' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div
          className="diagram-stage"
          style={{
            transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
            '--diagram-scale': viewport.scale,
          } as CSSProperties}
        >
          <ClassDiagramSvg
            layout={layout}
            impliedEdges={impliedEdges}
            emphasizedIds={emphasizedIds}
            emphasizedCardId={hoveredId}
            focusedId={shownCenterId ?? focusedNodeId}
            centerId={shownCenterId}
            draggingId={draggingId}
            onHover={handleHover}
            onBoxPointerDown={handleBoxPointerDown}
            onToggleGroup={toggleGroup}
            onToggleMembers={toggleMembers}
            onConcentrate={toggleSpotlight}
            onInspect={handleInspect}
            onJumpToDiff={handleJumpToDiff}
          />
        </div>

        <div className="diagram-edge-legend" aria-label="線の凡例">
          {Object.entries(RELATION_LABELS)
            .filter(([kind]) => shownRelationKinds.has(kind as keyof typeof RELATION_LABELS))
            .map(([kind, label]) => (
              <span key={kind} className="diagram-edge-legend-item">
                <svg width="28" height="10" viewBox="0 0 28 10" aria-hidden="true" className={`diagram-edge kind-${kind}`}>
                  <line x1={kind === 'nested' ? 10 : 1} y1="5" x2={kind === 'extends' || kind === 'implements' ? 18 : 27} y2="5" className="diagram-edge-line" />
                  {kind === 'nested' && <circle cx="5.5" cy="5" r="4" className="diagram-marker-hollow" />}
                  {kind === 'nested' && <path d="M 5.5 2.8 V 7.2 M 3.3 5 H 7.7" className="diagram-marker-open" />}
                  {(kind === 'extends' || kind === 'implements') && <path d="M 18 1.5 L 26 5 L 18 8.5 Z" className="diagram-marker-hollow" />}
                  {(kind === 'holds' || kind === 'signature' || kind === 'uses') && <path d="M 21 1.8 L 27 5 L 21 8.2" className="diagram-marker-open" />}
                </svg>
                <span>{label}</span>
              </span>
            ))}
          {hasChangedRelations && (
            <span className={`diagram-edge-legend-item diagram-changed-relation side-${side}`}>変更行にある関係</span>
          )}
        </div>
      </div>
    </div>
  );
}
