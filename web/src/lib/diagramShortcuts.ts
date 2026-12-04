export type DiagramZoomAction = 'zoomIn' | 'zoomOut' | 'resetZoom' | 'fitToView';

export interface DiagramShortcutEventLike {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
}

export function resolveDiagramZoomAction(
  event: DiagramShortcutEventLike,
  isMac: boolean,
): DiagramZoomAction | null {
  if (event.isComposing || event.altKey) return null;
  const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const wrongMod = isMac ? event.ctrlKey : event.metaKey;
  if (wrongMod) return null;

  // Fit to view: plain `f` only — never hijack browser Find (Cmd/Ctrl+F).
  if (!mod && !event.shiftKey && (event.code === 'KeyF' || event.key.toLowerCase() === 'f')) {
    return 'fitToView';
  }

  // Zoom in: +, =, Numpad+, Cmd/Ctrl + (+ / = / Numpad+), or Cmd/Ctrl + ; (JIS '+' key).
  if (
    event.key === '+' ||
    event.key === '=' ||
    event.code === 'Equal' ||
    event.code === 'NumpadAdd' ||
    (mod && event.code === 'Semicolon')
  ) {
    return 'zoomIn';
  }

  // Zoom out: -, Numpad-, or Cmd/Ctrl + (- / Numpad-).
  if (
    event.key === '-' ||
    event.code === 'NumpadSubtract' ||
    (!event.shiftKey && event.code === 'Minus')
  ) {
    return 'zoomOut';
  }

  // Reset to 100%: 0, Numpad0, or Cmd/Ctrl + 0.
  if (
    !event.shiftKey &&
    (event.key === '0' || event.code === 'Digit0' || event.code === 'Numpad0')
  ) {
    return 'resetZoom';
  }

  return null;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; closest?: (selector: string) => unknown };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.closest === 'function' && el.closest('[contenteditable="true"], [contenteditable=""]')) {
    return true;
  }
  return false;
}
