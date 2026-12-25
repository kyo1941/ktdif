import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addThreadComment,
  appendReplyToThread,
  closeAllExceptPending,
  countBulkClosableThreads,
  countBulkDeletableThreads,
  countPendingMessages,
  deleteAllExceptPending,
  deleteMessageFromThread,
  deleteThread,
  editMessageInThread,
  formatReviewForAI,
  isThreadCodeOutdated,
  isThreadOutdatedInView,
  isThreadVisibleInView,
  loadRepoReviewThreads,
  loadReviewThreads,
  saveRepoReviewThreads,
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
  threads = closeAllExceptPending(submitPendingComments(threads));
  assert.ok(threads.every(t => t.status === 'closed'));
  threads = deleteThread(threads, threads[0].id);
  assert.equal(threads.length, 1);
});

test('bulk close and delete leave pending threads untouched', () => {
  const add = (threads: ReturnType<typeof addThreadComment>, path: string) => addThreadComment(threads, {
    path,
    side: 'after',
    startLine: 1,
    endLine: 1,
    codeLines: ['val a = 1'],
    body: path,
  });
  let threads = submitPendingComments(add(add([], 'submitted.kt'), 'replied.kt'));
  threads = appendReplyToThread(threads, threads[1].id, '未送信の返信');
  threads = add(add(threads, 'draft.kt'), 'dismissed.kt');
  threads = setThreadStatus(threads, threads[3].id, 'closed');
  const [, replied, draft] = threads;

  assert.equal(countBulkClosableThreads(threads), 1);
  const closed = closeAllExceptPending(threads);
  assert.deepEqual(closed.map(t => t.status), ['closed', 'open', 'open', 'closed']);
  assert.equal(closed[1], replied);
  assert.equal(closed[2], draft);
  assert.equal(countPendingMessages(closed), 2);
  assert.equal(countBulkClosableThreads(closed), 0);

  assert.equal(countBulkDeletableThreads(threads), 2);
  const remaining = deleteAllExceptPending(threads);
  assert.deepEqual(remaining, [replied, draft]);
  assert.equal(countBulkDeletableThreads(remaining), 0);
});

test('repo-wide comments unify multiple commits, migrate legacy keys, and detect outdated lines', () => {
  const originA = {
    scopeKey: 'commit:aaaaaaa1111111',
    label: 'aaaaaaa',
    leftRevision: '0000000',
    rightRevision: 'aaaaaaa1111111',
    mode: 'commit' as const,
    commitRev: 'aaaaaaa1111111',
  };
  const originB = {
    scopeKey: 'commit:bbbbbbb2222222',
    label: 'bbbbbbb',
    leftRevision: 'aaaaaaa1111111',
    rightRevision: 'bbbbbbb2222222',
    mode: 'commit' as const,
    commitRev: 'bbbbbbb2222222',
  };

  let threads = addThreadComment([], {
    path: 'src/App.kt',
    side: 'after',
    startLine: 10,
    endLine: 10,
    codeLines: ['val x = 1'],
    origin: originA,
    body: 'Commit A への指摘',
  });
  // Same file+line on a different commit creates a separate thread instead of merging
  threads = addThreadComment(threads, {
    path: 'src/App.kt',
    side: 'after',
    startLine: 10,
    endLine: 10,
    codeLines: ['val x = 2'],
    origin: originB,
    body: 'Commit B への指摘',
  });
  assert.equal(threads.length, 2);
  assert.equal(countPendingMessages(threads), 2);

  // Visibility: Commit A thread is visible on Commit A, hidden on Commit B,
  // while Commit B thread is also visible on PR diff whose HEAD matches Commit B.
  const viewA = { scopeKey: originA.scopeKey, leftRevision: '0000000', rightRevision: 'aaaaaaa1111111' };
  const viewB = { scopeKey: originB.scopeKey, leftRevision: 'aaaaaaa1111111', rightRevision: 'bbbbbbb2222222' };
  const viewPr = { scopeKey: 'pr:main..feat', leftRevision: '0000000', rightRevision: 'bbbbbbb2222222' };

  assert.equal(isThreadVisibleInView(threads[0], viewA), true);
  assert.equal(isThreadVisibleInView(threads[0], viewB), false);
  assert.equal(isThreadVisibleInView(threads[0], viewPr), false);
  assert.equal(isThreadVisibleInView(threads[1], viewPr), true);

  // Outdated detection when code at line 10 changed from 'val x = 1' to 'val x = 2'
  const lookupB = new Map([['after:10', { text: 'val x = 2' }]]);
  assert.equal(isThreadCodeOutdated(threads[0], lookupB), true);
  assert.equal(isThreadCodeOutdated(threads[1], lookupB), false);
  assert.equal(isThreadOutdatedInView(threads[0], viewPr, lookupB), true);
  assert.equal(isThreadOutdatedInView(threads[1], viewPr, lookupB), false);
  // In Commit B view, exact line 10 changed text -> Commit A thread is outdated
  assert.equal(isThreadOutdatedInView(threads[0], viewB, lookupB), true);
  // In Commit B view where line 10 is NOT in Commit B's hunk -> NOT falsely marked outdated
  const lookupOtherLine = new Map([['after:50', { text: 'val y = 9' }]]);
  assert.equal(isThreadOutdatedInView(threads[0], viewB, lookupOtherLine), false);

  // Multi-commit Markdown export combines both commits and tags outdated thread
  const md = formatReviewForAI(threads, {
    decision: 'request_changes',
    outdatedThreadIds: new Set([threads[0].id]),
  });
  assert.match(md, /対象: 複数コミット \(`aaaaaaa`, `bbbbbbb`\)/);
  assert.match(md, /### `src\/App\.kt` L10 \(変更後 · `aaaaaaa` · Outdated\)/);
  assert.match(md, /### `src\/App\.kt` L10 \(変更後 · `bbbbbbb`\)/);
  assert.match(md, /- Commit A への指摘/);
  assert.match(md, /- Commit B への指摘/);

  // Legacy per-scope storage migrates into unified repo storage
  const map = new Map<string, string>();
  const storage = {
    get length() { return map.size; },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
  saveReviewThreads('/repo', 'commit:1111111abcdef', [
    { ...threads[0], id: 'legacy-1', origin: undefined },
  ], storage);
  saveReviewThreads('/repo', 'pr:main..feat', [
    { ...threads[1], id: 'legacy-2', origin: undefined },
  ], storage);

  const migrated = loadRepoReviewThreads('/repo', storage);
  assert.equal(migrated.length, 2);
  const m1 = migrated.find(t => t.id === 'legacy-1');
  const m2 = migrated.find(t => t.id === 'legacy-2');
  assert.equal(m1?.origin?.label, '1111111');
  assert.equal(m1?.origin?.commitRev, '1111111abcdef');
  assert.equal(m2?.origin?.label, 'main ← feat');
  assert.equal(m2?.origin?.mode, 'pr');
  // Legacy keys removed and unified repo bucket saved
  assert.equal(map.size, 1);
  saveRepoReviewThreads('/repo', migrated, storage);
  assert.equal(loadRepoReviewThreads('/repo', storage).length, 2);
});
