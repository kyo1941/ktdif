import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { AnalysisState, Change } from '../api';
import { kotlinPath } from '../lib/diff';
import { loadAutoWarm, saveAutoWarm } from '../lib/storage';

export interface KotlinTarget {
  side: 'before' | 'after';
  label: string;
  revision: string;
}

export function useAnalysis(
  repoId: string | null,
  leftRevision: string | null,
  rightRevision: string | null,
  files: Change[],
) {
  const [autoWarm, setAutoWarmState] = useState<boolean>(() => loadAutoWarm());
  const [states, setStates] = useState<Record<string, { status: AnalysisState['status']; detail: string }>>({});
  const [apiError, setApiError] = useState('');
  const [warmPending, setWarmPending] = useState(false);

  const generationRef = useRef(0);
  const warmTimerRef = useRef<number | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const targets = useMemo<KotlinTarget[]>(() => {
    if (!repoId) return [];
    const list: KotlinTarget[] = [];
    if (rightRevision && files.some(file => kotlinPath(file.after))) {
      list.push({ side: 'after', label: '変更後', revision: rightRevision });
    }
    if (leftRevision && leftRevision !== rightRevision && files.some(file => kotlinPath(file.before))) {
      list.push({ side: 'before', label: '変更前', revision: leftRevision });
    }
    return list;
  }, [repoId, leftRevision, rightRevision, files]);

  const revisionKey = targets.map(t => t.revision).join(',');

  const clearTimers = useCallback(() => {
    if (warmTimerRef.current !== null) {
      window.clearTimeout(warmTimerRef.current);
      warmTimerRef.current = null;
    }
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const mergeStates = useCallback((items: AnalysisState[]) => {
    setApiError('');
    setStates(prev => {
      const next = { ...prev };
      for (const item of items) {
        next[item.revision] = { status: item.status, detail: item.detail ?? '' };
      }
      return next;
    });
  }, []);

  const handleApiError = useCallback((error: unknown) => {
    const message = error instanceof Error ? error.message : '';
    setApiError(/not found/i.test(message) ? '解析 API 未対応（サーバー再起動が必要）' : '解析ステータス取得エラー');
  }, []);

  const poll = useCallback(async (gen: number, activeRepoId: string, revisions: string[]) => {
    pollTimerRef.current = null;
    if (gen !== generationRef.current || !revisions.length) return;
    try {
      const result = await api.analysisStatus(activeRepoId, revisions);
      if (gen !== generationRef.current) return;
      mergeStates(result.states);
      if (result.states.some(item => item.status === 'queued' || item.status === 'preparing')) {
        pollTimerRef.current = window.setTimeout(() => void poll(gen, activeRepoId, revisions), 1_500);
      }
    } catch (error) {
      if (gen === generationRef.current) handleApiError(error);
    }
  }, [handleApiError, mergeStates]);

  const warmNow = useCallback(async () => {
    if (!repoId || !targets.length) return;
    const revisions = targets.map(t => t.revision);
    const gen = ++generationRef.current;
    clearTimers();
    setWarmPending(true);
    setApiError('');
    try {
      const result = await api.warmAnalysis(repoId, revisions);
      if (gen !== generationRef.current) return;
      setWarmPending(false);
      mergeStates(result.states);
      if (result.states.some(item => item.status === 'queued' || item.status === 'preparing')) {
        pollTimerRef.current = window.setTimeout(() => void poll(gen, repoId, revisions), 1_500);
      }
    } catch (error) {
      if (gen !== generationRef.current) return;
      setWarmPending(false);
      handleApiError(error);
    }
  }, [clearTimers, handleApiError, mergeStates, poll, repoId, targets]);

  useEffect(() => {
    const gen = ++generationRef.current;
    clearTimers();
    setWarmPending(false);
    if (!repoId || !revisionKey) return;
    const revisions = revisionKey.split(',');

    void api.analysisStatus(repoId, revisions).then(result => {
      if (gen !== generationRef.current) return;
      mergeStates(result.states);
      const inFlight = result.states.some(item => item.status === 'queued' || item.status === 'preparing');
      if (inFlight) {
        pollTimerRef.current = window.setTimeout(() => void poll(gen, repoId, revisions), 1_500);
        return;
      }
      if (autoWarm && result.states.some(item => item.status === 'idle')) {
        setWarmPending(true);
        warmTimerRef.current = window.setTimeout(() => {
          warmTimerRef.current = null;
          if (gen !== generationRef.current) return;
          void api.warmAnalysis(repoId, revisions).then(res => {
            if (gen !== generationRef.current) return;
            setWarmPending(false);
            mergeStates(res.states);
            if (res.states.some(item => item.status === 'queued' || item.status === 'preparing')) {
              pollTimerRef.current = window.setTimeout(() => void poll(gen, repoId, revisions), 1_500);
            }
          }).catch(error => {
            if (gen !== generationRef.current) return;
            setWarmPending(false);
            handleApiError(error);
          });
        }, 900);
      }
    }).catch(error => {
      if (gen === generationRef.current) handleApiError(error);
    });

    return () => {
      clearTimers();
    };
  }, [autoWarm, clearTimers, handleApiError, mergeStates, poll, repoId, revisionKey]);

  // The server releases Kotlin LSP sessions after a long idle period. When the user comes back,
  // refresh the status right away (and re-warm if auto-warm is on) so the pill is never stale.
  useEffect(() => {
    if (!repoId || !revisionKey) return;
    const revisions = revisionKey.split(',');
    let lastAt = 0;
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastAt < 1_000) return;
      lastAt = now;
      const gen = generationRef.current;
      void api.analysisStatus(repoId, revisions).then(result => {
        if (gen !== generationRef.current) return;
        mergeStates(result.states);
        const inFlight = result.states.some(item => item.status === 'queued' || item.status === 'preparing');
        if (!inFlight && autoWarm && result.states.some(item => item.status === 'idle')) {
          return api.warmAnalysis(repoId, revisions).then(res => {
            if (gen !== generationRef.current) return;
            mergeStates(res.states);
            if (pollTimerRef.current === null && res.states.some(item => item.status === 'queued' || item.status === 'preparing')) {
              pollTimerRef.current = window.setTimeout(() => void poll(gen, repoId, revisions), 1_500);
            }
          });
        }
        if (inFlight && pollTimerRef.current === null) {
          pollTimerRef.current = window.setTimeout(() => void poll(gen, repoId, revisions), 1_500);
        }
      }).catch(() => {});
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [autoWarm, mergeStates, poll, repoId, revisionKey]);

  const toggleAutoWarm = useCallback(async () => {
    const next = !autoWarm;
    saveAutoWarm(next);
    setAutoWarmState(next);
    if (!next && repoId) {
      ++generationRef.current;
      clearTimers();
      setWarmPending(false);
      await api.cancelWarm(repoId).catch(() => {});
      if (targets.length) {
        const res = await api.analysisStatus(repoId, targets.map(t => t.revision)).catch(() => null);
        if (res) mergeStates(res.states);
      }
    }
  }, [autoWarm, clearTimers, mergeStates, repoId, targets]);

  const markRevisionStatus = useCallback((revision: string, status: AnalysisState['status'], detail = '') => {
    setStates(prev => ({ ...prev, [revision]: { status, detail } }));
  }, []);

  const refreshStatusSoon = useCallback((delayMs = 0) => {
    if (!repoId || !targets.length) return;
    const revisions = targets.map(t => t.revision);
    const gen = generationRef.current;
    if (delayMs === 0) {
      void poll(gen, repoId, revisions);
    } else if (pollTimerRef.current === null) {
      pollTimerRef.current = window.setTimeout(() => void poll(gen, repoId, revisions), delayMs);
    }
  }, [poll, repoId, targets]);

  const resetForRepo = useCallback(() => {
    ++generationRef.current;
    clearTimers();
    setStates({});
    setApiError('');
    setWarmPending(false);
  }, [clearTimers]);

  return {
    targets,
    states,
    autoWarm,
    apiError,
    warmPending,
    warmNow,
    toggleAutoWarm,
    markRevisionStatus,
    refreshStatusSoon,
    resetForRepo,
  };
}
