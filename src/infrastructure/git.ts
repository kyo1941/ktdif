import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { requirePath, requireRevision, ReviewError } from '../application/review.ts';

import type { Change, CommitDecoration, CommitEntry, CommitRange, Comparison, GitRef, RepoDefaults } from '../application/service.ts';

const exec = promisify(execFile);

export async function git(cwd: string, args: string[], signal?: AbortSignal): Promise<Buffer> {
  const { stdout } = await exec('git', ['--no-optional-locks', ...args], {
    cwd,
    encoding: 'buffer',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 30_000,
    signal,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout;
}

async function gitText(cwd: string, ...args: string[]): Promise<string> {
  return (await git(cwd, args)).toString('utf8');
}

export async function openRepository(path: string): Promise<string> {
  if (!path || !(await stat(resolve(path)).catch(() => null))?.isDirectory()) {
    throw new ReviewError('Choose a directory in a local Git repository.');
  }
  try {
    return (await gitText(resolve(path), 'rev-parse', '--show-toplevel')).replace(/\n$/, '');
  } catch {
    throw new ReviewError('This directory is outside a Git working tree.');
  }
}

const logFormat = '%H%x00%P%x00%aN%x00%aI%x00%s%x00%D';

export function parseDecorations(raw: string): CommitDecoration[] {
  if (!raw.trim()) return [];
  const result: CommitDecoration[] = [];
  for (const part of raw.split(',')) {
    const token = part.trim();
    if (!token) continue;
    if (token === 'HEAD') {
      result.push({ name: 'HEAD', kind: 'head', head: true });
      continue;
    }
    if (token.startsWith('HEAD -> ')) {
      const target = token.slice('HEAD -> '.length).trim();
      const name = target.startsWith('refs/heads/') ? target.slice('refs/heads/'.length) : target;
      result.push({ name, kind: 'local', head: true });
      continue;
    }
    if (token.startsWith('tag: ')) {
      const target = token.slice('tag: '.length).trim();
      const name = target.startsWith('refs/tags/') ? target.slice('refs/tags/'.length) : target;
      result.push({ name, kind: 'tag' });
      continue;
    }
    if (token.startsWith('refs/heads/')) {
      result.push({ name: token.slice('refs/heads/'.length), kind: 'local' });
      continue;
    }
    if (token.startsWith('refs/remotes/')) {
      const name = token.slice('refs/remotes/'.length);
      if (name.endsWith('/HEAD')) continue;
      result.push({ name, kind: 'remote' });
      continue;
    }
    if (token.startsWith('refs/tags/')) {
      result.push({ name: token.slice('refs/tags/'.length), kind: 'tag' });
    }
  }
  return result;
}

function parseLog(text: string): CommitEntry[] {
  const fields = text.split('\0');
  const commits: CommitEntry[] = [];
  for (let index = 0; index + 5 < fields.length; index += 6) {
    const [revision, parents, author, date, subject, decoration] = fields.slice(index, index + 6);
    const refs = parseDecorations(decoration);
    const entry: CommitEntry = {
      revision,
      parents: parents ? parents.split(' ') : [],
      author,
      date,
      subject,
    };
    if (refs.length) entry.refs = refs;
    commits.push(entry);
  }
  return commits;
}

async function symbolicRef(root: string, name: string): Promise<string | null> {
  try {
    return (await gitText(root, 'symbolic-ref', '-q', name)).trim() || null;
  } catch {
    return null;
  }
}

export async function listRefs(root: string): Promise<GitRef[]> {
  const [text, current] = await Promise.all([
    gitText(root, 'for-each-ref', '--format=%(refname)%09%(symref)', 'refs/heads', 'refs/remotes', 'refs/tags'),
    symbolicRef(root, 'HEAD'),
  ]);
  const kinds = { heads: 'local', remotes: 'remote', tags: 'tag' } as const;
  return text.split('\n').filter(Boolean).flatMap(line => {
    const [id, symbolic] = line.split('\t');
    const [, namespace, ...name] = id.split('/');
    if (symbolic || !(namespace in kinds)) return [];
    const entry: GitRef = { id, name: name.join('/'), kind: kinds[namespace as keyof typeof kinds] };
    if (id === current) entry.current = true;
    return [entry];
  });
}

export async function repoDefaults(root: string): Promise<RepoDefaults> {
  const [refs, currentRef, originHead] = await Promise.all([
    listRefs(root),
    symbolicRef(root, 'HEAD'),
    symbolicRef(root, 'refs/remotes/origin/HEAD'),
  ]);
  const ids = new Set(refs.map(ref => ref.id));
  const candidates: string[] = [];
  if (originHead?.startsWith('refs/remotes/origin/')) {
    const shortName = originHead.slice('refs/remotes/origin/'.length);
    candidates.push('refs/heads/' + shortName, originHead);
  }
  candidates.push(
    'refs/heads/main',
    'refs/heads/master',
    'refs/heads/develop',
    'refs/remotes/origin/main',
    'refs/remotes/origin/master',
  );
  const defaultBase =
    candidates.find(id => ids.has(id)) ??
    refs.find(ref => ref.kind === 'local')?.id ??
    refs[0]?.id ??
    null;
  return { currentRef: currentRef && ids.has(currentRef) ? currentRef : null, defaultBase };
}

export async function repoFingerprint(root: string): Promise<string> {
  const [head, refs] = await Promise.all([
    gitText(root, 'rev-parse', '--verify', 'HEAD').catch(() => ''),
    gitText(root, 'for-each-ref', '--format=%(refname)%09%(objectname)', 'refs/heads', 'refs/remotes', 'refs/tags'),
  ]);
  return createHash('sha1').update(head.trim() + '\n' + refs).digest('hex');
}

export async function listCommits(root: string, offset: number, ref?: string) {
  if (ref && !(await listRefs(root)).some(branch => branch.id === ref)) {
    throw new ReviewError('ブランチまたはタグが見つかりません。', 404);
  }
  const revisionArgs = ref ? [ref] : ['--all'];
  const text = await gitText(root, 'log', '--date-order', '--decorate=full', '-z', '--format=' + logFormat,
    '--max-count=41', '--skip=' + offset, ...revisionArgs, '--');
  const entries = parseLog(text);
  return { entries: entries.slice(0, 40), more: entries.length > 40 };
}

async function resolveCommit(root: string, ref: string): Promise<string> {
  if (!ref || ref.length > 250 || ref.includes('\0')) throw new ReviewError('Enter a commit, branch, or tag.');
  let revision: string;
  try {
    revision = (await gitText(root, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}')).trim();
  } catch {
    throw new ReviewError('Commit or ref not found.', 404);
  }
  return requireRevision(revision);
}

function parseNumstat(output: string) {
  const stats = new Map<string, { additions: number | null; deletions: number | null }>();
  const fields = output.split('\0');
  for (let index = 0; index < fields.length - 1;) {
    const entry = fields[index++];
    if (!entry) continue;
    const firstTab = entry.indexOf('\t');
    const secondTab = entry.indexOf('\t', firstTab + 1);
    if (firstTab < 0 || secondTab < 0) continue;
    const add = entry.slice(0, firstTab);
    const del = entry.slice(firstTab + 1, secondTab);
    const path = entry.slice(secondTab + 1);
    const value = {
      additions: add === '-' ? null : Number(add),
      deletions: del === '-' ? null : Number(del),
    };
    if (path === '') {
      const before = fields[index++];
      const after = fields[index++];
      stats.set(before + '\0' + after, value);
    } else {
      stats.set(path, value);
    }
  }
  return stats;
}

function parseRawChanges(output: string, stats: Map<string, { additions: number | null; deletions: number | null }>): Change[] {
  const fields = output.split('\0');
  const changes: Change[] = [];
  for (let index = 0; index < fields.length - 1;) {
    const meta = fields[index++];
    if (!meta.startsWith(':')) continue;
    const parts = meta.slice(1).split(' ');
    if (parts.length < 5) continue;
    const [, , srcSha, dstSha, rawStatus] = parts;
    const status = rawStatus[0];
    const path = fields[index++];
    if (status === 'R' || status === 'C') {
      const after = fields[index++];
      const stat = stats.get(path + '\0' + after);
      changes.push({
        status,
        before: path,
        after,
        additions: stat?.additions ?? null,
        deletions: stat?.deletions ?? null,
        diffHash: `${status}:${srcSha}:${dstSha}:${path}:${after}`,
      });
    } else {
      const before = status === 'A' ? null : path;
      const after = status === 'D' ? null : path;
      const stat = stats.get(path);
      changes.push({
        status,
        before,
        after,
        additions: stat?.additions ?? null,
        deletions: stat?.deletions ?? null,
        diffHash: `${status}:${srcSha}:${dstSha}:${before ?? ''}:${after ?? ''}`,
      });
    }
  }
  return changes;
}

const EMPTY_TREE_SHA1 = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const EMPTY_TREE_SHA256 = '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321';

async function listChanges(root: string, parent: string | null, revision: string): Promise<Change[]> {
  const common = ['-z', '--find-renames', '--no-ext-diff'];
  const baseTree = parent ?? (revision.length === 64 ? EMPTY_TREE_SHA256 : EMPTY_TREE_SHA1);
  const [raw, numstat] = await Promise.all([
    gitText(root, 'diff', '--raw', '--full-index', ...common, baseTree, revision, '--'),
    gitText(root, 'diff', '--numstat', ...common, baseTree, revision, '--'),
  ]);
  return parseRawChanges(raw, parseNumstat(numstat));
}

export async function getCommit(root: string, ref: string) {
  const revision = await resolveCommit(root, ref);
  const [entry] = parseLog(await gitText(root, 'log', '-1', '--decorate=full', '-z', '--format=' + logFormat, revision));
  const [parent] = entry.parents;
  return { ...entry, parent: parent ?? null, files: await listChanges(root, parent ?? null, revision) };
}

async function isAncestor(root: string, ancestor: string, descendant: string): Promise<boolean> {
  try {
    await git(root, ['merge-base', '--is-ancestor', '--', ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
}

export async function getCommitRange(root: string, fromRef: string, toRef: string): Promise<CommitRange> {
  const [rawFrom, rawTo] = await Promise.all([
    resolveCommit(root, fromRef),
    resolveCommit(root, toRef),
  ]);

  let fromRev = rawFrom;
  let toRev = rawTo;
  let direct = false;

  if (fromRev !== toRev) {
    const [fromIsAnc, toIsAnc] = await Promise.all([
      isAncestor(root, fromRev, toRev),
      isAncestor(root, toRev, fromRev),
    ]);
    if (!fromIsAnc && toIsAnc) {
      fromRev = rawTo;
      toRev = rawFrom;
    } else if (!fromIsAnc && !toIsAnc) {
      direct = true;
    }
  }

  const [fromLog, toLog] = await Promise.all([
    gitText(root, 'log', '-1', '--decorate=full', '-z', '--format=' + logFormat, fromRev),
    fromRev === toRev
      ? Promise.resolve('')
      : gitText(root, 'log', '-1', '--decorate=full', '-z', '--format=' + logFormat, toRev),
  ]);
  const [fromEntry] = parseLog(fromLog);
  const toEntry = fromRev === toRev ? fromEntry : parseLog(toLog)[0];

  if (direct) {
    const files = await listChanges(root, fromRev, toRev);
    return {
      from: fromEntry,
      to: toEntry,
      parent: fromRev,
      commits: [toEntry, fromEntry],
      moreCommits: false,
      files,
      direct: true,
    };
  }

  const parent = fromEntry.parents[0] ?? null;
  if (fromRev === toRev) {
    const files = await listChanges(root, parent, toRev);
    return {
      from: fromEntry,
      to: toEntry,
      parent,
      commits: [fromEntry],
      moreCommits: false,
      files,
    };
  }

  const logRange = parent ? `${parent}..${toRev}` : toRev;
  const [files, logText] = await Promise.all([
    listChanges(root, parent, toRev),
    gitText(root, 'log', '--date-order', '--decorate=full', '-z', '--format=' + logFormat, '--max-count=201', logRange, '--'),
  ]);
  const commits = parseLog(logText);
  return {
    from: fromEntry,
    to: toEntry,
    parent,
    commits: commits.slice(0, 200),
    moreCommits: commits.length > 200,
    files,
  };
}

export async function compareRefs(root: string, base: string, head: string): Promise<Comparison> {
  const [baseRevision, headRevision] = await Promise.all([
    resolveCommit(root, base),
    resolveCommit(root, head),
  ]);
  let mergeBase: string;
  try {
    mergeBase = requireRevision((await gitText(root, 'merge-base', '--', baseRevision, headRevision)).trim());
  } catch {
    throw new ReviewError('比較元と比較先に共通の祖先が見つかりません。', 422);
  }
  if (mergeBase === headRevision) {
    return {
      base: { ref: base, revision: baseRevision },
      head: { ref: head, revision: headRevision },
      mergeBase,
      commits: [],
      moreCommits: false,
      files: [],
    };
  }
  const [files, logText] = await Promise.all([
    listChanges(root, mergeBase, headRevision),
    gitText(root, 'log', '--date-order', '--decorate=full', '-z', '--format=' + logFormat, '--max-count=201', mergeBase + '..' + headRevision, '--'),
  ]);
  const commits = parseLog(logText);
  return {
    base: { ref: base, revision: baseRevision },
    head: { ref: head, revision: headRevision },
    mergeBase,
    commits: commits.slice(0, 200),
    moreCommits: commits.length > 200,
    files,
  };
}

export async function readBlob(root: string, revision: string, path: string): Promise<Buffer> {
  const object = requireRevision(revision) + ':' + requirePath(path);
  try {
    return await git(root, ['cat-file', 'blob', object]);
  } catch {
    throw new ReviewError('This path is unavailable as a file in the selected commit.', 404);
  }
}

export async function blobDiff(root: string, parent: string, before: string, commit: string, after: string) {
  const oldBlob = requireRevision(parent) + ':' + requirePath(before);
  const newBlob = requireRevision(commit) + ':' + requirePath(after);
  return gitText(root, 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=4', oldBlob, newBlob);
}
