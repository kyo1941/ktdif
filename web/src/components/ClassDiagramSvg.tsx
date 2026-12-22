import { memo } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import type { ClassDiagramEdge, ClassDiagramEdgeKind, ClassDiagramMember, ClassDiagramNode, MemberVisibility } from '../api';
import {
  CARD_HEADER_HEIGHT,
  FOLDED_FRAME_LABEL_SIZE,
  FRAME_HEADER_HEIGHT,
  FRAME_LABEL_SIZE,
  MEMBER_HEIGHT,
  labelPoint,
  largestLabelSize,
  roundedPath,
  truncateToColumns,
} from '../lib/diagramLayout';
import type { ClassDiagramLayout, PositionedBundle, PositionedCard, PositionedEdge, PositionedFrame } from '../lib/diagramLayout';

export const RELATION_LABELS: Record<ClassDiagramEdgeKind, string> = {
  extends: '継承',
  implements: '実装',
  nested: '内部型',
  holds: '保持',
  signature: '引数・戻り値',
  uses: '利用',
};

const VISIBILITY_SIGNS: Record<MemberVisibility, string> = {
  public: '+',
  internal: '~',
  protected: '#',
  private: '−',
};

const STATUS_LABELS: Partial<Record<ClassDiagramNode['status'], string>> = {
  added: '追加',
  modified: '変更',
  deleted: '削除',
};

export interface DiagramLocation {
  node: ClassDiagramNode;
  line: number;
  character: number;
  symbol: string;
}

interface ClassDiagramSvgProps {
  layout: ClassDiagramLayout;
  impliedEdges: PositionedEdge[];
  emphasizedIds: ReadonlySet<string> | null;
  emphasizedCardId: string | null;
  focusedId: string | null;
  centerId: string | null;
  draggingId: string | null;
  onHover: (id: string | null) => void;
  onBoxPointerDown: (id: string, event: ReactPointerEvent<SVGGElement>) => void;
  onToggleGroup: (id: string) => void;
  onToggleMembers: (id: string) => void;
  onConcentrate: (id: string) => void;
  onInspect: (location: DiagramLocation) => void;
  onJumpToDiff: (location: DiagramLocation) => void;
}

function DiagramEdge({
  positioned: { edge, points },
  implied,
  emphasized,
  dimmed,
  nodes,
  onInspect,
}: {
  positioned: PositionedEdge;
  implied: boolean;
  emphasized: boolean;
  dimmed: boolean;
  nodes: ReadonlyMap<string, ClassDiagramNode>;
  onInspect: (location: DiagramLocation) => void;
}) {
  const from = nodes.get(edge.from);
  const to = nodes.get(edge.to);
  if (!from || !to) return null;
  const path = roundedPath(points);
  const label = labelPoint(points);
  const isInheritance = edge.kind === 'extends' || edge.kind === 'implements';
  const via = edge.via.length > 1 ? `${edge.via[0]} ほか${edge.via.length - 1}` : edge.via[0];
  const locatedAt = edge.kind === 'nested' ? to : from;
  return (
    <g
      className={[
        'diagram-edge',
        `kind-${edge.kind}`,
        edge.changed && 'changed',
        implied && 'implied',
        emphasized && 'highlighted',
        dimmed && 'dimmed',
      ].filter(Boolean).join(' ')}
      onClick={event => {
        event.stopPropagation();
        onInspect({ node: locatedAt, line: edge.line, character: edge.character, symbol: to.name });
      }}
    >
      <title>{`${from.name} → ${to.name}\n${RELATION_LABELS[edge.kind]}${edge.via.length ? `: ${edge.via.join(', ')}` : ''}`}</title>
      <path d={path} className="diagram-edge-hit" />
      <path
        d={path}
        className="diagram-edge-line"
        markerStart={edge.kind === 'nested' ? 'url(#kt-marker-nested)' : undefined}
        markerEnd={edge.kind === 'nested' ? undefined : `url(#kt-arrow-${isInheritance ? 'inherits' : 'refers'})`}
      />
      {emphasized && via && (
        <text x={label.x} y={label.y - 5} textAnchor="middle" className="diagram-edge-label">{truncateToColumns(via, 32)}</text>
      )}
    </g>
  );
}

