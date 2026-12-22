import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import type {
  ClassDiagram,
  DiagramSide,
  SourcePosition,
  SourceRevision,
} from '../api';
import { ClassDiagramSvg, RELATION_LABELS } from './ClassDiagramSvg';
import type { DiagramLocation } from './ClassDiagramSvg';
import type { RevisionAnalysisState } from '../hooks/useAnalysis';
import { boundsOf, boxesOf, connectDirectly, groupOf, layoutClassDiagram, moveBoxes } from '../lib/diagramLayout';
import type { CardGrouping, Offset, ClassDiagramLayout } from '../lib/diagramLayout';
import { selectVisibleDiagram } from '../lib/diagramRelations';
import type { VisibleDiagram } from '../lib/diagramRelations';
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
  analysisState?: RevisionAnalysisState;
  statusSynced: boolean;
  warmPending: boolean;
  loading: boolean;
  error: string;
  diagram: ClassDiagram | null;
  focusedNodeId: string | null;
  onWarmNow: () => void;
  onRetry: () => void;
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
  onRetry,
  onInspect,
  onJumpToDiff,
}: DiagramViewProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ scale: 1, x: 0, y: 0 });
  const [draggingCanvas, setDraggingCanvas] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [modPressed, setModPressed] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [showAllRelations, setShowAllRelations] = useState(false);
  const [showTests, setShowTests] = useState(false);
  const [grouping, setGrouping] = useState<CardGrouping>('module');
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(new Set());
  const [foldedGroupIds, setFoldedGroupIds] = useState<ReadonlySet<string>>(new Set());
  const [offsets, setOffsets] = useState<Record<string, Offset>>({});
  const [arrangement, setArrangement] = useState<{
    diagram: ClassDiagram;
    visible: VisibleDiagram;
    layout: ClassDiagramLayout;
  } | null>(null);
  const [layoutError, setLayoutError] = useState('');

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

  const isMac = useMemo(
    () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent),
    [],
  );
  const modLabel = isMac ? '⌘' : 'Ctrl+';

  const visible = useMemo(
    () => (diagram ? selectVisibleDiagram(diagram, { showTests, showAllRelations }) : null),
    [diagram, showAllRelations, showTests],
  );
  useEffect(() => {
    if (!diagram || !visible) {
      setArrangement(null);
      return;
    }
    let current = true;
    setLayoutError('');
    layoutClassDiagram(visible, { grouping, expandedIds, foldedGroupIds }).then(
      arranged => {
        if (current) setArrangement({ diagram, visible, layout: arranged });
      },
      reason => {
        if (current) setLayoutError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [diagram, expandedIds, foldedGroupIds, grouping, visible]);

  const arranged = arrangement?.diagram === diagram ? arrangement : null;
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
  }, []);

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
  }, []);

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
  }, []);

  useEffect(() => {
    setHoveredId(null);
    setOffsets({});
    setExpandedIds(new Set());
    setFoldedGroupIds(new Set());
    setDraggingId(null);
    boxDragRef.current = null;
  }, [diagram]);

  const centeredIdRef = useRef<string | null>(null);
  const fittedRef = useRef<{ visible: VisibleDiagram; grouping: CardGrouping; allFolded: boolean } | null>(null);
  useEffect(() => {
    if (!arranged) return;
    const { visible: shown, layout: { cards: { length: cardCount } } } = arranged;
    const next = { visible: shown, grouping, allFolded: cardCount === 0 };
    const previous = fittedRef.current;
    if (previous?.visible === next.visible && previous.grouping === next.grouping && previous.allFolded === next.allFolded) return;
    fittedRef.current = next;
    fitToView();
    const el = viewportRef.current;
    const { cards, edges, width, height } = arranged.layout;
    if (!el || Math.min(el.clientWidth / width, el.clientHeight / height) >= READABLE_SCALE) return;
    const relationCount = ({ node }: { node: { id: string } }) =>
      edges.filter(({ edge }) => edge.from === node.id || edge.to === node.id).length;
    const changed = cards.filter(({ node }) => node.status !== 'context');
    const [start] = (changed.length ? changed : cards).toSorted((a, b) => relationCount(b) - relationCount(a));
    if (start) centerOn(start.node.id, READABLE_SCALE);
  }, [arranged, centerOn, fitToView, grouping]);

  useEffect(() => {
    if (!focusedNodeId || !arranged) {
      centeredIdRef.current = null;
      return;
    }
    if (centeredIdRef.current === focusedNodeId) return;
    const focused = arranged.visible.nodes.find(node => node.id === focusedNodeId);
    if (arranged.layout.cards.some(({ node }) => node.id === focusedNodeId)) {
      centeredIdRef.current = focusedNodeId;
      centerOn(focusedNodeId, READABLE_SCALE);
    } else if (focused) {
      const groupId = groupOf(focused, grouping).id;
      setFoldedGroupIds(previous => new Set([...previous].filter(id => id !== groupId)));
    } else {
      setShowTests(true);
    }
  }, [arranged, centerOn, focusedNodeId, grouping]);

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
  }, [hasRenderableDiagram, zoomAt]);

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
      setOffsets(prev => ({
        ...prev,
        [boxDrag.boxId]: { dx: nextDx, dy: nextDy },
      }));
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
    if (!boxDragRef.current?.moved) setHoveredId(id);
  }, []);

  const toggleGroup = useCallback((id: string) => {
    if (suppressNextClickRef.current) return;
    setFoldedGroupIds(previous => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  const toggleMembers = useCallback((id: string) => {
    setExpandedIds(previous => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  if (!hasKotlinFiles || !revision) {
    return (
      <div className="diagram-empty-state">
        <h2>{side === 'before' ? '変更前' : '変更後'}に Kotlin ファイルがありません</h2>
        <p>クラス図は、diff に含まれる Kotlin ファイルから生成されます。</p>
      </div>
    );
  }

  const status = analysisState?.status ?? 'idle';
  if (!statusSynced || (status === 'idle' && warmPending)) {
    return (
      <div className="diagram-empty-state">
        <span className="analysis-dot spinning diagram-loading-spinner" aria-hidden="true" />
        <h2>Kotlin LSP を準備中…</h2>
        <p>{side === 'before' ? '変更前' : '変更後'}リビジョンの解析を準備しています。完了するとクラス図を自動で生成します。</p>
      </div>
    );
  }

  if (status === 'idle') {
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

  if (status === 'queued' || status === 'preparing') {
    const stepLabels = ['worktree準備', 'LSP起動', 'Gradle取込', 'インデックス'];
    const currentStep = status === 'preparing' ? Math.max(1, Math.min(4, analysisState?.step ?? 1)) : 0;
    const heading = status === 'preparing'
      ? `Kotlin LSP を解析中 (${currentStep}/${stepLabels.length} ${analysisState?.stage || stepLabels[currentStep - 1]})`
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
        <p>{analysisState?.detail || '完了すると自動でクラス図を生成します。'}</p>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="diagram-empty-state">
        <h2>Kotlin LSP の解析に失敗しました</h2>
        <p>{analysisState?.detail || 'プロジェクトの取り込み中にエラーが発生しました。'}</p>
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
          <button
            type="button"
            className={`ghost-btn small-btn diagram-filter-chip${showAllRelations ? ' active' : ''}`}
            aria-pressed={showAllRelations}
            title="ほかの関係をたどれば分かる「引数・戻り値」「利用」の線も表示します。省いた線は、カードにカーソルを合わせると表示されます。"
            onClick={() => setShowAllRelations(prev => !prev)}
          >
            {arranged.visible.impliedEdges.length ? `すべての関係 (+${arranged.visible.impliedEdges.length})` : 'すべての関係'}
          </button>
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
                    setFoldedGroupIds(new Set());
                    setOffsets({});
                  }}
                >
                  {label}
                </button>
              ))}
            </span>
          </span>
          {layout.frames.length > 0 && (
            <button
              type="button"
              className={`ghost-btn small-btn diagram-filter-chip${allFolded ? ' active' : ''}`}
              aria-pressed={allFolded}
              title="枠を1枚ずつにまとめ、枠どうしの依存だけを表示します。枠をクリックすると個別に開閉できます。"
              onClick={() => setFoldedGroupIds(allFolded ? new Set() : new Set(layout.frames.map(frame => frame.id)))}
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
          <span className="diagram-hint">{`カーソル: 関係 · 左クリック: コード · 右クリック: 差分 · ${modLabel}ドラッグ: カード・枠を移動 · ;/−/0/F: ズーム`}</span>
          {hasCustomOffsets && (
            <button
              type="button"
              className="ghost-btn small-btn"
              title="ドラッグで動かしたカードと枠を自動配置に戻す"
              onClick={() => {
                setOffsets({});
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
            focusedId={focusedNodeId}
            draggingId={draggingId}
            onHover={handleHover}
            onBoxPointerDown={handleBoxPointerDown}
            onToggleGroup={toggleGroup}
            onToggleMembers={toggleMembers}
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
