import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AnalysisState, NavigateMode, NavigationKind, ResolvedTarget } from '../api';
import { baseName, compactDirPath, findTargetHighlightRanges, groupReferences, kotlinPath, shortSha } from '../lib/diff';
import { CodeSource } from './CodeSource';
import type { SymbolSelectHandler } from './CodeSource';
import { ArrowLeftIcon, ArrowRightIcon, ChevronIcon, CloseIcon, ReadUsageIcon, WriteUsageIcon } from './Icons';

export interface InspectorEntry {
  kind: NavigationKind;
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
  onNavigateCurrent: (mode: NavigateMode) => void;
  onExpandEarlier: () => void;
  onExpandLater: () => void;
  onSymbolClick: SymbolSelectHandler;
}

const skeletonPattern: Array<[number, number]> = [
  [0, 34], [0, 0], [0, 52], [2, 68], [2, 44], [4, 74], [4, 58],
  [2, 26], [0, 0], [0, 62], [2, 80], [2, 48], [2, 64], [4, 42],
  [2, 30], [0, 18],
];

const kindMeta: Record<NavigationKind, { badge: string; titleSuffix: string; className: string } | null> = {
  definition: null,
  references: { badge: '参照元', titleSuffix: 'の参照元', className: 'references' },
  implementations: { badge: '具体', titleSuffix: 'の実装（具体）', className: 'implementations' },
  supertypes: { badge: '抽象', titleSuffix: 'の親（抽象）', className: 'supertypes' },
  typeDefinition: { badge: '型定義', titleSuffix: 'の型定義', className: 'type-def' },
};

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

