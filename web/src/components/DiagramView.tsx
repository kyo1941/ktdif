import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type {
  ClassDiagram,
  DiagramSide,
  SourcePosition,
  SourceRevision,
} from '../api';
import type { RevisionAnalysisState } from '../hooks/useAnalysis';
import { layoutClassDiagram } from '../lib/diagramLayout';
import type { ClassDiagramLayout } from '../lib/diagramLayout';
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

function truncateSvgText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(1, maxChars - 1)) + '…';
}

function statusBadgeLabel(status: 'added' | 'modified' | 'deleted' | 'context'): string | null {
  if (status === 'added') return '追加';
  if (status === 'modified') return '変更';
  if (status === 'deleted') return '削除';
  return null;
}

function ClassDiagramSvg({
  diagram,
  layout,
  hoveredId,
  focusedId,
  draggingNodeId,
  onHover,
  onNodePointerDown,
  onInspect,
  onJumpToDiff,
}: {
  diagram: ClassDiagram;
  layout: ClassDiagramLayout;
  hoveredId: string | null;
  focusedId: string | null;
  draggingNodeId: string | null;
  onHover: (id: string | null) => void;
  onNodePointerDown: (nodeId: string, event: ReactPointerEvent<SVGGElement>) => void;
  onInspect: (target: DiagramInspectTarget) => void;
  onJumpToDiff: (target: DiagramInspectTarget) => void;
}) {
  const connectedNodes = useMemo(() => {
    if (!hoveredId) return null;
    const set = new Set<string>([hoveredId]);
    for (const { edge } of layout.edges) {
      if (edge.from === hoveredId) set.add(edge.to);
      if (edge.to === hoveredId) set.add(edge.from);
    }
    return set;
  }, [hoveredId, layout.edges]);

  return (
    <svg
      className="diagram-svg"
      width={layout.width}
      height={layout.height}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="img"
      aria-label="Kotlin クラス図"
    >
      <defs>
        <marker id="kt-arrow-extends" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="10" markerHeight="10" orient="auto">
          <path d="M 1 1 L 11 6 L 1 11 Z" className="diagram-marker-hollow" />
        </marker>
        <marker id="kt-arrow-implements" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="10" markerHeight="10" orient="auto">
          <path d="M 1 1 L 11 6 L 1 11 Z" className="diagram-marker-hollow" />
        </marker>
        <marker id="kt-marker-nested" viewBox="0 0 12 12" refX="6" refY="6" markerWidth="10" markerHeight="10" orient="auto">
          <circle cx="6" cy="6" r="4.5" className="diagram-marker-hollow" />
          <path d="M 6 3.5 L 6 8.5 M 3.5 6 L 8.5 6" className="diagram-marker-open" />
        </marker>
        <marker id="kt-arrow-depends" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto">
          <path d="M 1 1.5 L 9 5 L 1 8.5" className="diagram-marker-open" />
        </marker>
      </defs>

      <g className="diagram-groups">
        {layout.groups.map(group => (
          <g key={group.id} className={`diagram-group kind-${group.kind}`}>
            <rect
              x={group.x}
              y={group.y}
              width={group.width}
              height={group.height}
              rx={14}
              className="diagram-group-bg"
            />
            <text x={group.x + 14} y={group.y + 20} className="diagram-group-label">
              {group.label}
            </text>
          </g>
        ))}
      </g>

      <g className="diagram-edges">
        {layout.edges.map(({ edge, path, labelX, labelY }) => {
          const highlighted = hoveredId ? (edge.from === hoveredId || edge.to === hoveredId) : false;
          const dimmed = Boolean(hoveredId && !highlighted);
          const markerEnd = edge.kind === 'extends'
            ? 'url(#kt-arrow-extends)'
            : edge.kind === 'implements'
              ? 'url(#kt-arrow-implements)'
              : edge.kind === 'nested'
                ? undefined
                : 'url(#kt-arrow-depends)';
          const markerStart = edge.kind === 'nested' ? 'url(#kt-marker-nested)' : undefined;
          return (
            <g
              key={edge.id}
              className={`diagram-edge kind-${edge.kind}${highlighted ? ' highlighted' : ''}${dimmed ? ' dimmed' : ''}`}
            >
              <path d={path} fill="none" markerStart={markerStart} markerEnd={markerEnd} />
              {edge.label && (
                <text x={labelX} y={labelY} textAnchor="middle" className="diagram-edge-label">
                  {truncateSvgText(edge.label, 18)}
                </text>
              )}
            </g>
          );
        })}
      </g>

      <g className="diagram-nodes">
        {layout.nodes.map(box => {
          const { node } = box;
          const dimmed = Boolean(connectedNodes && !connectedNodes.has(node.id));
          const isFocused = focusedId === node.id;
          const isDragging = draggingNodeId === node.id;
          const badge = statusBadgeLabel(node.status);
          const propsY = box.y + box.headerHeight;
          const methodsY = propsY + box.propsHeight;
          const maxMemberChars = Math.max(18, Math.floor((box.width - 28) / 6.7));

          return (
            <g
              key={node.id}
              className={`diagram-class-node status-${node.status}${dimmed ? ' dimmed' : ''}${isFocused ? ' focused' : ''}${isDragging ? ' dragging' : ''}`}
              onPointerDown={event => onNodePointerDown(node.id, event)}
              onMouseEnter={() => {
                if (!draggingNodeId) onHover(node.id);
              }}
              onMouseLeave={() => {
                if (!draggingNodeId) onHover(null);
              }}
              onClick={event => {
                event.stopPropagation();
                onInspect({
                  source: { revision: diagram.revision, path: node.path },
                  position: { line: node.line, character: node.character },
                  side: diagram.side,
                  symbol: node.name,
                });
              }}
              onContextMenu={event => {
                event.preventDefault();
                event.stopPropagation();
                onJumpToDiff({
                  source: { revision: diagram.revision, path: node.path },
                  position: { line: node.line, character: node.character },
                  side: diagram.side,
                  symbol: node.name,
                });
              }}
            >
              <rect
                x={box.x}
                y={box.y}
                width={box.width}
                height={box.height}
                rx={8}
                className="diagram-card-bg"
              />
              <path
                d={`M ${box.x} ${box.y + 8} Q ${box.x} ${box.y} ${box.x + 8} ${box.y} L ${box.x + box.width - 8} ${box.y} Q ${box.x + box.width} ${box.y} ${box.x + box.width} ${box.y + 8} L ${box.x + box.width} ${box.y + box.headerHeight} L ${box.x} ${box.y + box.headerHeight} Z`}
                className="diagram-card-header"
              />
              <text x={box.x + 12} y={box.y + 16} className="diagram-stereotype">
                {`«${node.stereotype}»`}
              </text>
              {badge && (
                <text x={box.x + box.width - 10} y={box.y + 16} textAnchor="end" className={`diagram-status-tag status-${node.status}`}>
                  {badge}
                </text>
              )}
              <text x={box.x + 12} y={box.y + 34} className="diagram-node-title">
                {truncateSvgText(node.name, Math.floor((box.width - 24) / 7.8))}
              </text>
              {node.packageName && (
                <text x={box.x + 12} y={box.y + 47} className="diagram-node-pkg">
                  {truncateSvgText(node.packageName.split('.').slice(-2).join('.'), Math.floor((box.width - 24) / 6.2))}
                </text>
              )}

              {node.properties.length > 0 && (
                <>
                  <line x1={box.x} y1={propsY} x2={box.x + box.width} y2={propsY} className="diagram-divider" />
                  {node.properties.map((prop, idx) => (
                    <g
                      key={`p-${idx}`}
                      className={`diagram-member${prop.changed ? ' changed' : ''}`}
                      onClick={event => {
                        event.stopPropagation();
                        onInspect({
                          source: { revision: diagram.revision, path: node.path },
                          position: { line: prop.line, character: prop.character },
                          side: diagram.side,
                          symbol: prop.name,
                        });
                      }}
                      onContextMenu={event => {
                        event.preventDefault();
                        event.stopPropagation();
                        onJumpToDiff({
                          source: { revision: diagram.revision, path: node.path },
                          position: { line: prop.line, character: prop.character },
                          side: diagram.side,
                          symbol: prop.name,
                        });
                      }}
                    >
                      <rect
                        x={box.x + 2}
                        y={propsY + 4 + idx * 19}
                        width={box.width - 4}
                        height={18}
                        fill="transparent"
                      />
                      {prop.changed && (
                        <circle cx={box.x + 9} cy={propsY + 14 + idx * 19} r={2.5} className={`diagram-member-dot status-${node.status}`} />
                      )}
                      <text x={box.x + 16} y={propsY + 18 + idx * 19} className="diagram-member-text">
                        {truncateSvgText(prop.signature, maxMemberChars)}
                      </text>
                    </g>
                  ))}
                </>
              )}

              {node.methods.length > 0 && (
                <>
                  <line x1={box.x} y1={methodsY} x2={box.x + box.width} y2={methodsY} className="diagram-divider" />
                  {node.methods.map((method, idx) => (
                    <g
                      key={`m-${idx}`}
                      className={`diagram-member${method.changed ? ' changed' : ''}`}
                      onClick={event => {
                        event.stopPropagation();
                        onInspect({
                          source: { revision: diagram.revision, path: node.path },
                          position: { line: method.line, character: method.character },
                          side: diagram.side,
                          symbol: method.name,
                        });
                      }}
                      onContextMenu={event => {
                        event.preventDefault();
                        event.stopPropagation();
                        onJumpToDiff({
                          source: { revision: diagram.revision, path: node.path },
                          position: { line: method.line, character: method.character },
                          side: diagram.side,
                          symbol: method.name,
                        });
                      }}
                    >
                      <rect
                        x={box.x + 2}
                        y={methodsY + 4 + idx * 19}
                        width={box.width - 4}
                        height={18}
                        fill="transparent"
                      />
                      {method.changed && (
                        <circle cx={box.x + 9} cy={methodsY + 14 + idx * 19} r={2.5} className={`diagram-member-dot status-${node.status}`} />
                      )}
                      <text x={box.x + 16} y={methodsY + 18 + idx * 19} className="diagram-member-text">
                        {truncateSvgText(method.signature, maxMemberChars)}
                      </text>
                    </g>
                  ))}
                </>
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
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
  onRetry,
  onInspect,
  onJumpToDiff,
}: DiagramViewProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ scale: 1, x: 0, y: 0 });
  const [draggingCanvas, setDraggingCanvas] = useState(false);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [modPressed, setModPressed] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [showDepends, setShowDepends] = useState(true);
  const [nodeOffsets, setNodeOffsets] = useState<Record<string, { dx: number; dy: number }>>({});

  const viewportScaleRef = useRef(1);
  viewportScaleRef.current = viewport.scale;
  const canvasDragRef = useRef<{ clientX: number; clientY: number; ox: number; oy: number } | null>(null);
  const nodeDragRef = useRef<{
    nodeId: string;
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

  const layout = useMemo(
    () => (diagram ? layoutClassDiagram(diagram, { showDepends, nodeOffsets }) : null),
    [diagram, nodeOffsets, showDepends],
  );
  const layoutDimsRef = useRef({ width: 640, height: 320 });
  if (layout) {
    layoutDimsRef.current = { width: layout.width, height: layout.height };
  }

  const dependsCount = useMemo(
    () => (diagram ? diagram.edges.filter(e => e.kind === 'depends').length : 0),
    [diagram],
  );
  const hasNestedEdges = useMemo(
    () => (diagram ? diagram.edges.some(e => e.kind === 'nested') : false),
    [diagram],
  );
  const hasCustomOffsets = Object.keys(nodeOffsets).length > 0;

  const zoomAt = useCallback((computeNextScale: (prevScale: number) => number, anchor?: { x: number; y: number }) => {
    const el = viewportRef.current;
    const ax = anchor ? anchor.x : (el ? el.clientWidth / 2 : 0);
    const ay = anchor ? anchor.y : (el ? el.clientHeight / 2 : 0);
    setViewport(prev => {
      const nextScale = Number(Math.min(2.5, Math.max(0.35, computeNextScale(prev.scale))).toFixed(2));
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
    zoomAt(prev => prev + 0.15);
  }, [zoomAt]);

  const zoomOut = useCallback(() => {
    zoomAt(prev => prev - 0.15);
  }, [zoomAt]);

  const resetZoom = useCallback(() => {
    const el = viewportRef.current;
    const x = el ? Math.max(24, Math.round((el.clientWidth - layoutDimsRef.current.width) / 2)) : 24;
    setViewport({ scale: 1, x, y: 20 });
  }, []);

  const fitToView = useCallback((mode: 'initial' | 'all' = 'all') => {
    const el = viewportRef.current;
    if (!el) return;
    const vw = el.clientWidth;
    const vh = el.clientHeight;
    if (!vw || !vh) return;
    const dims = layoutDimsRef.current;
    const pad = 28;
    const rawFit = Math.min((vw - pad * 2) / dims.width, (vh - pad * 2) / dims.height);

    // On initial load of a wide horizontal diagram, keep a readable zoom level from the left edge
    // instead of shrinking cards down to unreadable thumbnails; explicit `F` / 全体表示 fits everything.
    if (mode === 'initial' && rawFit < 0.65) {
      const comfortableScale = Math.min(1, Math.max(0.68, (vh - pad * 2) / dims.height));
      const y = Math.max(16, Math.round((vh - dims.height * comfortableScale) / 2));
      setViewport({ scale: Number(comfortableScale.toFixed(2)), x: 24, y });
      return;
    }

    const fitScale = Math.min(1, Math.max(0.25, rawFit));
    const x = Math.round((vw - dims.width * fitScale) / 2);
    const y = Math.max(16, Math.round((vh - dims.height * fitScale) / 2));
    setViewport({ scale: Number(fitScale.toFixed(2)), x, y });
  }, []);

  useEffect(() => {
    setHoveredId(null);
    setNodeOffsets({});
    setDraggingNodeId(null);
    nodeDragRef.current = null;
    if (!diagram) return;
    const raf = window.requestAnimationFrame(() => fitToView('initial'));
    return () => window.cancelAnimationFrame(raf);
  }, [diagram, fitToView]);

  const hasRenderableDiagram = Boolean(
    hasKotlinFiles &&
    revision &&
    statusSynced &&
    analysisState?.status === 'ready' &&
    !loading &&
    !error &&
    diagram &&
    layout &&
    layout.nodes.length > 0,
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
      if (nodeDragRef.current && !nodeDragRef.current.moved) {
        nodeDragRef.current = null;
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

  const handleNodePointerDown = useCallback((nodeId: string, event: ReactPointerEvent<SVGGElement>) => {
    const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (event.button !== 0 || !mod) return;
    event.stopPropagation();
    const existing = nodeOffsets[nodeId] ?? { dx: 0, dy: 0 };
    nodeDragRef.current = {
      nodeId,
      startX: event.clientX,
      startY: event.clientY,
      baseDx: existing.dx,
      baseDy: existing.dy,
      moved: false,
    };
    // Defer setPointerCapture until actual movement (>= 4px) so Cmd+click without drag doesn't hijack events.
  }, [isMac, nodeOffsets]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.ctrlKey) return;
    const target = event.target as HTMLElement;
    if (target.closest('.diagram-class-node, button')) {
      return;
    }
    setDraggingCanvas(true);
    canvasDragRef.current = {
      clientX: event.clientX,
      clientY: event.clientY,
      ox: viewport.x,
      oy: viewport.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const nodeDrag = nodeDragRef.current;
    if (nodeDrag) {
      const dxScreen = event.clientX - nodeDrag.startX;
      const dyScreen = event.clientY - nodeDrag.startY;
      if (!nodeDrag.moved && Math.hypot(dxScreen, dyScreen) < 4) return;
      if (!nodeDrag.moved) {
        nodeDrag.moved = true;
        viewportRef.current?.setPointerCapture(event.pointerId);
        setDraggingNodeId(nodeDrag.nodeId);
        setHoveredId(nodeDrag.nodeId);
      }
      const scale = viewportScaleRef.current || 1;
      const nextDx = Math.round(nodeDrag.baseDx + dxScreen / scale);
      const nextDy = Math.round(nodeDrag.baseDy + dyScreen / scale);
      setNodeOffsets(prev => ({
        ...prev,
        [nodeDrag.nodeId]: { dx: nextDx, dy: nextDy },
      }));
      return;
    }

    const start = canvasDragRef.current;
    if (!start) return;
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
    if (nodeDragRef.current) {
      if (nodeDragRef.current.moved) {
        suppressNextClickRef.current = true;
        window.requestAnimationFrame(() => {
          suppressNextClickRef.current = false;
        });
      }
      nodeDragRef.current = null;
      setDraggingNodeId(null);
    }
    setDraggingCanvas(false);
    canvasDragRef.current = null;
  };

  const handleInspectSafe = useCallback((target: DiagramInspectTarget) => {
    if (suppressNextClickRef.current) return;
    onInspect(target);
  }, [onInspect]);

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

  if (error) {
    return (
      <div className="diagram-empty-state">
        <h2>クラス図の生成に失敗しました</h2>
        <p>{error}</p>
        <button type="button" className="primary" onClick={onRetry}>
          再試行
        </button>
      </div>
    );
  }

  if (!diagram || !layout) return null;

  if (diagram.nodes.length === 0) {
    return (
      <div className="diagram-empty-state">
        <h2>表示できるクラス・型が見つかりませんでした</h2>
        <p>この diff 範囲に Kotlin の型定義が含まれていません。</p>
      </div>
    );
  }

  return (
    <div className="diagram-shell">
      <div className="diagram-toolbar">
        <div className="diagram-toolbar-left">
          <strong className="diagram-toolbar-title">クラス図</strong>
          <span className={`side-badge ${diagram.side}`}>
            {diagram.side === 'before' ? '変更前' : '変更後'}
          </span>
          <span className="diagram-toolbar-meta">
            {`${layout.nodes.length} クラス · ${layout.edges.length} 関連`}
          </span>
          {dependsCount > 0 && (
            <button
              type="button"
              className={`ghost-btn small-btn diagram-filter-chip${showDepends ? ' active' : ''}`}
              aria-pressed={showDepends}
              title="プロパティ・コンストラクタ経由の参照線を表示 / 非表示"
              onClick={() => setShowDepends(prev => !prev)}
            >
              {`参照 (${dependsCount})`}
            </button>
          )}
          {diagram.warnings.length > 0 && (
            <span className="diagram-warning-pill" title={diagram.warnings.join('\n')}>
              一部省略
            </span>
          )}
        </div>
        <div className="diagram-toolbar-right">
          <span className="diagram-hint">{`左クリック: コード · 右クリック: 差分 · ${modLabel}ドラッグ: カード移動 · ;/−/0/F: ズーム`}</span>
          {hasCustomOffsets && (
            <button
              type="button"
              className="ghost-btn small-btn"
              title="ドラッグで動かしたカードを自動配置に戻す"
              onClick={() => {
                setNodeOffsets({});
                window.requestAnimationFrame(() => fitToView('initial'));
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
              onClick={() => fitToView('all')}
            >
              全体表示
            </button>
          </div>
        </div>
      </div>

      <div
        ref={viewportRef}
        className={`diagram-canvas${draggingCanvas || draggingNodeId ? ' dragging' : ''}${modPressed ? ' mod-drag-ready' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div
          className="diagram-stage"
          style={{ transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})` }}
        >
          <ClassDiagramSvg
            diagram={diagram}
            layout={layout}
            hoveredId={hoveredId}
            focusedId={focusedNodeId}
            draggingNodeId={draggingNodeId}
            onHover={setHoveredId}
            onNodePointerDown={handleNodePointerDown}
            onInspect={handleInspectSafe}
            onJumpToDiff={onJumpToDiff}
          />
        </div>

        <div className="diagram-edge-legend" aria-label="矢印の凡例">
          <span className="diagram-edge-legend-item">
            <svg width="26" height="10" viewBox="0 0 26 10" aria-hidden="true">
              <line x1="1" y1="5" x2="17" y2="5" className="legend-line kind-extends" />
              <path d="M 17 1.5 L 25 5 L 17 8.5 Z" className="diagram-marker-hollow" />
            </svg>
            <span>継承</span>
          </span>
          <span className="diagram-edge-legend-item">
            <svg width="26" height="10" viewBox="0 0 26 10" aria-hidden="true">
              <line x1="1" y1="5" x2="17" y2="5" className="legend-line kind-implements" />
              <path d="M 17 1.5 L 25 5 L 17 8.5 Z" className="diagram-marker-hollow" />
            </svg>
            <span>実装</span>
          </span>
          {hasNestedEdges && (
            <span className="diagram-edge-legend-item">
              <svg width="26" height="10" viewBox="0 0 26 10" aria-hidden="true">
                <circle cx="5.5" cy="5" r="4" className="diagram-marker-hollow" />
                <path d="M 5.5 2.8 L 5.5 7.2 M 3.3 5 L 7.7 5" className="diagram-marker-open" />
                <line x1="9.5" y1="5" x2="25" y2="5" className="legend-line kind-nested" />
              </svg>
              <span>内部型</span>
            </span>
          )}
          <span className={`diagram-edge-legend-item${!showDepends ? ' is-off' : ''}`}>
            <svg width="26" height="10" viewBox="0 0 26 10" aria-hidden="true">
              <line x1="1" y1="5" x2="23" y2="5" className="legend-line kind-depends" />
              <path d="M 17.5 1.8 L 24 5 L 17.5 8.2" className="diagram-marker-open" />
            </svg>
            <span>参照</span>
          </span>
        </div>
      </div>
    </div>
  );
}
