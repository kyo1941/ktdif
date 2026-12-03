import { useCallback, useEffect, useState } from 'react';
import type { KeyboardEvent, PointerEvent, RefObject } from 'react';
import { clampPaneWidths, computeInspectorWidthForSidebarToggle } from '../lib/diff';

const sidebarKey = 'ktdif.sidebarWidth';
const historyKey = 'ktdif.historyHeight';
const inspectorKey = 'ktdif.inspectorWidth';

function readNumber(key: string, fallback: number): number {
  const value = Number(localStorage.getItem(key));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function usePaneSizes(
  workspaceRef: RefObject<HTMLElement | null>,
  sidebarRef: RefObject<HTMLElement | null>,
  sidebarOpen: boolean,
  inspectorOpen: boolean,
) {
  const [sidebarPref, setSidebarPref] = useState(() => readNumber(sidebarKey, 216));
  const [historyHeight, setHistoryHeight] = useState(() => Math.min(80, Math.max(20, readNumber(historyKey, 44))));
  const [inspectorPref, setInspectorPref] = useState(() => readNumber(inspectorKey, 420));
  const [workspaceWidth, setWorkspaceWidth] = useState(() => window.innerWidth);
  const [dragging, setDragging] = useState<'sidebar' | 'history' | 'inspector' | null>(null);

  useEffect(() => {
    const node = workspaceRef.current;
    if (!node) return;
    const update = () => {
      if (node.clientWidth > 0) setWorkspaceWidth(node.clientWidth);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [workspaceRef]);

  const clamped = clampPaneWidths(workspaceWidth, sidebarPref, inspectorPref, sidebarOpen, inspectorOpen);

  const saveSidebar = useCallback((value: number) => {
    const next = clampPaneWidths(workspaceWidth, value, inspectorPref, sidebarOpen, inspectorOpen).sidebar;
    setSidebarPref(next);
    localStorage.setItem(sidebarKey, String(next));
  }, [inspectorOpen, inspectorPref, sidebarOpen, workspaceWidth]);

  const saveInspector = useCallback((value: number) => {
    const next = clampPaneWidths(workspaceWidth, sidebarPref, value, sidebarOpen, inspectorOpen).inspector;
    setInspectorPref(next);
    localStorage.setItem(inspectorKey, String(next));
  }, [inspectorOpen, sidebarOpen, sidebarPref, workspaceWidth]);

  const adjustInspectorForSidebarToggle = useCallback((nextSidebarOpen: boolean) => {
    if (!inspectorOpen) return;
    const next = computeInspectorWidthForSidebarToggle(workspaceWidth, sidebarPref, inspectorPref, nextSidebarOpen);
    setInspectorPref(next);
    localStorage.setItem(inspectorKey, String(next));
  }, [inspectorOpen, inspectorPref, sidebarPref, workspaceWidth]);

  const saveHistory = useCallback((value: number) => {
    const next = Math.round(Math.min(80, Math.max(20, value)));
    setHistoryHeight(next);
    localStorage.setItem(historyKey, String(next));
  }, []);

  const makeHandlers = (which: 'sidebar' | 'history' | 'inspector') => ({
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(which);
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      if (dragging !== which) return;
      if (which === 'sidebar' && workspaceRef.current) {
        const box = workspaceRef.current.getBoundingClientRect();
        saveSidebar(event.clientX - box.left);
      } else if (which === 'inspector' && workspaceRef.current) {
        const box = workspaceRef.current.getBoundingClientRect();
        saveInspector(box.right - event.clientX);
      } else if (which === 'history' && sidebarRef.current) {
        const box = sidebarRef.current.getBoundingClientRect();
        if (box.height > 0) saveHistory((100 * (event.clientY - box.top)) / box.height);
      }
    },
    onLostPointerCapture: () => setDragging(null),
    onDoubleClick: () => {
      if (which === 'sidebar') saveSidebar(216);
      else if (which === 'inspector') saveInspector(420);
      else saveHistory(44);
    },
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      if (which === 'sidebar') {
        if (event.key === 'ArrowLeft') saveSidebar(clamped.sidebar - 16);
        else if (event.key === 'ArrowRight') saveSidebar(clamped.sidebar + 16);
        else if (event.key === 'Home') saveSidebar(160);
        else if (event.key === 'End') saveSidebar(clamped.sidebarMax);
        else return;
      } else if (which === 'inspector') {
        if (event.key === 'ArrowRight') saveInspector(clamped.inspector - 20);
        else if (event.key === 'ArrowLeft') saveInspector(clamped.inspector + 20);
        else if (event.key === 'Home') saveInspector(280);
        else if (event.key === 'End') saveInspector(clamped.inspectorMax);
        else return;
      } else {
        if (event.key === 'ArrowUp') saveHistory(historyHeight - 5);
        else if (event.key === 'ArrowDown') saveHistory(historyHeight + 5);
        else if (event.key === 'Home') saveHistory(20);
        else if (event.key === 'End') saveHistory(80);
        else return;
      }
      event.preventDefault();
    },
  });

  return {
    sidebarWidth: clamped.sidebar,
    sidebarMax: clamped.sidebarMax,
    inspectorWidth: clamped.inspector,
    inspectorMax: clamped.inspectorMax,
    historyHeight,
    dragging,
    sidebarDividerProps: makeHandlers('sidebar'),
    historyDividerProps: makeHandlers('history'),
    inspectorDividerProps: makeHandlers('inspector'),
    adjustInspectorForSidebarToggle,
  };
}
