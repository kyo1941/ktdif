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

export interface RevisionAnalysisState {
  status: AnalysisState['status'];
  detail: string;
  step?: number;
  totalSteps?: number;
  stage?: string;
}

export function useAnalysis(
  repoId: string | null,
  leftRevision: string | null,
  rightRevision: string | null,
  files: Change[],
) {
  const [autoWarm, setAutoWarmState] = useState<boolean>(() => loadAutoWarm());
  const [states, setStates] = useState<Record<string, RevisionAnalysisState>>({});
  const [apiError, setApiError] = useState('');
  const [warmPending, setWarmPending] = useState(false);
  const [syncedKey, setSyncedKey] = useState('');

  const generationRef = useRef(0);
  const warmTimerRef = useRef<number | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const prefetchedKeyRef = useRef('');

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
  const currentSyncKey = repoId && revisionKey ? `${repoId}:${revisionKey}` : '';
  const statusSynced = !currentSyncKey || syncedKey === currentSyncKey;

  const preloadFilesByRevision = useMemo(() => {
    const map: Record<string, string[]> = {};
    if (rightRevision) {
      const paths = files
        .map(f => f.after)
        .filter((p): p is string => Boolean(p && kotlinPath(p)))
        .slice(0, 20);
      if (paths.length) map[rightRevision] = paths;
    }
    if (leftRevision && leftRevision !== rightRevision) {
      const paths = files
        .map(f => f.before)
        .filter((p): p is string => Boolean(p && kotlinPath(p)))
        .slice(0, 20);
      if (paths.length) map[leftRevision] = paths;
    }
    return map;
  }, [files, leftRevision, rightRevision]);

  const preloadFilesRef = useRef(preloadFilesByRevision);
  preloadFilesRef.current = preloadFilesByRevision;
  const preloadKey = useMemo(
    () => Object.entries(preloadFilesByRevision).map(([rev, list]) => `${rev}:${list.join('|')}`).join(';'),
    [preloadFilesByRevision],
  );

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
        const totalSteps = item.totalSteps ?? 4;
        const step = typeof item.step === 'number'
          ? item.step
          : item.status === 'ready'
            ? totalSteps
            : item.status === 'preparing'
              ? (prev[item.revision]?.step ?? 1)
              : 0;
        const stage = item.stage ?? (item.status === 'preparing' ? prev[item.revision]?.stage : '');
        next[item.revision] = { status: item.status, detail: item.detail ?? '', step, totalSteps, stage };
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
      const result = await api.warmAnalysis(repoId, revisions, preloadFilesRef.current);
      if (gen !== generationRef.current) return;
      setWarmPending(false);
      setSyncedKey(currentSyncKey);
      mergeStates(result.states);
      if (result.states.some(item => item.status === 'queued' || item.status === 'preparing')) {
        pollTimerRef.current = window.setTimeout(() => void poll(gen, repoId, revisions), 1_500);
      }
    } catch (error) {
      if (gen !== generationRef.current) return;
      setWarmPending(false);
      handleApiError(error);
    }
  }, [clearTimers, currentSyncKey, handleApiError, mergeStates, poll, repoId, targets]);

  useEffect(() => {
    const gen = ++generationRef.current;
    clearTimers();
    setWarmPending(false);
    if (!repoId || !revisionKey) return;
    const revisions = revisionKey.split(',');
    const syncKey = `${repoId}:${revisionKey}`;

    void api.analysisStatus(repoId, revisions).then(result => {
      if (gen !== generationRef.current) return;
      mergeStates(result.states);
      setSyncedKey(syncKey);

      const hasPreparing = result.states.some(item => item.status === 'preparing');
      const hasQueued = result.states.some(item => item.status === 'queued');
      const hasIdle = result.states.some(item => item.status === 'idle');
      const inFlight = hasPreparing || hasQueued;

      if (inFlight) {
        pollTimerRef.current = window.setTimeout(() => void poll(gen, repoId, revisions), 1_500);
      }

      const allReady = result.states.length === revisions.length && result.states.every(item => item.status === 'ready');
      if (allReady) {
        const readyFiles: Record<string, string[]> = {};
        for (const rev of revisions) {
          const list = preloadFilesRef.current[rev];
          if (list?.length) readyFiles[rev] = list;
        }
        if (Object.keys(readyFiles).length) {
          void api.warmAnalysis(repoId, revisions, readyFiles).catch(() => {});
        }
        return;
      }

      // Auto-warm any idle target (including when the other side is already in flight on an adjacent commit),
      // or promote a queued target stuck behind a stale revision from a previous commit.
      const shouldWarm = autoWarm && (hasIdle || (hasQueued && !hasPreparing));
      if (shouldWarm) {
        setWarmPending(true);
        warmTimerRef.current = window.setTimeout(() => {
          warmTimerRef.current = null;
          if (gen !== generationRef.current) return;
          void api.warmAnalysis(repoId, revisions, preloadFilesRef.current).then(res => {
            if (gen !== generationRef.current) return;
            setWarmPending(false);
            mergeStates(res.states);
            if (pollTimerRef.current === null && res.states.some(item => item.status === 'queued' || item.status === 'preparing')) {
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
      if (gen === generationRef.current) {
        setSyncedKey(syncKey);
        handleApiError(error);
      }
    });

    return () => {
      clearTimers();
    };
  }, [autoWarm, clearTimers, handleApiError, mergeStates, poll, preloadKey, repoId, revisionKey]);

  // The server releases Kotlin LSP sessions after a long idle period. When the user comes back,
  // refresh the status right away (and re-warm if auto-warm is on) so the pill is never stale.
  useEffect(() => {
    if (!repoId || !revisionKey) return;
    const revisions = revisionKey.split(',');
    const syncKey = `${repoId}:${revisionKey}`;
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
        setSyncedKey(syncKey);
        const hasPreparing = result.states.some(item => item.status === 'preparing');
        const hasQueued = result.states.some(item => item.status === 'queued');
        const hasIdle = result.states.some(item => item.status === 'idle');
        const inFlight = hasPreparing || hasQueued;
        if (autoWarm && warmTimerRef.current === null && (hasIdle || (hasQueued && !hasPreparing))) {
          setWarmPending(true);
          return api.warmAnalysis(repoId, revisions, preloadFilesRef.current).then(res => {
            if (gen !== generationRef.current) return;
            setWarmPending(false);
            mergeStates(res.states);
            if (pollTimerRef.current === null && res.states.some(item => item.status === 'queued' || item.status === 'preparing')) {
              pollTimerRef.current = window.setTimeout(() => void poll(gen, repoId, revisions), 1_500);
            }
          }).catch(() => {
            if (gen === generationRef.current) setWarmPending(false);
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
    setStates(prev => ({
      ...prev,
      [revision]: {
        status,
        detail,
        step: status === 'ready' ? 4 : status === 'preparing' ? Math.max(prev[revision]?.step ?? 1, 1) : 0,
        totalSteps: 4,
        stage: status === 'preparing' ? (prev[revision]?.stage || '準備中') : '',
      },
    }));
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
    prefetchedKeyRef.current = '';
    setStates({});
    setApiError('');
    setWarmPending(false);
    setSyncedKey('');
  }, [clearTimers]);

  // Once the "after" revision is warm & ready, ask the server to quietly prefetch references
  // for changed Kotlin declarations so first clicks resolve in 0ms.
  const rightStatus = rightRevision ? states[rightRevision]?.status : undefined;
  useEffect(() => {
    if (!repoId || !rightRevision || !statusSynced || rightStatus !== 'ready') return;
    const ktFiles = files
      .filter((f): f is Change & { after: string } => Boolean(f.after && kotlinPath(f.after)))
      .slice(0, 12)
      .map(f => ({ before: f.before, after: f.after }));
    if (!ktFiles.length) return;
    const key = `${repoId}:${leftRevision ?? ''}:${rightRevision}:${ktFiles.map(f => f.after).join('|')}`;
    if (prefetchedKeyRef.current === key) return;
    prefetchedKeyRef.current = key;
    void api.prefetchReferences(repoId, rightRevision, ktFiles, leftRevision).catch(() => {});
  }, [files, leftRevision, repoId, rightRevision, rightStatus, statusSynced]);

  return {
    targets,
    states,
    autoWarm,
    apiError,
    warmPending,
    statusSynced,
    warmNow,
    toggleAutoWarm,
    markRevisionStatus,
    refreshStatusSoon,
    resetForRepo,
  };
}
