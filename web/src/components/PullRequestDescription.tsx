import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { PullRequest } from '../api';

const MEDIA_RENEWAL_INTERVAL_MS = 60_000;

type Description =
  | { status: 'loading' }
  | { status: 'loaded'; html: string }
  | { status: 'error'; reason: string };

interface PullRequestDescriptionProps {
  repoId: string;
  pullRequest: PullRequest;
  shownRevision: string | null;
  onOpenPullRequest: () => void;
}

function withExternalLinks(html: string): string {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  for (const link of parsed.querySelectorAll('a[href]')) {
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noreferrer');
  }
  return parsed.body.innerHTML;
}

export function PullRequestDescription({ repoId, pullRequest, shownRevision, onOpenPullRequest }: PullRequestDescriptionProps) {
  const [description, setDescription] = useState<Description>({ status: 'loading' });
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const loadedAtRef = useRef(0);
  const { number, updatedAt } = pullRequest;

  const load = useCallback(async (isCurrent: () => boolean) => {
    loadedAtRef.current = Date.now();
    try {
      const { html } = await api.pullRequestDescription(repoId, number);
      if (isCurrent()) setDescription({ status: 'loaded', html: withExternalLinks(html) });
    } catch (error) {
      if (isCurrent()) setDescription({ status: 'error', reason: error instanceof Error ? error.message : String(error) });
    }
  }, [number, repoId]);

  useEffect(() => {
    let current = true;
    void load(() => current);
    return () => { current = false; };
  }, [load, updatedAt]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    let current = true;
    // 非公開リポジトリの画像と動画の URL は数分で失効するため、読み込みに失敗したら取り直す。
    const renewMedia = () => {
      if (Date.now() - loadedAtRef.current > MEDIA_RENEWAL_INTERVAL_MS) void load(() => current);
    };
    body.addEventListener('error', renewMedia, true);
    return () => {
      current = false;
      body.removeEventListener('error', renewMedia, true);
    };
  }, [description, load]);

  return (
    <section className="pull-description" aria-label={`PR #${number} の説明`}>
      <header className="pull-description-header">
        <strong>{pullRequest.title}</strong>
        <span>
          #{number} · {pullRequest.author}
          {pullRequest.draft && <span className="pull-draft">Draft</span>}
        </span>
        <a href={pullRequest.url} target="_blank" rel="noreferrer">GitHub で開く</a>
      </header>
      {shownRevision && shownRevision !== pullRequest.headRevision && (
        <div className="pull-description-notice">
          表示中の差分は、GitHub 上の PR の最新コミットと異なります。
          <button type="button" className="link-btn" onClick={onOpenPullRequest}>PR の最新を開く</button>
        </div>
      )}
      {description.status === 'loading' && <p className="pull-description-note" role="status">読み込み中…</p>}
      {description.status === 'error' && <p className="pull-description-note" role="alert">{description.reason}</p>}
      {description.status === 'loaded' && (description.html
        ? <div ref={bodyRef} className="pull-description-body" dangerouslySetInnerHTML={{ __html: description.html }} />
        : <p className="pull-description-note">説明はありません</p>)}
    </section>
  );
}