function highlightSymbolInPreview(preview: string, symbol: string): ReactNode {
  if (!symbol || !preview) return preview;
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(?<![\\p{L}\\p{N}_])(${escaped})(?![\\p{L}\\p{N}_])`, 'gu');
  const parts: ReactNode[] = [];
  let offset = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = regex.exec(preview)) !== null) {
    if (match.index > offset) parts.push(preview.slice(offset, match.index));
    parts.push(<mark key={key++} className="ref-match">{match[1]}</mark>);
    offset = match.index + match[1].length;
  }
  if (!parts.length) return preview;
  if (offset < preview.length) parts.push(preview.slice(offset));
  return parts;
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
  onNavigateCurrent,
  onExpandEarlier,
  onExpandLater,
  onSymbolClick,
}: DefinitionInspectorProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const preserveScrollRef = useRef<number | null>(null);
  const [hideImports, setHideImports] = useState(true);
  const [writesOnly, setWritesOnly] = useState(false);
  const [refFilter, setRefFilter] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [listCollapsed, setListCollapsed] = useState(false);

  const entry = entries[index];
  const activeTarget = entry?.targets[entry.selectedTarget];

  useEffect(() => {
    setRefFilter('');
    setWritesOnly(false);
    setCollapsedGroups(new Set());
    setListCollapsed(false);
  }, [index, entry?.kind, entry?.symbol]);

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

  const isReferences = !loading && entry?.kind === 'references';
  const showGroupedList = !loading && Boolean(entry) && (
    entry.kind === 'references' ||
    entry.kind === 'implementations' ||
    entry.kind === 'supertypes'
  ) && entry.targets.length > 1;

  const grouped = useMemo(() => {
    if (!entry || !showGroupedList) {
      return { groups: [], totalItems: 0, importCount: 0, writeCount: 0 };
    }
    return groupReferences(entry.targets, {
      hideImports: entry.kind === 'references' ? hideImports : false,
      writesOnly: entry.kind === 'references' ? writesOnly : false,
      query: refFilter,
    });
  }, [entry, hideImports, refFilter, showGroupedList, writesOnly]);

  const toggleGroup = (path: string) => {
    setCollapsedGroups(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const badgeSide = loading ? pending?.side : entry?.side;
  const revSha = loading ? pending?.sourceRevision : activeTarget?.revision;
  const pendingStatus = pending ? analysisStates[pending.sourceRevision]?.status : undefined;
  const currentKindMeta = !loading && entry ? kindMeta[entry.kind] : null;
  const activeCompactDir = activeTarget ? compactDirPath(activeTarget.path) : '';

  const visibleHighlights = useMemo(() => {
    const map = new Map<number, Array<[number, number]>>();
    if (!entry || !activeTarget) return map;
    const isKotlin = kotlinPath(activeTarget.path);
    const charsByLine = new Map<number, number[]>();
    for (const target of entry.targets) {
      if (target.path !== activeTarget.path) continue;
      const list = charsByLine.get(target.line) ?? [];
      list.push(target.character);
      charsByLine.set(target.line, list);
    }
    if (!charsByLine.has(activeTarget.line)) {
      charsByLine.set(activeTarget.line, [activeTarget.character]);
    }
    for (const [lineIdx, chars] of charsByLine) {
      if (lineIdx < entry.from || lineIdx >= entry.to) continue;
      const lineText = entry.lines[lineIdx];
      if (lineText === undefined) continue;
      const ranges = findTargetHighlightRanges(lineText, chars, entry.symbol, isKotlin);
      if (ranges.length) map.set(lineIdx, ranges);
    }
    return map;
  }, [activeTarget, entry]);

  return (
    <aside className="inspector" aria-label="Kotlin ナビゲーションインスペクタ">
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
            {currentKindMeta && (
              <span className={`kind-badge ${currentKindMeta.className}`}>
                {currentKindMeta.badge}
              </span>
            )}
            {revSha && <code className="sha-pill subtle">{shortSha(revSha)}</code>}
          </div>

          <div className="inspector-actions">
            {!loading && activeTarget && (
              <div className="inspector-action-group" role="group" aria-label="この定義からの移動">
                <button
                  type="button"
                  className="ghost-btn inspector-action-btn"
                  title="実装（具体）へ移動 (Opt+Click)"
                  onClick={() => onNavigateCurrent('implementations')}
                >
                  具体
                </button>
                <button
                  type="button"
                  className="ghost-btn inspector-action-btn"
                  title="親の型・抽象へ移動 (Shift+Click)"
                  onClick={() => onNavigateCurrent('supertypes')}
                >
                  抽象
                </button>
                <button
                  type="button"
                  className="ghost-btn inspector-action-btn"
                  title="参照元を検索"
                  onClick={() => onNavigateCurrent('references')}
                >
                  参照
                </button>
              </div>
            )}
            <button
              type="button"
              className="icon-btn"
              title="ペインを閉じる (⌘⌥B / Esc)"
              aria-label="ペインを閉じる"
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          </div>
        </div>

        {showGroupedList && currentKindMeta ? (
          <div className="inspector-path-row">
            <span className="inspector-symbol-title" title={entry.symbol}>
              <code>{entry.symbol}</code>
              <span className="inspector-symbol-sub">{currentKindMeta.titleSuffix}</span>
            </span>
            <span className="inspector-count-summary">
              {grouped.totalItems}箇所 · {grouped.groups.length}ファイル
            </span>
          </div>
        ) : (
          <div className="inspector-path-row">
            <span className="inspector-path" title={loading ? '' : (activeTarget?.path ?? '')}>
              {loading ? (
                pending?.symbol ?? ''
              ) : activeTarget ? (
                <>
                  <strong className="inspector-file-name">{baseName(activeTarget.path)}</strong>
                  {activeCompactDir && <span className="inspector-file-dir">{activeCompactDir}</span>}
                </>
              ) : ''}
            </span>
            {!loading && activeTarget && (
              <span className="inspector-location">
                {activeTarget.line + 1}:{activeTarget.character + 1}
              </span>
            )}
          </div>
        )}

        {!loading && !showGroupedList && entry && entry.targets.length > 1 && (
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

      {showGroupedList && (
        <section className={`inspector-refs-section${listCollapsed ? ' collapsed' : ''}`}>
          <div className="references-toolbar">
            <input
              type="search"
              className="references-filter"
              placeholder="ファイル・コードで絞り込む…"
              aria-label="一覧を絞り込む"
              value={refFilter}
              onChange={e => setRefFilter(e.target.value)}
            />
            {isReferences && grouped.writeCount > 0 && (
              <button
                type="button"
                className={`ref-filter-pill write-filter${writesOnly ? ' active' : ''}`}
                aria-pressed={writesOnly}
                title="書き込み参照のみを表示"
                onClick={() => setWritesOnly(prev => !prev)}
              >
                <WriteUsageIcon />
                書込 ({grouped.writeCount})
              </button>
            )}
            {isReferences && grouped.importCount > 0 && grouped.importCount < entry.targets.length && (
              <button
                type="button"
                className={`ref-filter-pill${hideImports ? ' active' : ''}`}
                aria-pressed={hideImports}
                title={hideImports ? 'import 行を表示する' : 'import 行を隠す'}
                onClick={() => setHideImports(prev => !prev)}
              >
                import 除外 ({grouped.importCount})
              </button>
            )}
          </div>

          {!listCollapsed && (
            <div className="inspector-references" role="listbox" aria-label="候補一覧">
              {!grouped.groups.length ? (
                <div className="references-empty">一致する項目はありません。</div>
              ) : (
                <div className="inspector-references-inner">
                  {grouped.groups.map(group => {
                    const collapsed = collapsedGroups.has(group.path);
                    return (
                      <div key={group.path} className="ref-group">
                        <button
                          type="button"
                          className="ref-group-header"
                          aria-expanded={!collapsed}
                          title={group.path}
                          onClick={() => toggleGroup(group.path)}
                        >
                          <ChevronIcon />
                          <span className="ref-group-file">{group.name}</span>
                          {group.dir && <span className="ref-group-dir">{group.dir}</span>}
                          <span className="count-pill ref-group-count">{group.items.length}</span>
                        </button>

                        {!collapsed && (
                          <div className="ref-group-items">
                            {group.items.map(item => {
                              const active = activeTarget?.path === item.target.path &&
                                activeTarget?.line === item.target.line;
                              return (
                                <button
                                  key={`${item.target.path}:${item.target.line}`}
                                  type="button"
                                  role="option"
                                  aria-selected={active}
                                  className={`ref-usage-row${active ? ' active' : ''}${item.isImport ? ' is-import' : ''}`}
                                  title={isReferences
                                    ? `${item.target.path}:${item.target.line + 1} (${item.isImport ? 'import' : item.access === 'write' ? '書き込み' : '読み取り'})`
                                    : `${item.target.path}:${item.target.line + 1}`}
                                  onClick={() => onSelectCandidate(item.targetIndex)}
                                >
                                  {isReferences && (
                                    <span
                                      className={`ref-access-icon ${item.isImport ? 'import' : item.access}`}
                                      aria-label={item.isImport ? 'import' : item.access === 'write' ? '書き込み' : '読み取り'}
                                    >
                                      {item.access === 'write' ? <WriteUsageIcon /> : <ReadUsageIcon />}
                                    </span>
                                  )}
                                  <span className="ref-usage-line">{item.target.line + 1}</span>
                                  <code className="ref-usage-code">
                                    {highlightSymbolInPreview(item.target.preview, entry.symbol)}
                                  </code>
                                  {item.count > 1 && <span className="ref-multi-badge">×{item.count}</span>}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {showGroupedList && activeTarget && (
        <div className="inspector-preview-bar">
          <div className="inspector-preview-loc" title={activeTarget.path}>
            <strong className="inspector-file-name">{baseName(activeTarget.path)}</strong>
            <span className="inspector-location">:{activeTarget.line + 1}</span>
            {activeCompactDir && <span className="inspector-file-dir">{activeCompactDir}</span>}
          </div>
          <button
            type="button"
            className="link-btn preview-list-toggle"
            onClick={() => setListCollapsed(prev => !prev)}
          >
            {listCollapsed ? '一覧を開く' : '一覧を畳む'}
          </button>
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
              const ranges = visibleHighlights.get(lineIdx) ?? null;
              return (
                <div key={lineIdx} className={`code-line context${isTarget ? ' target' : ''}`}>
                  <span className="line-num">{lineIdx + 1}</span>
                  <span className="line-sign" />
                  <CodeSource
                    text={lineText}
                    source={activeTarget}
                    lineNumber={lineIdx + 1}
                    ranges={ranges}
                    markClass={isTarget ? 'target-symbol' : 'target-symbol secondary'}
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
        ) : (
          <div className="inspector-state">
            <p className="inspector-empty-title">定義・参照インスペクタ</p>
            <p>Kotlin のシンボルを<strong>左クリック</strong>で定義 / 参照元、<strong>右クリック</strong>で抽象 / 具体をここに表示します。</p>
          </div>
        )}
      </div>

      <footer className="inspector-footer">
        {loading
          ? (pendingStatus === 'ready' ? '' : 'Gradle の取り込み完了後に表示します')
          : activeTarget
            ? `commit ${activeTarget.revision} · クリック: 定義/参照 · 右クリック: 抽象/具体`
            : ''}
      </footer>
    </aside>
  );
}
