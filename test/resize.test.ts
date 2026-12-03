import assert from 'node:assert/strict';
import test from 'node:test';
import { installReviewDividers } from '../public/resize.js';

function divider() {
  const attributes = new Map();
  return {
    attributes,
    classList: { add() {}, remove() {} },
    focus() {},
    setPointerCapture() {},
    setAttribute: (key, value) => attributes.set(key, String(value)),
    getAttribute: key => attributes.get(key),
  };
}

function layout(width: number, height: number) {
  const properties = new Map();
  return {
    properties,
    clientWidth: width,
    getBoundingClientRect: () => ({ left: 0, top: 100, width, height }),
    style: { setProperty: (key, value) => properties.set(key, value) },
  };
}

test('dragging any review divider updates and saves its independent size', () => {
  const preferences = new Map([
    ['ktdif.sidebarWidth', '390'],
    ['ktdif.historyHeight', '45'],
    ['ktdif.inspectorWidth', '420'],
  ]);
  const workspace = layout(1200, 600);
  const sidebar = layout(400, 600);
  const width = divider();
  const height = divider();
  const inspector = divider();
  const elements = new Map([
    ['workspace', workspace], ['sidebar', sidebar],
    ['sidebar-divider', width], ['history-divider', height], ['inspector-divider', inspector],
  ]);

  installReviewDividers({
    localStorage: { getItem: key => preferences.get(key), setItem: (key, value) => preferences.set(key, value) },
    document: { getElementById: id => elements.get(id) },
    ResizeObserver: class { observe() {} },
  });
  assert.equal(workspace.properties.get('--sidebar-width'), '390px');
  assert.equal(sidebar.properties.get('--history-height'), '45%');
  assert.equal(workspace.properties.get('--inspector-width'), '420px');

  const start = { button: 0, pointerId: 1, preventDefault() {} };
  width.onpointerdown(start);
  width.onpointermove({ pointerId: 1, clientX: 470 });

  height.onpointerdown(start);
  height.onpointermove({ pointerId: 1, clientY: 460 });

  inspector.onpointerdown(start);
  inspector.onpointermove({ pointerId: 1, clientX: 700 });

  assert.equal(workspace.properties.get('--sidebar-width'), '470px');
  assert.equal(sidebar.properties.get('--history-height'), '60%');
  assert.equal(workspace.properties.get('--inspector-width'), '500px');
  assert.equal(preferences.get('ktdif.sidebarWidth'), '470');
  assert.equal(preferences.get('ktdif.historyHeight'), '60');
  assert.equal(preferences.get('ktdif.inspectorWidth'), '500');
});
