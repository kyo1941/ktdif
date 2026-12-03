import { useEffect, useRef } from 'react';
import type { NavigateMode } from '../api';
import type { SymbolContextMenuRequest } from './CodeSource';

interface SymbolContextMenuProps {
  request: SymbolContextMenuRequest | null;
  onSelect: (mode: NavigateMode) => void;
  onClose: () => void;
}

const menuItems: Array<{ mode: NavigateMode; label: string; hint?: string }> = [
  { mode: 'auto', label: '定義 / 参照元へ移動', hint: 'Click' },
  { mode: 'implementations', label: '実装（具体）へ移動', hint: 'Opt+Click' },
  { mode: 'supertypes', label: '親（抽象）へ移動', hint: 'Shift+Click' },
  { mode: 'references', label: '参照元を検索' },
  { mode: 'typeDefinition', label: '型定義へ移動' },
];

export function SymbolContextMenu({ request, onSelect, onClose }: SymbolContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!request) return;
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    const onScroll = () => onClose();
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [onClose, request]);

  if (!request) return null;

  const left = Math.max(8, Math.min(request.x, window.innerWidth - 248));
  const top = Math.max(8, Math.min(request.y, window.innerHeight - 228));

  return (
    <div
      ref={menuRef}
      className="context-menu"
      role="menu"
      aria-label={`${request.meta.symbol} のナビゲーション`}
      style={{ left, top }}
    >
      <div className="context-menu-header">
        <code className="context-menu-symbol">{request.meta.symbol}</code>
        {request.meta.side && (
          <span className={`side-badge ${request.meta.side}`}>
            {request.meta.side === 'before' ? '変更前' : '変更後'}
          </span>
        )}
      </div>
      {menuItems.map(item => (
        <button
          key={item.mode}
          type="button"
          role="menuitem"
          className="context-menu-item"
          onClick={() => {
            onSelect(item.mode);
            onClose();
          }}
        >
          <span>{item.label}</span>
          {item.hint && <kbd className="context-menu-hint">{item.hint}</kbd>}
        </button>
      ))}
    </div>
  );
}
