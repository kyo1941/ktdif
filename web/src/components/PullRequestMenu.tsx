import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { PullRequest } from '../api';
import type { PullRequestList } from '../hooks/usePullRequests';
import { groupByStack } from '../lib/pullRequests';
import { CaretDownIcon, CheckIcon, PullRequestIcon } from './Icons';

const OPEN_DELAY_MS = 200;
const CLOSE_DELAY_MS = 250;
const VIEWPORT_MARGIN_PX = 16;

interface PullRequestMenuProps {
  pullRequests: PullRequestList;
  shown: PullRequest | null;
  onOpen: () => void;
  onSelect: (number: number) => void;
}

export function PullRequestMenu({ pullRequests, shown, onOpen, onSelect }: PullRequestMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);

  const schedule = (action: () => void, delay: number) => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(action, delay);
  };
  const show = () => {
    if (open) return;
    onOpen();
    setOpen(true);
  };

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  useLayoutEffect(() => {
    const popover = popoverRef.current;
    if (!open || !popover) return;
    const keepInViewport = () => {
      popover.style.translate = '';
      const overflow = popover.getBoundingClientRect().right - (document.documentElement.clientWidth - VIEWPORT_MARGIN_PX);
      if (overflow > 0) popover.style.translate = `${-overflow}px`;
    };
    keepInViewport();
    window.addEventListener('resize', keepInViewport);
    return () => window.removeEventListener('resize', keepInViewport);
  }, [open, shown]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('mousedown', closeOutside, true);
    window.addEventListener('keydown', closeOnEscape, true);
    return () => {
      window.removeEventListener('mousedown', closeOutside, true);
      window.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [open]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (!open) {
      show();
      return;
    }
    const items = [...rootRef.current!.querySelectorAll<HTMLButtonElement>('.pull-menu-item')];
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    items[current < 0 ? 0 : (current + step + items.length) % items.length].focus();
  };

  const { items } = pullRequests;
  return (
    <div
      ref={rootRef}
      className="pull-menu"
      onMouseEnter={() => schedule(show, OPEN_DELAY_MS)}
      onMouseLeave={() => schedule(() => setOpen(false), CLOSE_DELAY_MS)}
      onKeyDown={handleKeyDown}
    >
      <button
        type="button"
        className="pull-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={show}
      >
        <PullRequestIcon />
        {shown ? (
          <>
            <span className="pull-number">#{shown.number}</span>
            {shown.stack && <span className="pull-stack">Stack {shown.stack.position}/{shown.stack.size}</span>}
            <span className="pull-title">{shown.title}</span>
          </>
        ) : 'PR を選ぶ'}
        <CaretDownIcon />
      </button>
      {open && (
        <div ref={popoverRef} className="pull-menu-popover" role="menu" aria-label="開いている PR">
          <div className="pull-menu-heading">
            <span>開いている PR</span>
            {pullRequests.status === 'loading' && <span role="status">更新中…</span>}
          </div>
          {pullRequests.status === 'unavailable' && <div className="pull-menu-note" role="status">{pullRequests.reason}</div>}
          {pullRequests.status === 'ready' && !items.length && <div className="pull-menu-note">開いている PR はありません</div>}
          {groupByStack(items).map(group => (
            <div
              key={group.pullRequests[0].number}
              role="group"
              className={group.stack === null ? undefined : 'pull-menu-stack'}
              aria-label={group.stack === null ? undefined : 'Stack'}
            >
              {group.stack !== null && (
                <div className="pull-menu-stack-heading">Stack · {group.pullRequests[0].baseBranch} に向けた積み重ね</div>
              )}
              {group.pullRequests.map(pullRequest => (
                <button
                  key={pullRequest.number}
                  type="button"
                  role="menuitemradio"
                  aria-checked={pullRequest.number === shown?.number}
                  className="pull-menu-item"
                  onClick={() => {
                    setOpen(false);
                    onSelect(pullRequest.number);
                  }}
                >
                  <span className="pull-menu-check" aria-hidden="true">{pullRequest.number === shown?.number && <CheckIcon />}</span>
                  <span className="pull-menu-text">
                    <span className="pull-menu-title">
                      {pullRequest.title}
                      {pullRequest.draft && <span className="pull-draft">Draft</span>}
                    </span>
                    <span className="pull-menu-meta">
                      {pullRequest.stack && <span className="pull-stack">{pullRequest.stack.position}/{pullRequest.stack.size}</span>}
                      #{pullRequest.number} · {pullRequest.baseBranch} ← {pullRequest.headBranch}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
