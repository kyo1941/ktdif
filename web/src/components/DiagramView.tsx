import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type {
  AnalysisState,
  CallGraphDiagram,
  ClassDiagram,
  DiagramKind,
  DiagramResult,
  DiagramSide,
  SequenceDiagram,
  SourcePosition,
  SourceRevision,
} from '../api';
import {
  layoutCallGraph,
  layoutClassDiagram,
  layoutSequenceDiagram,
} from '../lib/diagramLayout';
import { isEditableTarget, resolveDiagramZoomAction } from '../lib/diagramShortcuts';

export interface DiagramInspectTarget {
  source: SourceRevision;
  position: SourcePosition;
  side: DiagramSide;
  symbol: string;
}

interface DiagramViewProps {
  kind: DiagramKind;
  side: DiagramSide;
  revision: string | null;
  hasKotlinFiles: boolean;
  analysisState?: { status: AnalysisState['status']; detail: string; progress?: number };
  statusSynced: boolean;
  warmPending: boolean;
  loading: boolean;
  error: string;
  diagram: DiagramResult | null;
  focusedNodeId: string | null;
  onWarmNow: () => void;
  onRetry: () => void;
  onInspect: (target: DiagramInspectTarget) => void;
}

const kindLabels: Record<DiagramKind, string> = {
  class: 'クラス図',
  callGraph: 'コールグラフ',
  sequence: 'シーケンス図',
};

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
  hoveredId,
  focusedId,
  onHover,
  onInspect,
}: {
  diagram: ClassDiagram;
  hoveredId: string | null;
  focusedId: string | null;
  onHover: (id: string | null) => void;
  onInspect: (target: DiagramInspectTarget) => void;
}) {
  const layout = useMemo(() => layoutClassDiagram(diagram), [diagram]);

  const connectedNodes = useMemo(() => {
    if (!hoveredId) return null;
    const set = new Set<string>([hoveredId]);
    for (const edge of diagram.edges) {
      if (edge.from === hoveredId) set.add(edge.to);
      if (edge.to === hoveredId) set.add(edge.from);
    }
    return set;
  }, [diagram.edges, hoveredId]);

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
        <marker id="kt-arrow-depends" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto">
          <path d="M 1 1.5 L 9 5 L 1 8.5" className="diagram-marker-open" />
        </marker>
      </defs>

      <g className="diagram-edges">
        {layout.edges.map(({ edge, path, labelX, labelY }) => {
          const highlighted = hoveredId ? (edge.from === hoveredId || edge.to === hoveredId) : false;
          const dimmed = Boolean(hoveredId && !highlighted);
          const markerEnd = edge.kind === 'extends'
            ? 'url(#kt-arrow-extends)'
            : edge.kind === 'implements'
              ? 'url(#kt-arrow-implements)'
              : 'url(#kt-arrow-depends)';
          return (
            <g
              key={edge.id}
              className={`diagram-edge kind-${edge.kind}${highlighted ? ' highlighted' : ''}${dimmed ? ' dimmed' : ''}`}
            >
              <path d={path} fill="none" markerEnd={markerEnd} />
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
          const badge = statusBadgeLabel(node.status);
          const propsY = box.y + box.headerHeight;
          const methodsY = propsY + box.propsHeight;
          const maxMemberChars = Math.max(18, Math.floor((box.width - 28) / 6.7));

          return (
            <g
              key={node.id}
              className={`diagram-class-node status-${node.status}${dimmed ? ' dimmed' : ''}${isFocused ? ' focused' : ''}`}
              onMouseEnter={() => onHover(node.id)}
              onMouseLeave={() => onHover(null)}
              onClick={event => {
                event.stopPropagation();
                onInspect({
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
                    >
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
                    >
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

function CallGraphSvg({
  diagram,
  hoveredId,
  focusedId,
  onHover,
  onInspect,
}: {
  diagram: CallGraphDiagram;
  hoveredId: string | null;
  focusedId: string | null;
  onHover: (id: string | null) => void;
  onInspect: (target: DiagramInspectTarget) => void;
}) {
  const layout = useMemo(() => layoutCallGraph(diagram), [diagram]);

  const connectedNodes = useMemo(() => {
    if (!hoveredId) return null;
    const set = new Set<string>([hoveredId]);
    for (const edge of diagram.edges) {
      if (edge.from === hoveredId) set.add(edge.to);
      if (edge.to === hoveredId) set.add(edge.from);
    }
    return set;
  }, [diagram.edges, hoveredId]);

  return (
    <svg
      className="diagram-svg"
      width={layout.width}
      height={layout.height}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="img"
      aria-label="Kotlin コールグラフ"
    >
      <defs>
        <marker id="kt-call-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M 1 1.5 L 9 5 L 1 8.5 Z" className="diagram-marker-solid" />
        </marker>
        <marker id="kt-call-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M 1 1.5 L 9 5 L 1 8.5 Z" className="diagram-marker-accent" />
        </marker>
      </defs>

      <g className="diagram-columns">
        {layout.columns.map(col => (
          <text key={col.role} x={col.x + col.width / 2} y={40} textAnchor="middle" className="diagram-col-title">
            {col.title}
          </text>
        ))}
      </g>

      <g className="diagram-edges">
        {layout.edges.map(({ edge, path }) => {
          const highlighted = hoveredId ? (edge.from === hoveredId || edge.to === hoveredId) : false;
          const dimmed = Boolean(hoveredId && !highlighted);
          return (
            <path
              key={edge.id}
              d={path}
              fill="none"
              className={`diagram-call-edge${highlighted ? ' highlighted' : ''}${dimmed ? ' dimmed' : ''}`}
              markerEnd={highlighted ? 'url(#kt-call-arrow-active)' : 'url(#kt-call-arrow)'}
            />
          );
        })}
      </g>

      <g className="diagram-nodes">
        {layout.nodes.map(box => {
          const { node } = box;
          const dimmed = Boolean(connectedNodes && !connectedNodes.has(node.id));
          const isFocused = focusedId === node.id;
          const badge = statusBadgeLabel(node.status);
          return (
            <g
              key={node.id}
              className={`diagram-call-node role-${node.role} status-${node.status}${dimmed ? ' dimmed' : ''}${isFocused ? ' focused' : ''}`}
              onMouseEnter={() => onHover(node.id)}
              onMouseLeave={() => onHover(null)}
              onClick={event => {
                event.stopPropagation();
                onInspect({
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
              <text x={box.x + 12} y={box.y + 19} className="diagram-call-container">
                {truncateSvgText(node.container, 24)}
              </text>
              {badge && (
                <text x={box.x + box.width - 10} y={box.y + 19} textAnchor="end" className={`diagram-status-tag status-${node.status}`}>
                  {badge}
                </text>
              )}
              <text x={box.x + 12} y={box.y + 39} className="diagram-call-fn">
                {truncateSvgText(`${node.name}()`, 26)}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}

function SequenceDiagramSvg({
  diagram,
  focusedId,
  onInspect,
}: {
  diagram: SequenceDiagram;
  focusedId: string | null;
  onInspect: (target: DiagramInspectTarget) => void;
}) {
  const layout = useMemo(() => layoutSequenceDiagram(diagram), [diagram]);

  return (
    <svg
      className="diagram-svg"
      width={layout.width}
      height={layout.height}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="img"
      aria-label="Kotlin シーケンス図"
    >
      <defs>
        <marker id="kt-seq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto">
          <path d="M 1 1.5 L 9 5 L 1 8.5 Z" className="diagram-marker-accent" />
        </marker>
      </defs>

      {/* Lifelines */}
      <g className="diagram-lifelines">
        {layout.participants.map(p => (
          <line
            key={`line-${p.participant.id}`}
            x1={p.centerX}
            y1={layout.lifelineTop}
            x2={p.centerX}
            y2={layout.lifelineBottom}
            className="diagram-lifeline"
          />
        ))}
      </g>

      {/* Participant headers */}
      <g className="diagram-participants">
        {layout.participants.map(p => {
          const isFocused = focusedId === p.participant.id;
          return (
            <g
              key={p.participant.id}
              className={`diagram-participant status-${p.participant.status}${isFocused ? ' focused' : ''}`}
              onClick={event => {
                event.stopPropagation();
                onInspect({
                  source: { revision: diagram.revision, path: p.participant.path },
                  position: { line: p.participant.line, character: p.participant.character },
                  side: diagram.side,
                  symbol: p.participant.name,
                });
              }}
            >
              <rect x={p.x} y={26} width={p.width} height={p.height} rx={8} className="diagram-card-bg" />
              <text x={p.centerX} y={p.participant.sublabel ? 47 : 54} textAnchor="middle" className="diagram-node-title">
                {truncateSvgText(p.participant.name, 19)}
              </text>
              {p.participant.sublabel && (
                <text x={p.centerX} y={63} textAnchor="middle" className="diagram-node-pkg">
                  {truncateSvgText(p.participant.sublabel, 22)}
                </text>
              )}
            </g>
          );
        })}
      </g>

      {/* Sequence steps */}
      <g className="diagram-seq-steps">
        {layout.steps.map(({ step, index, y, x1, x2, labelX, labelY }) => {
          const activationOffset = Math.min(2, step.depth) * 4;
          const arrowPath = step.selfCall
            ? `M ${x1 + activationOffset} ${y} L ${x1 + activationOffset + 42} ${y} L ${x1 + activationOffset + 42} ${y + 22} L ${x1 + activationOffset + 6} ${y + 22}`
            : `M ${x1} ${y} L ${x2 > x1 ? x2 - 6 : x2 + 6} ${y}`;

          return (
            <g
              key={step.id}
              className={`diagram-seq-step depth-${Math.min(3, step.depth)}`}
              onClick={event => {
                event.stopPropagation();
                onInspect({
                  source: { revision: diagram.revision, path: step.targetPath },
                  position: { line: step.targetLine, character: step.targetCharacter },
                  side: diagram.side,
                  symbol: step.label.replace(/\(\)$/, ''),
                });
              }}
            >
              {/* Target activation bar */}
              <rect
                x={x2 - 4 + activationOffset}
                y={y - 4}
                width={8}
                height={step.selfCall ? 28 : 20}
                rx={2}
                className="diagram-activation-bar"
              />
              <path
                d={arrowPath}
                fill="none"
                className="diagram-seq-arrow"
                markerEnd="url(#kt-seq-arrow)"
              />
              <text
                x={step.selfCall ? labelX + 4 : labelX}
                y={labelY}
                textAnchor={step.selfCall ? 'start' : 'middle'}
                className="diagram-seq-label"
              >
                {`${index}. ${truncateSvgText(step.label, 28)}`}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}

export function DiagramView({
  kind,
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
}: DiagramViewProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ scale: 1, x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const dragStartRef = useRef<{ clientX: number; clientY: number; ox: number; oy: number } | null>(null);
  const isMac = useMemo(
    () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent),
    [],
  );
  const modLabel = isMac ? '⌘' : 'Ctrl+';

  const dims = useMemo(() => {
    if (!diagram) return { width: 640, height: 320 };
    if (diagram.kind === 'class') {
      const l = layoutClassDiagram(diagram);
      return { width: l.width, height: l.height };
    }
    if (diagram.kind === 'callGraph') {
      const l = layoutCallGraph(diagram);
      return { width: l.width, height: l.height };
    }
    const l = layoutSequenceDiagram(diagram);
    return { width: l.width, height: l.height };
  }, [diagram]);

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
    const x = el ? Math.max(24, Math.round((el.clientWidth - dims.width) / 2)) : 24;
    setViewport({ scale: 1, x, y: 20 });
  }, [dims.width]);

  const fitToView = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const vw = el.clientWidth;
    const vh = el.clientHeight;
    if (!vw || !vh) return;
    const pad = 28;
    const fitScale = Math.min(1, Math.max(0.45, Math.min((vw - pad * 2) / dims.width, (vh - pad * 2) / dims.height)));
    const x = Math.round((vw - dims.width * fitScale) / 2);
    const y = Math.max(16, Math.round((vh - dims.height * fitScale) / 2));
    setViewport({ scale: Number(fitScale.toFixed(2)), x, y });
  }, [dims.height, dims.width]);

  useEffect(() => {
    setHoveredId(null);
    if (!diagram) return;
    const raf = window.requestAnimationFrame(() => fitToView());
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
    (diagram.kind === 'sequence' ? diagram.participants.length > 0 : diagram.nodes.length > 0),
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
      // Regular trackpad/wheel pans smoothly inside the canvas.
      setViewport(prev => ({
        ...prev,
        x: prev.x - event.deltaX,
        y: prev.y - event.deltaY,
      }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [hasRenderableDiagram, zoomAt]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('.diagram-class-node, .diagram-call-node, .diagram-participant, .diagram-seq-step, button')) {
      return;
    }
    setDragging(true);
    dragStartRef.current = {
      clientX: event.clientX,
      clientY: event.clientY,
      ox: viewport.x,
      oy: viewport.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current;
    if (!start) return;
    setViewport(prev => ({
      ...prev,
      x: start.ox + (event.clientX - start.clientX),
      y: start.oy + (event.clientY - start.clientY),
    }));
  };

  const handlePointerUp = () => {
    setDragging(false);
    dragStartRef.current = null;
  };

  if (!hasKotlinFiles || !revision) {
    return (
      <div className="diagram-empty-state">
        <h2>{side === 'before' ? '変更前' : '変更後'}に Kotlin ファイルがありません</h2>
        <p>クラス図・コールグラフ・シーケンス図は、diff に含まれる Kotlin ファイルから生成されます。</p>
      </div>
    );
  }

  const status = analysisState?.status ?? 'idle';
  if (!statusSynced || (status === 'idle' && warmPending)) {
    return (
      <div className="diagram-empty-state">
        <h2>Kotlin LSP を準備中…</h2>
        <p>{side === 'before' ? '変更前' : '変更後'}リビジョンの解析を準備しています。完了すると{kindLabels[kind]}を自動で生成します。</p>
        <div className="diagram-wait-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={8}>
          <div className="diagram-wait-fill" style={{ width: '8%' }} />
        </div>
      </div>
    );
  }

  if (status === 'idle') {
    return (
      <div className="diagram-empty-state">
        <h2>Kotlin LSP の解析が必要です</h2>
        <p>{side === 'before' ? '変更前' : '変更後'}リビジョンの Kotlin LSP 解析が完了すると、{kindLabels[kind]}を自動で生成します。</p>
        <button type="button" className="primary" onClick={onWarmNow}>
          Kotlin 解析を開始する
        </button>
      </div>
    );
  }

  if (status === 'queued' || status === 'preparing') {
    const pct = status === 'preparing' ? Math.max(8, analysisState?.progress ?? 10) : 0;
    return (
      <div className="diagram-empty-state">
        <h2>Kotlin LSP を解析中…</h2>
        <p>{analysisState?.detail || 'Gradle プロジェクトを取り込んでいます。完了すると自動で図を生成します。'}</p>
        <div className="diagram-wait-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <div className="diagram-wait-fill" style={{ width: `${pct}%` }} />
        </div>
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
        <h2>{kindLabels[kind]}を生成中…</h2>
        <p>Kotlin LSP からシンボル・階層・呼び出し関係を取得しています。</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="diagram-empty-state">
        <h2>図の生成に失敗しました</h2>
        <p>{error}</p>
        <button type="button" className="primary" onClick={onRetry}>
          再試行
        </button>
      </div>
    );
  }

  if (!diagram) return null;

  const isEmpty = diagram.kind === 'sequence'
    ? diagram.participants.length === 0
    : diagram.nodes.length === 0;

  if (isEmpty) {
    return (
      <div className="diagram-empty-state">
        <h2>表示できる{kindLabels[kind]}の要素が見つかりませんでした</h2>
        <p>この diff 範囲に変更された Kotlin の{kind === 'class' ? '型定義' : '関数・メソッド'}が含まれていません。</p>
      </div>
    );
  }

  return (
    <div className="diagram-shell">
      <div className="diagram-toolbar">
        <div className="diagram-toolbar-left">
          <strong className="diagram-toolbar-title">{kindLabels[diagram.kind]}</strong>
          <span className={`side-badge ${diagram.side}`}>
            {diagram.side === 'before' ? '変更前' : '変更後'}
          </span>
          <span className="diagram-toolbar-meta">
            {diagram.kind === 'sequence'
              ? `${diagram.participants.length} クラス · ${diagram.steps.length} ステップ`
              : `${diagram.nodes.length} ノード · ${diagram.edges.length} 関連`}
          </span>
          {diagram.warnings.length > 0 && (
            <span className="diagram-warning-pill" title={diagram.warnings.join('\n')}>
              一部省略
            </span>
          )}
        </div>
        <div className="diagram-toolbar-right">
          <span className="diagram-hint">ドラッグで移動 · +/−/0/F でズーム · クリックでコード表示</span>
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
              title={`拡大 (+ / ${modLabel}+)`}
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
        className={`diagram-canvas${dragging ? ' dragging' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div
          className="diagram-stage"
          style={{ transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})` }}
        >
          {diagram.kind === 'class' && (
            <ClassDiagramSvg
              diagram={diagram}
              hoveredId={hoveredId}
              focusedId={focusedNodeId}
              onHover={setHoveredId}
              onInspect={onInspect}
            />
          )}
          {diagram.kind === 'callGraph' && (
            <CallGraphSvg
              diagram={diagram}
              hoveredId={hoveredId}
              focusedId={focusedNodeId}
              onHover={setHoveredId}
              onInspect={onInspect}
            />
          )}
          {diagram.kind === 'sequence' && (
            <SequenceDiagramSvg
              diagram={diagram}
              focusedId={focusedNodeId}
              onInspect={onInspect}
            />
          )}
        </div>
      </div>
    </div>
  );
}