interface GroupFrameProps {
  frame: PositionedFrame;
  dragging: boolean;
  onToggle: (id: string) => void;
  onPointerDown: (id: string, event: ReactPointerEvent<SVGGElement>) => void;
}

function GroupFrame({ frame, dragging, onToggle, onPointerDown }: GroupFrameProps) {
  const { x, y, width, height, folded } = frame;
  const contents = [
    frame.changedCards && `変更 ${frame.changedCards} 型`,
    frame.contextCards && `関連 ${frame.contextCards} 型`,
  ].filter(Boolean).join(' · ');
  const labelStyle = {
    '--label-size': `${folded ? FOLDED_FRAME_LABEL_SIZE : FRAME_LABEL_SIZE}px`,
    '--label-limit': `${largestLabelSize(frame)}px`,
  } as CSSProperties;
  return (
    <g
      className={`diagram-frame${frame.isTest ? ' is-test' : ''}${folded ? ' folded' : ''}${dragging ? ' dragging' : ''}`}
      onPointerDown={event => onPointerDown(frame.id, event)}
    >
      <rect x={x} y={y} width={width} height={height} rx={12} className="diagram-frame-bg" />
      <g
        className="diagram-frame-toggle"
        role="button"
        aria-expanded={!folded}
        onClick={event => {
          event.stopPropagation();
          onToggle(frame.id);
        }}
      >
        <title>{folded ? '開いて型を表示' : '1枚にまとめる'}</title>
        <rect x={x} y={y} width={width} height={folded ? height : FRAME_HEADER_HEIGHT} fill="transparent" />
        <text x={x + 18} y={y + 31} className="diagram-frame-label" style={labelStyle}>{`${folded ? '▸' : '▾'} ${frame.label}`}</text>
        {folded && <text x={x + 18} y={y + 56} className="diagram-frame-contents">{contents}</text>}
      </g>
    </g>
  );
}

function RelationBundle({ bundle }: { bundle: PositionedBundle }) {
  const label = labelPoint(bundle.points);
  const counts = new Map<ClassDiagramEdgeKind, number>();
  for (const { kind } of bundle.edges) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return (
    <g className={`diagram-edge kind-bundle${bundle.edges.some(edge => edge.changed) ? ' changed' : ''}`}>
      <title>{[...counts].map(([kind, count]) => `${RELATION_LABELS[kind]} ${count}`).join('\n')}</title>
      <path d={roundedPath(bundle.points)} className="diagram-edge-hit" />
      <path d={roundedPath(bundle.points)} className="diagram-edge-line" markerEnd="url(#kt-arrow-refers)" />
      <text x={label.x} y={label.y + 4} textAnchor="middle" className="diagram-bundle-count">{bundle.edges.length}</text>
    </g>
  );
}

function MemberRow({
  card,
  member,
  index,
  onInspect,
  onJumpToDiff,
}: {
  card: PositionedCard;
  member: ClassDiagramMember;
  index: number;
  onInspect: (location: DiagramLocation) => void;
  onJumpToDiff: (location: DiagramLocation) => void;
}) {
  const y = card.y + CARD_HEADER_HEIGHT + 6 + index * MEMBER_HEIGHT;
  const location = { node: card.node, line: member.line, character: member.character, symbol: member.name };
  const previous = card.members[index - 1];
  return (
    <g
      className={`diagram-member kind-${member.kind}${member.changed ? ' changed' : ''}`}
      onClick={event => {
        event.stopPropagation();
        onInspect(location);
      }}
      onContextMenu={event => {
        event.preventDefault();
        event.stopPropagation();
        onJumpToDiff(location);
      }}
    >
      <title>{member.signature}</title>
      {previous && previous.kind !== member.kind && (
        <line x1={card.x} y1={y} x2={card.x + card.width} y2={y} className="diagram-divider" />
      )}
      <rect x={card.x + 2} y={y} width={card.width - 4} height={MEMBER_HEIGHT} fill="transparent" />
      {member.changed && <rect x={card.x + 1} y={y + 2} width={3} height={MEMBER_HEIGHT - 4} className={`diagram-member-mark status-${card.node.status}`} />}
      <text x={card.x + 12} y={y + 14} className="diagram-member-sign">
        {member.kind === 'entry' ? '◇' : VISIBILITY_SIGNS[member.visibility]}
      </text>
      <text x={card.x + 26} y={y + 14} className="diagram-member-text">
        {truncateToColumns(member.signature, Math.floor((card.width - 36) / 6.7))}
      </text>
    </g>
  );
}

