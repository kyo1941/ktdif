import { useState } from 'react';
import { formatLineRange } from '../lib/comments';
import type { CommentSide, QuoteLineKind, ReviewThread } from '../lib/comments';
import { kotlinPath, tokenizeKotlinLine } from '../lib/diff';
import { EditPencilIcon, TrashIcon } from './Icons';

export interface CommentActions {
  onAddComment: (input: {
    path: string;
    side: CommentSide;
    startLine: number;
    endLine: number;
    codeLines: string[];
    codeLineKinds?: QuoteLineKind[];
    body: string;
  }) => void;
  onReplyThread: (threadId: string, body: string) => void;
  onEditMessage: (threadId: string, messageId: string, body: string) => void;
  onToggleThreadStatus: (threadId: string, nextStatus: 'open' | 'closed') => void;
  onDeleteThread: (threadId: string) => void;
  onDeleteMessage: (threadId: string, messageId: string) => void;
}

function HighlightedQuoteCode({ text, isKotlin }: { text: string; isKotlin: boolean }) {
  const tokens = tokenizeKotlinLine(text, isKotlin);
  return (
    <code className="comment-quote-code">
      {tokens.map((token, idx) => {
        if (token.kind === 'plain') return <span key={idx}>{token.text}</span>;
        if (token.kind === 'comment') return <span key={idx} className="tok-comment">{token.text}</span>;
        if (token.kind === 'literal') return <span key={idx} className="tok-literal">{token.text}</span>;
        if (token.kind === 'annotation') return <span key={idx} className="tok-annotation">{token.text}</span>;
        if (token.kind === 'number') return <span key={idx} className="tok-number">{token.text}</span>;
        if (token.kind === 'keyword') return <span key={idx} className="tok-keyword">{token.text}</span>;
        if (token.kind === 'type') return <span key={idx} className="tok-type">{token.text}</span>;
        return <span key={idx}>{token.text}</span>;
      })}
    </code>
  );
}

