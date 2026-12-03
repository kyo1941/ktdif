import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addThreadComment,
  appendReplyToThread,
  closeAllThreads,
  countPendingMessages,
  deleteMessageFromThread,
  deleteThread,
  editMessageInThread,
  formatReviewForAI,
  loadReviewThreads,
  saveReviewThreads,
  setThreadStatus,
  submitPendingComments,
} from '../web/src/lib/comments.ts';

test('comments enforce non-empty body, allow editing only while pending, and support ranges', () => {
  let threads = addThreadComment([], {
    path: 'src/App.kt',
    side: 'after',
    startLine: 15,
    endLine: 12,
    codeLines: ['line 12', 'line 13', 'line 14', 'line 15'],
    body: '   \n\t  ',
  });
  assert.equal(threads.length, 0);

  threads = addThreadComment(threads, {
    path: 'src/App.kt',
    side: 'after',
    startLine: 15,
    endLine: 12,
    codeLines: ['line 12', 'line 13', 'line 14', 'line 15'],
    body: '最初の指摘',
  });
  assert.equal(threads.length, 1);
  assert.equal(threads[0].startLine, 12);
  assert.equal(threads[0].endLine, 15);
  assert.equal(threads[0].messages[0].pending, true);
  assert.equal(countPendingMessages(threads), 1);

  const threadId = threads[0].id;
  const msgId = threads[0].messages[0].id;

  // Reject whitespace-only edit
  threads = editMessageInThread(threads, threadId, msgId, '   ');
  assert.equal(threads[0].messages[0].body, '最初の指摘');

  // Allow valid edit while pending
  threads = editMessageInThread(threads, threadId, msgId, '修正後の指摘');
  assert.equal(threads[0].messages[0].body, '修正後の指摘');

  // Submit locks pending messages against further edits
  threads = submitPendingComments(threads);
  assert.equal(countPendingMessages(threads), 0);
  threads = editMessageInThread(threads, threadId, msgId, '提出後の変更');
  assert.equal(threads[0].messages[0].body, '修正後の指摘');

  // Appending a new reply creates a new pending message
  threads = appendReplyToThread(threads, threadId, '追加の補足');
  assert.equal(threads[0].messages.length, 2);
  assert.equal(threads[0].messages[1].pending, true);
  assert.equal(countPendingMessages(threads), 1);

  // Deleting individual message leaves thread intact
  threads = deleteMessageFromThread(threads, threadId, threads[0].messages[1].id);
  assert.equal(threads[0].messages.length, 1);
});

test('close, reopen, closeAll, delete, storage roundtrip, and AI Markdown export', () => {
  let threads = addThreadComment([], {
    path: 'src/B.kt',
    side: 'after',
    startLine: 10,
    endLine: 12,
    codeLines: ['val a = 1', 'val b = 2', 'val c = 3'],
    codeLineKinds: ['context', 'addition', 'addition'],
    body: 'ここを関数に切り出したい',
  });
  threads = addThreadComment(threads, {
    path: 'src/A.kt',
    side: 'before',
    startLine: 5,
    endLine: 5,
    codeLines: ['oldCall()'],
    body: '削除された処理の意図を確認したい',
  });

  // Close one thread and verify it is excluded from AI export
  threads = setThreadStatus(threads, threads[1].id, 'closed');
  const mdBlankSummary = formatReviewForAI(threads, { decision: 'request_changes', summary: '   ' });
  assert.match(mdBlankSummary, /^## Review: Request changes/);
  assert.match(mdBlankSummary, /### `src\/B\.kt` L10-L12 \(変更後\)/);
  assert.match(mdBlankSummary, /```kotlin\nval a = 1\nval b = 2\nval c = 3\n```/);
  assert.match(mdBlankSummary, /- ここを関数に切り出したい/);
  assert.doesNotMatch(mdBlankSummary, /src\/A\.kt/);

  // Reopen and export with summary
  threads = setThreadStatus(threads, threads[1].id, 'open');
  const mdWithSummary = formatReviewForAI(threads, {
    decision: 'comment',
    summary: '全体確認しました',
    scopeLabel: '`main ← feat`',
  });
  assert.match(mdWithSummary, /^## Review: Comment/);
  assert.match(mdWithSummary, /全体確認しました/);
  assert.match(mdWithSummary, /### `src\/A\.kt` L5 \(変更前\)/);

  // After submitting, already-submitted comments must not be re-exported
  threads = submitPendingComments(threads);
  assert.equal(countPendingMessages(threads), 0);
  const mdAfterSubmit = formatReviewForAI(threads, {
    decision: 'comment',
    summary: '追加確認のみ',
  });
  assert.match(mdAfterSubmit, /^## Review: Comment/);
  assert.match(mdAfterSubmit, /追加確認のみ/);
  assert.doesNotMatch(mdAfterSubmit, /src\/A\.kt/);
  assert.doesNotMatch(mdAfterSubmit, /src\/B\.kt/);
  assert.doesNotMatch(mdAfterSubmit, /---/);

  // Adding a new pending reply on an already-submitted thread exports only the new pending reply
  threads = appendReplyToThread(threads, threads[0].id, 'ここも追加で直してほしい');
  assert.equal(countPendingMessages(threads), 1);
  const mdWithReply = formatReviewForAI(threads, { decision: 'request_changes' });
  assert.match(mdWithReply, /### `src\/B\.kt` L10-L12 \(変更後\)/);
  assert.match(mdWithReply, /- ここも追加で直してほしい/);
  assert.doesNotMatch(mdWithReply, /ここを関数に切り出したい/);

  // Storage persistence roundtrip
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k), setItem: (k: string, v: string) => { store.set(k, v); } };
  saveReviewThreads('/repo', 'pr:main..feat', threads, storage);
  const loaded = loadReviewThreads('/repo', 'pr:main..feat', storage);
  assert.equal(loaded.length, 2);
  assert.deepEqual(loaded[0].codeLineKinds, ['context', 'addition', 'addition']);

  // Close all and delete
  threads = closeAllThreads(threads);
  assert.ok(threads.every(t => t.status === 'closed'));
  threads = deleteThread(threads, threads[0].id);
  assert.equal(threads.length, 1);
});