function CardDetails({ card, onToggleMembers, onInspect, onJumpToDiff }: {
  card: PositionedCard;
  onToggleMembers: (id: string) => void;
  onInspect: (location: DiagramLocation) => void;
  onJumpToDiff: (location: DiagramLocation) => void;
}) {
  const { node } = card;
  const badge = STATUS_LABELS[node.status];
  const hasRows = card.members.length > 0 || card.expandable;
  const toggleY = card.y + CARD_HEADER_HEIGHT + 6 + card.members.length * MEMBER_HEIGHT;
  return (
    <>
      <text x={card.x + 12} y={card.y + 16} className="diagram-stereotype">
        {`«${node.stereotype}»${node.isTest ? ' test' : ''}`}
      </text>
      {badge && (
        <text x={card.x + card.width - 10} y={card.y + 16} textAnchor="end" className={`diagram-status-tag status-${node.status}`}>{badge}</text>
      )}
      <text x={card.x + 12} y={card.y + 33} className="diagram-node-title">{node.name}</text>
      <text x={card.x + 12} y={card.y + 47} className="diagram-node-pkg">
        {truncateToColumns(node.packageName.split('.').slice(-2).join('.'), Math.floor((card.width - 24) / 6.2))}
      </text>
      {hasRows && (
        <line x1={card.x} y1={card.y + CARD_HEADER_HEIGHT} x2={card.x + card.width} y2={card.y + CARD_HEADER_HEIGHT} className="diagram-divider" />
      )}
      {card.members.map((member, index) => (
        <MemberRow
          key={`${member.line}:${member.character}`}
          card={card}
          member={member}
          index={index}
          onInspect={onInspect}
          onJumpToDiff={onJumpToDiff}
        />
      ))}
      {card.expandable && (
        <g
          className="diagram-member-toggle"
          role="button"
          aria-expanded={card.foldedMembers === 0}
          onClick={event => {
            event.stopPropagation();
            onToggleMembers(node.id);
          }}
        >
          <rect x={card.x + 2} y={toggleY} width={card.width - 4} height={MEMBER_HEIGHT} fill="transparent" />
          <text x={card.x + 12} y={toggleY + 14}>
            {card.foldedMembers ? `▸ ほか ${card.foldedMembers} 件` : '▾ 折りたたむ'}
          </text>
        </g>
      )}
    </>
  );
}

function ConcentrateButton({ card, onConcentrate }: { card: PositionedCard; onConcentrate: (id: string) => void }) {
  const x = card.x + card.width - 48;
  const y = card.y + 34;
  return (
    <g
      className="diagram-concentrate"
      role="button"
      onClick={event => {
        event.stopPropagation();
        onConcentrate(card.node.id);
      }}
    >
      <title>この型と隣の型だけを表示 (⌥クリック / Alt+クリックでも可)</title>
      <rect x={x} y={y} width={40} height={17} rx={8.5} />
      <text x={x + 20} y={y + 12.5} textAnchor="middle">集中</text>
    </g>
  );
}

