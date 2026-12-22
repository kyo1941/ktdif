import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ToggleEvent } from 'react';
import type { GitRef } from '../api';
import {
  buildHighlightSegments,
  estimateRefDisplayWidthChars,
  filterRefGroups,
  matchesRefTokens,
  parseRefSearchTokens,
} from '../lib/refSearch';
import { CaretDownIcon, CheckIcon, CloseIcon, CopyIcon, SearchIcon } from './Icons';

interface RefPickerProps {
  id?: string;
  ariaLabel: string;
  prefixLabel?: string;
  refs: GitRef[];
  value: string;
  disabled?: boolean;
  allOptionLabel?: string;
  placeholder?: string;
  variant?: 'inline' | 'full';
  onChange: (refId: string) => void;
}

interface FlatOption {
  id: string;
  label: string;
}

function supportsAnchorPositionArea(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('position-area', 'block-end');
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = buildHighlightSegments(text, query);
  return (
    <>
      {segments.map((segment, index) => (
        segment.matched
          ? <mark key={index} className="ref-picker-match">{segment.text}</mark>
          : <span key={index}>{segment.text}</span>
      ))}
    </>
  );
}

export function RefPicker({
  id,
  ariaLabel,
  prefixLabel,
  refs: knownRefs,
  value,
  disabled = false,
  allOptionLabel,
  placeholder = 'ブランチ・タグを検索…',
  variant = 'inline',
  onChange,
}: RefPickerProps) {
  const rawUid = useId();
  const safeUid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');
  const popoverId = `ref-picker-popover-${safeUid}`;
  const inputId = `ref-picker-input-${safeUid}`;
  const listboxId = `ref-picker-listbox-${safeUid}`;
  const anchorName = `--ref-picker-${safeUid}`;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [copiedRefId, setCopiedRefId] = useState<string | null>(null);
  const [fallbackStyle, setFallbackStyle] = useState<CSSProperties | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const optionNodesRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const restoreFocusOnCloseRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);

  const refs = useMemo(() => knownRefs.filter(ref => ref.kind !== 'pull' || ref.id === value), [knownRefs, value]);
  const selectedRef = useMemo(() => refs.find(ref => ref.id === value) ?? null, [refs, value]);
  const maxDisplayChars = useMemo(
    () => estimateRefDisplayWidthChars(refs, allOptionLabel),
    [allOptionLabel, refs],
  );
  const tokens = useMemo(() => parseRefSearchTokens(query), [query]);
  const showAllOption = Boolean(allOptionLabel) && matchesRefTokens(allOptionLabel!, tokens);
  const filteredGroups = useMemo(() => filterRefGroups(refs, query), [refs, query]);

  const flatOptions = useMemo<FlatOption[]>(() => {
    const items: FlatOption[] = [];
    if (showAllOption && allOptionLabel) {
      items.push({ id: '', label: allOptionLabel });
    }
    for (const group of filteredGroups) {
      for (const ref of group.items) {
        items.push({ id: ref.id, label: ref.name });
      }
    }
    return items;
  }, [allOptionLabel, filteredGroups, showAllOption]);

  const activeOptionId = useMemo(() => {
    if (!flatOptions.length) return null;
    if (highlightedId !== null && flatOptions.some(item => item.id === highlightedId)) {
      return highlightedId;
    }
    if (!tokens.length && flatOptions.some(item => item.id === value)) {
      return value;
    }
    return flatOptions[0].id;
  }, [flatOptions, highlightedId, tokens.length, value]);

  const optionDomId = useCallback(
    (optionId: string) => `${listboxId}-opt-${optionId === '' ? '__all__' : encodeURIComponent(optionId).replace(/%/g, '_')}`,
    [listboxId],
  );

  const updateFallbackPosition = useCallback(() => {
    if (supportsAnchorPositionArea()) return;
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const maxViewportWidth = Math.max(240, window.innerWidth - 24);
    const maxAllowedWidth = Math.min(720, maxViewportWidth);
    const desiredWidth = Math.ceil(maxDisplayChars * 7.5 + 104);
    const popoverWidth = Math.min(maxAllowedWidth, Math.max(280, Math.round(rect.width), desiredWidth));
    const estimatedHeight = 340;
    const margin = 8;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openAbove = spaceBelow < estimatedHeight && rect.top > spaceBelow;
    const top = openAbove
      ? Math.max(margin, rect.top - estimatedHeight - 4)
      : Math.min(window.innerHeight - margin - 120, rect.bottom + 4);
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - popoverWidth - margin));
    setFallbackStyle({
      position: 'fixed',
      inset: 'auto',
      margin: 0,
      top: `${Math.round(top)}px`,
      left: `${Math.round(left)}px`,
      width: `${popoverWidth}px`,
    });
  }, [maxDisplayChars]);

  const hidePopover = useCallback((restoreFocus = false) => {
    restoreFocusOnCloseRef.current = restoreFocus;
    const el = popoverRef.current;
    if (el && typeof el.hidePopover === 'function' && el.matches(':popover-open')) {
      el.hidePopover();
    } else {
      setOpen(false);
    }
  }, []);

  const showPopover = useCallback(() => {
    if (disabled) return;
    const el = popoverRef.current;
    if (!el || typeof el.showPopover !== 'function' || el.matches(':popover-open')) return;
    el.showPopover();
  }, [disabled]);

  const clearCopyFeedback = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopiedRefId(null);
  }, []);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const handleCopyRefName = useCallback(async (refId: string, refName: string) => {
    try {
      await navigator.clipboard.writeText(refName);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      setCopiedRefId(refId);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedRefId(prev => (prev === refId ? null : prev));
      }, 1_500);
    } catch {
      // Clipboard may be unavailable.
    }
  }, []);

  const handleToggle = useCallback((event: ToggleEvent<HTMLDivElement>) => {
    const isOpen = event.newState === 'open';
    setOpen(isOpen);
    if (isOpen) {
      setQuery('');
      setHighlightedId(value);
      clearCopyFeedback();
      updateFallbackPosition();
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        const selectedNode = optionNodesRef.current.get(value);
        selectedNode?.scrollIntoView({ block: 'nearest' });
      });
    } else {
      setQuery('');
      setHighlightedId(null);
      clearCopyFeedback();
      setFallbackStyle(null);
      const shouldRestore =
        restoreFocusOnCloseRef.current ||
        Boolean(popoverRef.current?.contains(document.activeElement));
      restoreFocusOnCloseRef.current = false;
      if (shouldRestore) {
        triggerRef.current?.focus();
      }
    }
  }, [clearCopyFeedback, updateFallbackPosition, value]);

  useEffect(() => {
    if (!open || supportsAnchorPositionArea()) return;
    const onReposition = () => updateFallbackPosition();
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [open, updateFallbackPosition]);

  useEffect(() => {
    if (!open || activeOptionId === null) return;
    const node = optionNodesRef.current.get(activeOptionId);
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeOptionId, open]);

  const selectOption = useCallback((nextId: string) => {
    hidePopover(true);
    if (nextId !== value) {
      onChange(nextId);
    }
  }, [hidePopover, onChange, value]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      showPopover();
    }
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!flatOptions.length) return;
      const currentIdx = flatOptions.findIndex(item => item.id === activeOptionId);
      const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % flatOptions.length;
      setHighlightedId(flatOptions[nextIdx].id);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!flatOptions.length) return;
      const currentIdx = flatOptions.findIndex(item => item.id === activeOptionId);
      const nextIdx = currentIdx <= 0 ? flatOptions.length - 1 : currentIdx - 1;
      setHighlightedId(flatOptions[nextIdx].id);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (activeOptionId !== null) {
        selectOption(activeOptionId);
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      hidePopover(true);
    }
  };

  const triggerLabelText = selectedRef
    ? `${selectedRef.name}${selectedRef.current ? ' (現在)' : ''}`
    : (allOptionLabel ?? (value || 'ブランチを選択'));

  const triggerStyle = { anchorName } as CSSProperties;
  const popoverStyle = {
    positionAnchor: anchorName,
    '--ref-picker-max-chars': maxDisplayChars,
    ...(fallbackStyle ?? {}),
  } as CSSProperties;

  return (
    <div className={`ref-picker ref-picker-${variant}${open ? ' is-open' : ''}`}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className={`ref-picker-trigger${prefixLabel ? ' has-prefix' : ''}`}
        style={triggerStyle}
        popoverTarget={popoverId}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={popoverId}
        disabled={disabled}
        title={triggerLabelText}
        onKeyDown={handleTriggerKeyDown}
      >
        {prefixLabel && <span className="ref-label">{prefixLabel}</span>}
        <span className="ref-picker-value">{triggerLabelText}</span>
        <CaretDownIcon />
      </button>

      <div
        ref={popoverRef}
        id={popoverId}
        popover="auto"
        className="ref-picker-popover"
        style={popoverStyle}
        onToggle={handleToggle}
      >
        <div className="ref-picker-search">
          <SearchIcon />
          <label htmlFor={inputId} className="sr-only">{placeholder}</label>
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            className="ref-picker-input"
            role="combobox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={activeOptionId !== null ? optionDomId(activeOptionId) : undefined}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={placeholder}
            value={query}
            onChange={e => {
              setQuery(e.target.value);
              setHighlightedId(null);
            }}
            onKeyDown={handleInputKeyDown}
          />
          {query && (
            <button
              type="button"
              className="ref-picker-clear"
              aria-label="検索をクリア"
              tabIndex={-1}
              onMouseDown={e => e.preventDefault()}
              onClick={() => {
                setQuery('');
                setHighlightedId(null);
                inputRef.current?.focus();
              }}
            >
              <CloseIcon />
            </button>
          )}
        </div>

        <div id={listboxId} role="listbox" aria-label={ariaLabel} className="ref-picker-list">
          {showAllOption && allOptionLabel && (
            <button
              ref={node => {
                if (node) optionNodesRef.current.set('', node);
                else optionNodesRef.current.delete('');
              }}
              id={optionDomId('')}
              type="button"
              role="option"
              aria-selected={value === ''}
              tabIndex={-1}
              className={`ref-picker-option${value === '' ? ' is-selected' : ''}${activeOptionId === '' ? ' is-active' : ''}`}
              onMouseEnter={() => setHighlightedId('')}
              onMouseDown={e => e.preventDefault()}
              onClick={() => selectOption('')}
            >
              <span className="ref-picker-check" aria-hidden="true">
                {value === '' && <CheckIcon />}
              </span>
              <span className="ref-picker-option-name">
                <HighlightedText text={allOptionLabel} query={query} />
              </span>
            </button>
          )}

          {filteredGroups.map(group => {
            const groupHeadingId = `${listboxId}-group-${group.kind}`;
            return (
              <div key={group.kind} role="group" aria-labelledby={groupHeadingId} className="ref-picker-group">
                <div id={groupHeadingId} className="ref-picker-group-label" role="presentation">
                  {group.label}
                </div>
                {group.items.map(ref => {
                  const isSelected = ref.id === value;
                  const isActive = activeOptionId === ref.id;
                  const isCopied = copiedRefId === ref.id;
                  return (
                    <div
                      key={ref.id}
                      role="presentation"
                      className={`ref-picker-option-row${isSelected ? ' is-selected' : ''}${isActive ? ' is-active' : ''}`}
                      onMouseEnter={() => setHighlightedId(ref.id)}
                    >
                      <button
                        ref={node => {
                          if (node) optionNodesRef.current.set(ref.id, node);
                          else optionNodesRef.current.delete(ref.id);
                        }}
                        id={optionDomId(ref.id)}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        tabIndex={-1}
                        title={ref.name}
                        className="ref-picker-option"
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => selectOption(ref.id)}
                      >
                        <span className="ref-picker-check" aria-hidden="true">
                          {isSelected && <CheckIcon />}
                        </span>
                        <span className="ref-picker-option-name">
                          <HighlightedText text={ref.name} query={query} />
                        </span>
                        {ref.current && <span className="ref-picker-current-badge">現在</span>}
                      </button>
                      <button
                        type="button"
                        className={`ref-picker-copy${isCopied ? ' is-copied' : ''}`}
                        aria-label={`${ref.name} をコピー`}
                        title={isCopied ? 'コピーしました' : `${ref.name} をコピー`}
                        tabIndex={-1}
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => void handleCopyRefName(ref.id, ref.name)}
                      >
                        {isCopied ? <CheckIcon /> : <CopyIcon />}
                      </button>
                    </div>
                  );
                })}
              </div>
            );
          })}

          {flatOptions.length === 0 && (
            <div className="ref-picker-empty" role="status">
              「{query.trim()}」に一致するブランチ・タグはありません
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
