import assert from 'node:assert/strict';
import test from 'node:test';
import { isEditableTarget, resolveDiagramZoomAction } from '../web/src/lib/diagramShortcuts.ts';

test('resolveDiagramZoomAction maps single-key and Cmd/Ctrl zoom shortcuts safely on US and JIS keyboards', () => {
  const base = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false };
  // Zoom in (+ / = / ; / Cmd++ / JIS Shift+; / JIS Cmd+; / NumpadAdd)
  assert.equal(resolveDiagramZoomAction({ ...base, key: ';', code: 'Semicolon' }, true), 'zoomIn');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '+', code: 'Semicolon', shiftKey: true }, true), 'zoomIn');
  assert.equal(resolveDiagramZoomAction({ ...base, key: ';', code: 'Semicolon', metaKey: true }, true), 'zoomIn');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '=', code: 'Equal' }, true), 'zoomIn');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '+', code: 'Equal', metaKey: true, shiftKey: true }, true), 'zoomIn');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '+', code: 'NumpadAdd', ctrlKey: true }, false), 'zoomIn');
  // Zoom out (- / Cmd+- / NumpadSubtract)
  assert.equal(resolveDiagramZoomAction({ ...base, key: '-', code: 'Minus' }, true), 'zoomOut');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '-', code: 'Minus', metaKey: true }, true), 'zoomOut');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '-', code: 'NumpadSubtract' }, false), 'zoomOut');
  // Reset 100% (0 / Cmd+0)
  assert.equal(resolveDiagramZoomAction({ ...base, key: '0', code: 'Digit0' }, true), 'resetZoom');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '0', code: 'Digit0', metaKey: true }, true), 'resetZoom');
  assert.equal(resolveDiagramZoomAction({ ...base, key: '0', code: 'Digit0', ctrlKey: true }, false), 'resetZoom');
  // Fit to view (plain F only — Cmd/Ctrl+F must remain browser Find)
  assert.equal(resolveDiagramZoomAction({ ...base, key: 'f', code: 'KeyF' }, true), 'fitToView');
  assert.equal(resolveDiagramZoomAction({ ...base, key: 'f', code: 'KeyF', metaKey: true }, true), null);
  assert.equal(resolveDiagramZoomAction({ ...base, key: 'f', code: 'KeyF', ctrlKey: true }, false), null);
  // Ignore composing / Alt
  assert.equal(resolveDiagramZoomAction({ ...base, key: '+', code: 'Equal', isComposing: true }, true), null);
  assert.equal(resolveDiagramZoomAction({ ...base, key: '-', code: 'Minus', altKey: true }, true), null);

  assert.equal(isEditableTarget({ tagName: 'INPUT' } as unknown as EventTarget), true);
  assert.equal(isEditableTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: false } as unknown as EventTarget), false);
});
