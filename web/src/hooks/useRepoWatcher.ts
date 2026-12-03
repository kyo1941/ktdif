import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';

const POLL_INTERVAL_MS = 4000;
const FOCUS_THROTTLE_MS = 1000;

export function useRepoWatcher(repoId: string | null) {
  const [hasUpdates, setHasUpdates] = useState(false);
  const baselineRef = useRef<string | null>(null);
  const latestRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);
  const lastCheckAtRef = useRef(0);
  const hasUpdatesRef = useRef(false);
  hasUpdatesRef.current = hasUpdates;

  const checkNow = useCallback(async (force = false) => {
    if (!repoId || inFlightRef.current) return;
    if (!force && hasUpdatesRef.current) return;
    const now = Date.now();
    if (!force && now - lastCheckAtRef.current < FOCUS_THROTTLE_MS) return;
    lastCheckAtRef.current = now;
    inFlightRef.current = true;
    try {
      const { fingerprint } = await api.getRepoState(repoId);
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
      if (document.visibilityState === 'visible' && !hasUpdatesRef.current) {
        void checkNow(false);
      }
    }, POLL_INTERVAL_MS);

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [checkNow, repoId]);

  return {
    hasUpdates,
    syncBaseline,
    dismissUpdates,
  };
}
