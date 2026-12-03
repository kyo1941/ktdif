import { useEffect, useLayoutEffect, useRef } from 'react';
import type { AnalysisState, ResolvedTarget } from '../api';
import { baseName, shortSha } from '../lib/diff';
import { CodeSource } from './CodeSource';
import type { SymbolSelectHandler } from './CodeSource';
import { ArrowLeftIcon, ArrowRightIcon, CloseIcon } from './Icons';

export interface InspectorEntry {
  kind: 'definition' | 'references';
  side: 'before' | 'after' | '';
  symbol: string;
  sourceRevision: string;
  targets: ResolvedTarget[];
  selectedTarget: number;
  lines: string[];
  from: number;
  to: number;
  scrollVersion: number;
}

export interface InspectorPending {
  side: 'before' | 'after' | '';
  symbol: string;
  sourceRevision: string;
}

interface DefinitionInspectorProps {
  loading: boolean;
  pending: InspectorPending | null;
  entries: InspectorEntry[];
  index: number;
  analysisStates: Record<string, { status: AnalysisState['status']; detail: string }>;
  onBack: () => void;
  onForward: () => void;
  onClose: () => void;
  onSelectCandidate: (candidateIndex: number) => void;
  onFindReferences: () => void;
  onExpandEarlier: () => void;
  onExpandLater: () => void;
  onSymbolClick: SymbolSelectHandler;
}

const skeletonPattern: Array<[number, number]> = [
  [0, 34], [0, 0], [0, 52], [2, 68], [2, 44], [4, 74], [4, 58],
  [2, 26], [0, 0], [0, 62], [2, 80], [2, 48], [2, 64], [4, 42],
  [2, 30], [0, 18],
];

function scrollBodyToTarget(body: HTMLElement | null) {
  if (!body) return;
  const target = body.querySelector<HTMLElement>('.target');
  if (!target) return;
  const containerRect = body.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const offsetTop = targetRect.top - containerRect.top + body.scrollTop;
  const top = offsetTop - (body.clientHeight - targetRect.height) / 2;
  body.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
}

function dirPart(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(0, slash) : '';
}