export const ClassDiagramSvg = memo(function ClassDiagramSvg({
  layout,
  impliedEdges,
  emphasizedIds,
  emphasizedCardId,
  focusedId,
  centerId,
  draggingId,
  onHover,
  onBoxPointerDown,
  onToggleGroup,
  onToggleMembers,
  onConcentrate,
  onInspect,
  onJumpToDiff,
}: ClassDiagramSvgProps) {
  const nodes = new Map(layout.cards.map(card => [card.node.id, card.node]));
  const isEmphasized = (edge: ClassDiagramEdge) =>
    emphasizedCardId !== null && (edge.from === emphasizedCardId || edge.to === emphasizedCardId);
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
        <marker id="kt-arrow-inherits" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto">
          <path d="M 1 1 L 11 6 L 1 11 Z" className="diagram-marker-hollow" />
        </marker>
        <marker id="kt-marker-nested" viewBox="0 0 12 12" refX="6" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto">
          <circle cx="6" cy="6" r="4.5" className="diagram-marker-hollow" />
          <path d="M 6 3.5 L 6 8.5 M 3.5 6 L 8.5 6" className="diagram-marker-open" />
        </marker>
        <marker id="kt-arrow-refers" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto">
          <path d="M 1 1.5 L 9 5 L 1 8.5" className="diagram-marker-open" />
        </marker>
      </defs>

      {layout.frames.map(frame => (
        <GroupFrame
          key={frame.id}
          frame={frame}
          dragging={draggingId === frame.id}
          onToggle={onToggleGroup}
          onPointerDown={onBoxPointerDown}
        />
      ))}

      {layout.bundles.map(bundle => <RelationBundle key={bundle.id} bundle={bundle} />)}

      {[...layout.edges]
        .sort((a, b) => Number(isEmphasized(a.edge)) - Number(isEmphasized(b.edge)))
        .map(positioned => (
          <DiagramEdge
            key={positioned.edge.id}
            positioned={positioned}
            implied={false}
            emphasized={isEmphasized(positioned.edge)}
            dimmed={emphasizedCardId !== null && !isEmphasized(positioned.edge)}
            nodes={nodes}
            onInspect={onInspect}
          />
        ))}

      {impliedEdges.map(positioned => (
        <DiagramEdge
          key={positioned.edge.id}
          positioned={positioned}
          implied
          emphasized
          dimmed={false}
          nodes={nodes}
          onInspect={onInspect}
        />
      ))}

      {layout.cards.map(card => {
        const { node } = card;
        const location = { node, line: node.line, character: node.character, symbol: node.name };
        return (
          <g
            key={node.id}
            data-node-id={node.id}
            className={[
              'diagram-class-node',
              `status-${node.status}`,
              node.isTest && 'is-test',
              emphasizedIds && !emphasizedIds.has(node.id) && node.id !== centerId && 'dimmed',
              node.id === centerId && 'is-center',
              focusedId === node.id && 'focused',
              draggingId === node.id && 'dragging',
            ].filter(Boolean).join(' ')}
            onPointerDown={event => onBoxPointerDown(node.id, event)}
            onMouseEnter={() => onHover(node.id)}
            onMouseLeave={() => onHover(null)}
            onClickCapture={event => {
              if (!event.altKey) return;
              event.stopPropagation();
              onConcentrate(node.id);
            }}
            onClick={event => {
              event.stopPropagation();
              onInspect(location);
            }}
            onContextMenu={event => {
              event.preventDefault();
              event.stopPropagation();
              onJumpToDiff(location);
            }}
          >
            <title>{node.name}</title>
            {node.id === centerId && (
              <rect x={card.x} y={card.y} width={card.width} height={card.height} rx={8} className="diagram-center-ring" />
            )}
            <rect x={card.x} y={card.y} width={card.width} height={card.height} rx={8} className="diagram-card-bg" />
            <path
              d={`M ${card.x} ${card.y + CARD_HEADER_HEIGHT} v ${8 - CARD_HEADER_HEIGHT} q 0 -8 8 -8 h ${card.width - 16} q 8 0 8 8 v ${CARD_HEADER_HEIGHT - 8} Z`}
              className="diagram-card-header"
            />
            <CardDetails card={card} onToggleMembers={onToggleMembers} onInspect={onInspect} onJumpToDiff={onJumpToDiff} />
            {node.id !== centerId && <ConcentrateButton card={card} onConcentrate={onConcentrate} />}
          </g>
        );
      })}
    </svg>
  );
});
