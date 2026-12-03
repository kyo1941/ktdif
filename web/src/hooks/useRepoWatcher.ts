import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';

const POLL_INTERVAL_MS = 4000;
const FOCUS_THROTTLE_MS = 1000;
// Clicks, scrolls and key presses within this window mark the next state check as "active",
// which keeps the server's idle Kotlin LSP release timer from firing while the user is reading.
const ACTIVE_WINDOW_MS = 30_000;

export function useRepoWatcher(repoId: string | null) {
  const [hasUpdates, setHasUpdates] = useState(false);
  const baselineRef = useRef<string | null>(null);
  const latestRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);
  const lastCheckAtRef = useRef(0);
  const hasUpdatesRef = useRef(false);
  const lastInteractionAtRef = useRef(Date.now());
  const lastActivePingAtRef = useRef(0);
  hasUpdatesRef.current = hasUpdates;

  const checkNow = useCallback(async (force = false) => {
    if (!repoId || inFlightRef.current) return;
    if (!force && hasUpdatesRef.current) return;
    const now = Date.now();
    if (!force && now - lastCheckAtRef.current < FOCUS_THROTTLE_MS) return;
    lastCheckAtRef.current = now;
    inFlightRef.current = true;
    try {
      const active = Date.now() - lastInteractionAtRef.current < ACTIVE_WINDOW_MS;
      if (active) lastActivePingAtRef.current = now;
      const { fingerprint } = await api.getRepoState(repoId, active);
      if (!fingerprint) return;
      latestRef.current = fingerprint;
      if (baselineRef.current === null) {
        baselineRef.current = fingerprint;
      } else if (fingerprint !== baselineRef.current) {
        setHasUpdates(true);
      }
    } catch {
      // Ignore transient errors or older backend without /api/state.
    } finally {
      inFlightRef.current = false;
    }
  }, [repoId]);

  const syncBaseline = useCallback(async () => {
    if (!repoId) return;
    setHasUpdates(false);
    try {
      const { fingerprint } = await api.getRepoState(repoId);
      if (fingerprint) {
        baselineRef.current = fingerprint;
        latestRef.current = fingerprint;
      }
    } catch {
      // Ignore if unavailable.
    }
  }, [repoId]);

  const dismissUpdates = useCallback(() => {
    if (latestRef.current) {
      baselineRef.current = latestRef.current;
    }
    setHasUpdates(false);
  }, []);

  useEffect(() => {
    baselineRef.current = null;
    latestRef.current = null;
    lastCheckAtRef.current = 0;
    setHasUpdates(false);
    if (!repoId) return;

    void checkNow(true);

    const onFocus = () => {
      if (document.visibilityState === 'visible') {
        void checkNow(false);
      }
    };

    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (!hasUpdatesRef.current) {
        void checkNow(false);
        return;
      }
      // Polling is paused while the update banner is shown; still send an occasional
      // keep-alive so active reading doesn't let the Kotlin LSP sessions be released.
      const now = Date.now();
      if (Date.now() - lastInteractionAtRef.current < ACTIVE_WINDOW_MS && now - lastActivePingAtRef.current >= ACTIVE_WINDOW_MS) {
        lastActivePingAtRef.current = now;
        void api.getRepoState(repoId, true).catch(() => {});
      }
    }, POLL_INTERVAL_MS);

    const onInteraction = () => {
      lastInteractionAtRef.current = Date.now();
    };
    const passive = { passive: true, capture: true } as const;

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('pointerdown', onInteraction, passive);
    window.addEventListener('keydown', onInteraction, passive);
    window.addEventListener('wheel', onInteraction, passive);
    window.addEventListener('scroll', onInteraction, passive);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('pointerdown', onInteraction, passive);
      window.removeEventListener('keydown', onInteraction, passive);
      window.removeEventListener('wheel', onInteraction, passive);
      window.removeEventListener('scroll', onInteraction, passive);
    };
  }, [checkNow, repoId]);

  return {
    hasUpdates,
    syncBaseline,
    dismissUpdates,
  };
}
