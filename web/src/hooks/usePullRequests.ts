import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { PullRequest } from '../api';

export type PullRequestList =
  | { status: 'loading'; items: PullRequest[] }
  | { status: 'ready'; items: PullRequest[] }
  | { status: 'unavailable'; items: PullRequest[]; reason: string };

const FRESH_FOR_MS = 30_000;

export function usePullRequests(repoId: string | null) {
  const [list, setList] = useState<PullRequestList>({ status: 'loading', items: [] });
  const requestRef = useRef(0);
  const requestedAtRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!repoId) return;
    const request = ++requestRef.current;
    requestedAtRef.current = Date.now();
    setList(previous => ({ status: 'loading', items: previous.items }));
    try {
      const items = await api.listPullRequests(repoId);
      if (request === requestRef.current) setList({ status: 'ready', items });
    } catch (error) {
      if (request !== requestRef.current) return;
      requestedAtRef.current = 0;
      setList({ status: 'unavailable', items: [], reason: error instanceof Error ? error.message : String(error) });
    }
  }, [repoId]);

  const refreshIfStale = useCallback(() => {
    if (Date.now() - requestedAtRef.current > FRESH_FOR_MS) void refresh();
  }, [refresh]);

  useEffect(() => {
    ++requestRef.current;
    setList({ status: 'loading', items: [] });
    void refresh();
  }, [refresh]);

  return { list, refresh, refreshIfStale };
}