function SelectedCodePreview({
  path,
  startLine,
  codeLines,
  codeLineKinds,
}: {
  path: string;
  startLine: number;
  codeLines: string[];
  codeLineKinds?: QuoteLineKind[];
}) {
  if (!codeLines.length) return null;
  const isKotlin = kotlinPath(path);
  return (
    <div className="comment-code-quote" aria-label="選択したコード">
      <div className="comment-code-quote-inner">
        {codeLines.map((line, idx) => {
          const kind: QuoteLineKind = codeLineKinds?.[idx] ?? 'context';
          const sign = kind === 'addition' ? '+' : kind === 'deletion' ? '−' : '';
          return (
            <div key={idx} className={`comment-quote-row ${kind}`}>
              <span className="comment-quote-num">{startLine + idx}</span>
              <span className="comment-quote-sign" aria-hidden="true">{sign}</span>
              <HighlightedQuoteCode text={line} isKotlin={isKotlin} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface InlineCommentComposerProps {
  path: string;
  side: CommentSide;
  startLine: number;
  endLine: number;
  codeLines: string[];
  codeLineKinds?: QuoteLineKind[];
  onSubmit: (body: string) => void;
  onCancel: () => void;
}

export function InlineCommentComposer({
  path,
  side,
  startLine,
  endLine,
  codeLines,
  codeLineKinds,
  onSubmit,
  onCancel,
}: InlineCommentComposerProps) {
  const [body, setBody] = useState('');

  const submit = () => {
    const trimmed = body.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
    setBody('');
  };

  return (
    <div className="comment-composer">
      <div className="comment-composer-header">
        <span className={`side-badge ${side}`}>{side === 'before' ? '変更前' : '変更後'}</span>
        <code className="comment-line-tag">{formatLineRange(startLine, endLine)}</code>
        <span className="pending-pill">Pending</span>
        <span className="comment-composer-hint">⌘+Enter で追加</span>
      </div>
      <SelectedCodePreview
        path={path}
        startLine={startLine}
        codeLines={codeLines}
        codeLineKinds={codeLineKinds}
      />
      <textarea
        className="comment-textarea"
        rows={3}
        autoFocus
        placeholder="指摘内容や修正してほしい点を記入…"
        value={body}
        onChange={e => setBody(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onCancel();
          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="comment-composer-actions">
        <button type="button" className="ghost-btn" onClick={onCancel}>
          キャンセル
        </button>
        <button type="button" className="primary" disabled={!body.trim()} onClick={submit}>
          コメントを追加
        </button>
      </div>
    </div>
  );
}

interface InlineThreadCardProps {
  thread: ReviewThread;
  fallbackCodeLineKinds?: QuoteLineKind[];
  outdated?: boolean;
  actions: CommentActions;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
}

export function InlineThreadCard({ thread, fallbackCodeLineKinds, outdated = false, actions }: InlineThreadCardProps) {
  const [replying, setReplying] = useState(false);
  const [replyBody, setReplyBody] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const [expandedClosed, setExpandedClosed] = useState(false);

  const rangeLabel = formatLineRange(thread.startLine, thread.endLine);
  const hasPending = thread.messages.some(m => m.pending);

  const submitReply = () => {
    const trimmed = replyBody.trim();
    if (!trimmed) return;
    actions.onReplyThread(thread.id, trimmed);
    setReplyBody('');
    setReplying(false);
  };

  const saveEdit = (messageId: string) => {
    const trimmed = editBody.trim();
    if (!trimmed) return;
    actions.onEditMessage(thread.id, messageId, trimmed);
    setEditingId(null);
    setEditBody('');
  };

  if (thread.status === 'closed' && !expandedClosed) {
    const firstLine = thread.messages[0]?.body.split(/\r?\n/)[0] ?? '';
    return (
      <div className="comment-thread closed-bar" data-thread-id={thread.id}>
        <div className="closed-bar-left">
          <span className="closed-pill">Closed</span>
          {outdated && (
            <span className="outdated-pill" title="コメント作成時から対象コードが変更されています">Outdated</span>
          )}
          <span className={`side-badge ${thread.side}`}>{thread.side === 'before' ? '変更前' : '変更後'}</span>
          <code className="comment-line-tag">{rangeLabel}</code>
          <span className="closed-preview">{firstLine}</span>
          {thread.messages.length > 1 && (
            <span className="count-pill">{thread.messages.length}件</span>
          )}
        </div>
        <div className="closed-bar-actions">
          <button type="button" className="link-btn" onClick={() => setExpandedClosed(true)}>
            表示
          </button>
          <button
            type="button"
            className="ghost-btn comment-mini-btn"
            onClick={() => actions.onToggleThreadStatus(thread.id, 'open')}
          >
            Reopen
          </button>
          <button
            type="button"
            className="icon-btn comment-icon-delete"
            title="スレッドを削除"
            aria-label="スレッドを削除"
            onClick={() => actions.onDeleteThread(thread.id)}
          >
            <TrashIcon />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`comment-thread${thread.status === 'closed' ? ' is-closed' : ''}${hasPending ? ' has-pending' : ''}`}
      data-thread-id={thread.id}
    >
      <div className="comment-thread-header">
        <div className="comment-thread-meta">
          <span className={`side-badge ${thread.side}`}>{thread.side === 'before' ? '変更前' : '変更後'}</span>
          <code className="comment-line-tag">{rangeLabel}</code>
          {hasPending && thread.status === 'open' && <span className="pending-pill">Pending</span>}
          {outdated && (
            <span className="outdated-pill" title="コメント作成時から対象コードが変更されています">Outdated</span>
          )}
          {thread.status === 'closed' && <span className="closed-pill">Closed</span>}
        </div>
        <div className="comment-thread-actions">
          {thread.status === 'closed' ? (
            <>
              <button type="button" className="link-btn" onClick={() => setExpandedClosed(false)}>
                畳む
              </button>
              <button
                type="button"
                className="ghost-btn comment-mini-btn"
                onClick={() => {
                  setExpandedClosed(false);
                  actions.onToggleThreadStatus(thread.id, 'open');
                }}
              >
                Reopen
              </button>
            </>
          ) : (
            <button
              type="button"
              className="ghost-btn comment-mini-btn"
              onClick={() => actions.onToggleThreadStatus(thread.id, 'closed')}
            >
              Close
            </button>
          )}
          <button
            type="button"
            className="icon-btn comment-icon-delete"
            title="スレッドを削除"
            aria-label="スレッドを削除"
            onClick={() => actions.onDeleteThread(thread.id)}
          >
            <TrashIcon />
          </button>
        </div>
      </div>

      <SelectedCodePreview
        path={thread.path}
        startLine={thread.startLine}
        codeLines={thread.codeLines}
        codeLineKinds={thread.codeLineKinds ?? fallbackCodeLineKinds}
      />

      <div className="comment-messages">
        {thread.messages.map(message => {
          const isEditing = editingId === message.id;
          return (
            <div key={message.id} className="comment-message">
              {isEditing ? (
                <div className="comment-edit-box">
                  <textarea
                    className="comment-textarea"
                    rows={3}
                    autoFocus
                    value={editBody}
                    onChange={e => setEditBody(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setEditingId(null);
                      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        saveEdit(message.id);
                      }
                    }}
                  />
                  <div className="comment-composer-actions">
                    <button type="button" className="ghost-btn" onClick={() => setEditingId(null)}>
                      キャンセル
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={!editBody.trim()}
                      onClick={() => saveEdit(message.id)}
                    >
                      保存
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="comment-message-body">{message.body}</div>
                  <div className="comment-message-side">
                    {message.pending && <span className="pending-dot" title="Pending（編集可能）" />}
                    <span className="comment-time">{formatTime(message.createdAt)}</span>
                    {message.pending && (
                      <button
                        type="button"
                        className="icon-btn comment-icon-edit"
                        title="コメントを編集"
                        aria-label="コメントを編集"
                        onClick={() => {
                          setEditingId(message.id);
                          setEditBody(message.body);
                        }}
                      >
                        <EditPencilIcon />
                      </button>
                    )}
                    {thread.messages.length > 1 && (
                      <button
                        type="button"
                        className="icon-btn comment-icon-delete"
                        title="このコメントを削除"
                        aria-label="このコメントを削除"
                        onClick={() => actions.onDeleteMessage(thread.id, message.id)}
                      >
                        <TrashIcon />
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>

      {thread.status === 'open' && (
        <div className="comment-thread-footer">
          {replying ? (
            <div className="comment-reply-box">
              <textarea
                className="comment-textarea"
                rows={2}
                autoFocus
                placeholder="追加コメントを記入…（⌘+Enter で追記）"
                value={replyBody}
                onChange={e => setReplyBody(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setReplying(false);
                  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    submitReply();
                  }
                }}
              />
              <div className="comment-composer-actions">
                <button type="button" className="ghost-btn" onClick={() => setReplying(false)}>
                  キャンセル
                </button>
                <button type="button" className="primary" disabled={!replyBody.trim()} onClick={submitReply}>
                  追記する
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="comment-reply-trigger" onClick={() => setReplying(true)}>
              追加コメントを書く…
            </button>
          )}
        </div>
      )}
    </div>
  );
}