export function DefinitionInspector({
  loading,
  pending,
  entries,
  index,
  analysisStates,
  onBack,
  onForward,
  onClose,
  onSelectCandidate,
  onFindReferences,
  onExpandEarlier,
  onExpandLater,
  onSymbolClick,
}: DefinitionInspectorProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const preserveScrollRef = useRef<number | null>(null);
  const entry = entries[index];
  const activeTarget = entry?.targets[entry.selectedTarget];

  useLayoutEffect(() => {
    if (preserveScrollRef.current !== null && bodyRef.current) {
      bodyRef.current.scrollTop = preserveScrollRef.current;
      preserveScrollRef.current = null;
    }
  }, [entry?.to]);

  useEffect(() => {
    if (!loading && entry) {
      scrollBodyToTarget(bodyRef.current);
    }
  }, [loading, entry?.scrollVersion, index]);

  const badgeSide = loading ? pending?.side : entry?.side;
  const revSha = loading ? pending?.sourceRevision : activeTarget?.revision;
  const pendingStatus = pending ? analysisStates[pending.sourceRevision]?.status : undefined;
  const isReferences = !loading && entry?.kind === 'references';

  return (
    <aside className="inspector" aria-label="Kotlin 定義・参照インスペクタ">
      <header className="inspector-header">
        <div className="inspector-top">
          <div className="inspector-nav">
            <button
              type="button"
              className="icon-btn"
              title="前の履歴に戻る"
              aria-label="前の履歴に戻る"
              disabled={index <= 0}
              onClick={onBack}
            >
              <ArrowLeftIcon />
            </button>
            <button
              type="button"
              className="icon-btn"
              title="次の履歴に進む"
              aria-label="次の履歴に進む"
              disabled={index < 0 || index >= entries.length - 1}
              onClick={onForward}
            >
              <ArrowRightIcon />
            </button>
            {badgeSide && (
              <span className={`side-badge ${badgeSide}`}>
                {badgeSide === 'before' ? '変更前' : '変更後'}
              </span>
            )}
            {isReferences && (
              <span className="kind-badge references">
                参照元 · {entry.targets.length}件
              </span>
            )}
            {revSha && <code className="sha-pill subtle">{shortSha(revSha)}</code>}
          </div>

          <div className="inspector-actions">
            {!loading && entry?.kind === 'definition' && activeTarget && (
              <button
                type="button"
                className="ghost-btn inspector-action-btn"
                title="この定義の参照元を検索"
                onClick={onFindReferences}
              >
                参照元
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              title="ペインを閉じる (Esc)"
              aria-label="ペインを閉じる"
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          </div>
        </div>

        <div className="inspector-path-row">
          <span className="inspector-path" title={loading ? '' : (activeTarget?.path ?? '')}>
            {loading ? (pending?.symbol ?? '') : (activeTarget?.path ?? '')}
          </span>
          {!loading && activeTarget && (
            <span className="inspector-location">
              {activeTarget.line + 1}:{activeTarget.character + 1}
            </span>
          )}
        </div>

        {!loading && entry?.kind === 'definition' && entry.targets.length > 1 && (
          <div className="inspector-candidates">
            {entry.targets.map((target, idx) => (
              <button
                key={`${target.path}:${target.line}:${target.character}:${idx}`}
                type="button"
                className={`candidate-chip${idx === entry.selectedTarget ? ' active' : ''}`}
                title={`${target.path}:${target.line + 1}`}
                onClick={() => onSelectCandidate(idx)}
              >
                {baseName(target.path)}:{target.line + 1}
              </button>
            ))}
          </div>
        )}
      </header>

      {isReferences && entry.targets.length > 1 && (
        <div className="inspector-references" role="listbox" aria-label="参照元一覧">
          {entry.targets.map((target, idx) => {
            const active = idx === entry.selectedTarget;
            const dir = dirPart(target.path);
            return (
              <button
                key={`${target.path}:${target.line}:${target.character}:${idx}`}
                type="button"
                role="option"
                aria-selected={active}
                className={`reference-row${active ? ' active' : ''}`}
                title={`${target.path}:${target.line + 1}`}
                onClick={() => onSelectCandidate(idx)}
              >
                <div className="reference-loc">
                  <span className="reference-file">{baseName(target.path)}</span>
                  <span className="reference-line">:{target.line + 1}</span>
                  {dir && <span className="reference-dir">{dir}</span>}
                </div>
                {target.preview && <code className="reference-preview">{target.preview}</code>}
              </button>
            );
          })}
        </div>
      )}

      <div ref={bodyRef} className="inspector-body" tabIndex={0}>
        {loading ? (
          <div className="inspector-skeleton" aria-busy="true" aria-label="読み込み中">
            {skeletonPattern.map(([indent, width], idx) => (
              <div key={idx} className="skeleton-row">
                <span className="skeleton-num" />
                <span />
                <div>
                  {width > 0 && (
                    <div
                      className="skeleton-bar"
                      style={{
                        marginLeft: indent * 10,
                        width: `${width}%`,
                        animationDelay: `${(idx % 6) * 110}ms`,
                      }}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : entry && activeTarget ? (
          <div className="inspector-code">
            {entry.from > 0 && (
              <button type="button" className="inspector-more" onClick={onExpandEarlier}>
                前の行を表示
              </button>
            )}
            {entry.lines.slice(entry.from, entry.to).map((lineText, offset) => {
              const lineIdx = entry.from + offset;
              const isTarget = lineIdx === activeTarget.line;
              return (
                <div key={lineIdx} className={`code-line context${isTarget ? ' target' : ''}`}>
                  <span className="line-num">{lineIdx + 1}</span>
                  <span className="line-sign" />
                  <CodeSource
                    text={lineText}
                    source={activeTarget}
                    lineNumber={lineIdx + 1}
                    side={entry.side}
                    onSymbolClick={onSymbolClick}
                  />
                </div>
              );
            })}
            {entry.to < entry.lines.length && (
              <button
                type="button"
                className="inspector-more"
                onClick={() => {
                  preserveScrollRef.current = bodyRef.current?.scrollTop ?? null;
                  onExpandLater();
                }}
              >
                後の行を表示
              </button>
            )}
          </div>
        ) : null}
      </div>

      <footer className="inspector-footer">
        {loading
          ? (pendingStatus === 'ready' ? '' : 'Gradle の取り込み完了後に表示します')
          : activeTarget
            ? `commit ${activeTarget.revision} · 定義をクリックで参照元、参照をクリックで定義へ`
            : ''}
      </footer>
    </aside>
  );
}
