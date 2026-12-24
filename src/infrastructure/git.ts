import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { requirePath, requireRevision, ReviewError } from '../application/review.ts';

import type { Change, CommitDecoration, CommitEntry, CommitRange, Comparison, GitRef, PullRequest, PullRequestRefs, RepoDefaults } from '../application/service.ts';

const exec = promisify(execFile);

export async function git(cwd: string, args: string[], signal?: AbortSignal, timeout = 30_000): Promise<Buffer> {
  const { stdout } = await exec('git', ['--no-optional-locks', ...args], {
    cwd,
    encoding: 'buffer',
    maxBuffer: 16 * 1024 * 1024,
    timeout,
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
    throw new ReviewError('Choose a directory in a local Git repository.', 400, 'warning');
  }
  try {
    return (await gitText(resolve(path), 'rev-parse', '--show-toplevel')).replace(/\n$/, '');
  } catch {
    throw new ReviewError('This directory is outside a Git working tree.', 400, 'warning');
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

const PULL_REQUEST_REFS = 'refs/ktdif/pull/';

async function listPullRequestRefs(root: string): Promise<GitRef[]> {
  const text = await gitText(root, 'for-each-ref', '--format=%(refname)', PULL_REQUEST_REFS);
  return text.split('\n').filter(Boolean).map(id => {
    const [number, , ...branch] = id.slice(PULL_REQUEST_REFS.length).split('/');
    return { id, name: `${branch.join('/')} (#${number})`, kind: 'pull' };
  });
}

export async function listSelectableRefs(root: string): Promise<GitRef[]> {
  const [refs, pullRequestRefs] = await Promise.all([listRefs(root), listPullRequestRefs(root)]);
  return [...refs, ...pullRequestRefs];
}

export function repositoryPath(url: string): string | null {
  const path = /^(?:[a-z+]+:\/\/[^/]+\/|[^/:]+:)\/?(.+?)(?:\.git)?\/?$/i.exec(url.trim())?.[1];
  return path?.toLowerCase() ?? null;
}

async function pullRequestRemote(root: string, pullRequestUrl: string): Promise<string> {
  const repositoryUrl = pullRequestUrl.replace(/\/pull\/\d+\/?$/, '');
  const path = repositoryPath(repositoryUrl);
  for (const remote of (await gitText(root, 'remote')).split('\n').filter(Boolean)) {
    const url = await gitText(root, 'config', '--get', `remote.${remote}.url`).catch(() => '');
    if (repositoryPath(url) === path) return remote;
  }
  return `${repositoryUrl}.git`;
}

type PullRequestSource = Pick<PullRequest, 'number' | 'url' | 'baseBranch' | 'headBranch'>;

export function pullRequestRefs({ number, baseBranch, headBranch }: PullRequestSource): PullRequestRefs {
  const namespace = `${PULL_REQUEST_REFS}${number}/`;
  return { baseRef: `${namespace}base/${baseBranch}`, headRef: `${namespace}head/${headBranch}` };
}

export async function unfetchedPullRequests<T extends PullRequestSource & Pick<PullRequest, 'headRevision'>>(
  root: string,
  pullRequests: ReadonlyArray<T>,
): Promise<T[]> {
  const text = await gitText(root, 'for-each-ref', '--format=%(refname)%09%(objectname)', PULL_REQUEST_REFS);
  const revisions = new Map(text.split('\n').filter(Boolean).map(line => line.split('\t') as [string, string]));
  return pullRequests.filter(pullRequest => {
    const { baseRef, headRef } = pullRequestRefs(pullRequest);
    return !revisions.has(baseRef) || revisions.get(headRef) !== pullRequest.headRevision;
  });
}

export async function fetchPullRequests(root: string, pullRequests: ReadonlyArray<PullRequestSource>): Promise<void> {
  if (!pullRequests.length) return;
  const wanted = new Set(pullRequests.flatMap(pullRequest => Object.values(pullRequestRefs(pullRequest))));
  const namespaces = pullRequests.map(({ number }) => `${PULL_REQUEST_REFS}${number}/`);
  const outdated = (await gitText(root, 'for-each-ref', '--format=%(refname)', ...namespaces)).split('\n')
    .filter(id => id && !wanted.has(id));
  for (const id of outdated) await git(root, ['update-ref', '-d', id]);
  try {
    // 既定の fetch は origin/* と FETCH_HEAD も更新するため、利用者の参照を動かさない指定で取り込む。
    await git(root, [
      'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance', '--no-recurse-submodules', '--refmap=',
      '--', await pullRequestRemote(root, pullRequests[0].url),
      ...pullRequests.flatMap(pullRequest => {
        const { baseRef, headRef } = pullRequestRefs(pullRequest);
        return [`+refs/pull/${pullRequest.number}/head:${headRef}`, `+refs/heads/${pullRequest.baseBranch}:${baseRef}`];
      }),
    ], undefined, 120_000);
  } catch (error) {
    const reason = String((error as { stderr?: Buffer }).stderr ?? '').trim().split('\n')[0];
    throw new ReviewError(['PR のコミットを取得できませんでした。', reason].filter(Boolean).join(' '), 502);
  }
}

type BranchCandidate = {
  id: string;
  kind: 'local' | 'remote';
  sha: string;
};

const MAX_ANCESTRY_SCAN = 500;
const MAX_MINIMAL_COMMITS = 5;
const MAX_PARENT_CANDIDATES = 30;

function resolveTrunkBranch(
  refs: ReadonlyArray<GitRef>,
  originHead: string | null,
  preferredRemote: string | null = null,
): string | null {
  const ids = new Set(refs.map(ref => ref.id));
  const candidates: string[] = [];
  if (preferredRemote) {
    if (originHead?.startsWith(`refs/remotes/${preferredRemote}/`)) {
      candidates.push(originHead);
    }
    candidates.push(
      `refs/remotes/${preferredRemote}/main`,
      `refs/remotes/${preferredRemote}/master`,
      `refs/remotes/${preferredRemote}/develop`,
    );
  }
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
  return (
    candidates.find(id => ids.has(id)) ??
    refs.find(ref => ref.kind === 'local')?.id ??
    refs[0]?.id ??
    null
  );
}

function remoteNameOfRef(ref: Pick<GitRef, 'kind' | 'name'>): string | null {
  if (ref.kind !== 'remote') return null;
  const slash = ref.name.indexOf('/');
  return slash > 0 ? ref.name.slice(0, slash) : null;
}

function remoteNameOfCandidateId(id: string): string | null {
  if (!id.startsWith('refs/remotes/')) return null;
  const rest = id.slice('refs/remotes/'.length);
  const slash = rest.indexOf('/');
  return slash > 0 ? rest.slice(0, slash) : null;
}

function candidateLocalityRank(candidate: BranchCandidate, preferredRemote: string | null): number {
  if (!preferredRemote) {
    return candidate.kind === 'local' ? 0 : 1;
  }
  if (candidate.kind === 'remote') {
    return remoteNameOfCandidateId(candidate.id) === preferredRemote ? 0 : 1;
  }
  return 2;
}

function remoteBranchShortName(remoteName: string): string | null {
  const slash = remoteName.indexOf('/');
  return slash >= 0 ? remoteName.slice(slash + 1) : null;
}

function parseBranchCandidates(text: string): BranchCandidate[] {
  const results: BranchCandidate[] = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const [id, symbolic, sha] = line.split('\t');
    if (symbolic || !sha) continue;
    if (id.startsWith('refs/heads/')) {
      results.push({ id, kind: 'local', sha });
    } else if (id.startsWith('refs/remotes/')) {
      results.push({ id, kind: 'remote', sha });
    }
  }
  return results;
}

async function collectCounterpartRefs(root: string, headEntry: GitRef, refs: ReadonlyArray<GitRef>): Promise<Set<string>> {
  const excluded = new Set<string>([headEntry.id]);
  if (headEntry.kind === 'local') {
    for (const ref of refs) {
      if (ref.kind === 'remote' && remoteBranchShortName(ref.name) === headEntry.name) {
        excluded.add(ref.id);
      }
    }
    const upstream = await gitText(root, 'rev-parse', '--symbolic-full-name', '--verify', `${headEntry.id}@{upstream}`)
      .then(out => out.trim())
      .catch(() => '');
    if (upstream.startsWith('refs/remotes/')) {
      excluded.add(upstream);
    }
  } else if (headEntry.kind === 'remote') {
    const shortName = remoteBranchShortName(headEntry.name);
    if (shortName) {
      excluded.add('refs/heads/' + shortName);
      for (const ref of refs) {
        if (ref.kind === 'remote' && remoteBranchShortName(ref.name) === shortName) {
          excluded.add(ref.id);
        }
      }
    }
  }
  return excluded;
}

function findBranchRef(refs: ReadonlyArray<GitRef>, ref: string): GitRef | null {
  const exact = refs.find(entry => entry.id === ref);
  if (exact) return exact.kind === 'tag' ? null : exact;
  return refs.find(entry => entry.kind === 'local' && entry.name === ref)
    ?? refs.find(entry => entry.kind === 'remote' && entry.name === ref)
    ?? null;
}

async function countDivergence(root: string, candidateId: string, headId: string): Promise<{ candDist: number; headDist: number } | null> {
  try {
    const raw = (await gitText(root, 'rev-list', '--left-right', '--count', `${candidateId}...${headId}`, '--')).trim();
    const [left, right] = raw.split('\t');
    const candDist = Number(left);
    const headDist = Number(right);
    if (!Number.isSafeInteger(candDist) || !Number.isSafeInteger(headDist)) return null;
    return { candDist, headDist };
  } catch {
    return null;
  }
}

export async function inferParentBranch(
  root: string,
  headRef: string,
  context?: { refs: ReadonlyArray<GitRef>; originHead: string | null },
): Promise<string | null> {
  const [refs, originHead] = context
    ? [context.refs, context.originHead]
    : await Promise.all([listRefs(root), symbolicRef(root, 'refs/remotes/origin/HEAD')]);

  const headEntry = findBranchRef(refs, headRef);
  if (!headEntry) return null;

  const preferredRemote = remoteNameOfRef(headEntry);
  const trunkBase = resolveTrunkBranch(refs, originHead, preferredRemote);
  if (!trunkBase || trunkBase === headEntry.id) return null;

  const excluded = await collectCounterpartRefs(root, headEntry, refs);
  if (excluded.has(trunkBase)) return null;

  let trunkMergeBase: string;
  try {
    trunkMergeBase = requireRevision((await gitText(root, 'merge-base', '--', trunkBase, headEntry.id)).trim());
  } catch {
    return null;
  }

  let revListText: string;
  try {
    revListText = await gitText(
      root,
      'rev-list',
      '--parents',
      `--max-count=${MAX_ANCESTRY_SCAN + 1}`,
      `${trunkMergeBase}..${headEntry.id}`,
      '--',
    );
  } catch {
    return trunkBase;
  }

  const commitRows = revListText
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const [sha, ...parents] = line.split(' ');
      return { sha, parents };
    });

  if (commitRows.length === 0) return trunkBase;

  const truncated = commitRows.length > MAX_ANCESTRY_SCAN;
  const scanned = truncated ? commitRows.slice(0, MAX_ANCESTRY_SCAN) : commitRows;
  const headSha = scanned[0].sha;
  const commitSet = new Set(scanned.map(row => row.sha));

  const candidateMap = new Map<string, BranchCandidate>();
  if (!truncated) {
    // 全ブランチへ個別に merge-base を走らせると大規模リポジトリで遅くなるため、
    // 幹線から分岐した直後のコミットを含むブランチだけに絞り込む。
    const minimalCommits = scanned
      .filter(row => row.parents.every(parent => !commitSet.has(parent)))
      .slice(0, MAX_MINIMAL_COMMITS)
      .map(row => row.sha);

    const outputs = await Promise.all(
      minimalCommits.map(sha =>
        gitText(root, 'for-each-ref', `--contains=${sha}`, '--format=%(refname)%09%(symref)%09%(objectname)', 'refs/heads', 'refs/remotes')
          .catch(() => ''),
      ),
    );
    for (const out of outputs) {
      for (const candidate of parseBranchCandidates(out)) {
        if (excluded.has(candidate.id) || candidate.id === trunkBase) continue;
        candidateMap.set(candidate.id, candidate);
      }
    }
  } else {
    const out = await gitText(root, 'for-each-ref', '--format=%(refname)%09%(symref)%09%(objectname)', 'refs/heads', 'refs/remotes')
      .catch(() => '');
    for (const candidate of parseBranchCandidates(out)) {
      if (excluded.has(candidate.id) || candidate.id === trunkBase) continue;
      if (candidate.sha !== headSha && commitSet.has(candidate.sha)) {
        candidateMap.set(candidate.id, candidate);
      }
    }
  }

  if (candidateMap.size === 0) return trunkBase;

  const prioritized = [...candidateMap.values()]
    .sort((a, b) => {
      const aDirect = a.sha !== headSha && commitSet.has(a.sha) ? 0 : 1;
      const bDirect = b.sha !== headSha && commitSet.has(b.sha) ? 0 : 1;
      return aDirect - bDirect
        || candidateLocalityRank(a, preferredRemote) - candidateLocalityRank(b, preferredRemote)
        || a.id.localeCompare(b.id);
    })
    .slice(0, MAX_PARENT_CANDIDATES);

  const trunkDist = truncated
    ? Number((await gitText(root, 'rev-list', '--count', `${trunkMergeBase}..${headEntry.id}`, '--').catch(() => '0')).trim())
    : scanned.length;
  if (!Number.isSafeInteger(trunkDist) || trunkDist <= 0) return trunkBase;

  const evaluated = (await Promise.all(
    prioritized.map(async candidate => {
      const dist = await countDivergence(root, candidate.id, headEntry.id);
      if (!dist) return null;
      if (dist.headDist <= 0 || dist.headDist >= trunkDist) return null;
      return { ...candidate, ...dist };
    }),
  )).filter((item): item is BranchCandidate & { candDist: number; headDist: number } => item !== null);

  if (evaluated.length === 0) return trunkBase;

  evaluated.sort((a, b) =>
    a.headDist - b.headDist
    || a.candDist - b.candDist
    || candidateLocalityRank(a, preferredRemote) - candidateLocalityRank(b, preferredRemote)
    || a.id.localeCompare(b.id),
  );
  return evaluated[0].id;
}

export async function repoDefaults(root: string): Promise<RepoDefaults> {
  const [refs, currentRef, originHead] = await Promise.all([
    listRefs(root),
    symbolicRef(root, 'HEAD'),
    symbolicRef(root, 'refs/remotes/origin/HEAD'),
  ]);
  const ids = new Set(refs.map(ref => ref.id));
  const resolvedCurrent = currentRef && ids.has(currentRef) ? currentRef : null;
  const trunkBase = resolveTrunkBranch(refs, originHead);
  const inferredParent = resolvedCurrent
    ? await inferParentBranch(root, resolvedCurrent, { refs, originHead })
    : null;
  return {
    currentRef: resolvedCurrent,
    defaultBase: inferredParent ?? trunkBase,
  };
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
    throw new ReviewError('ブランチまたはタグが見つかりません。', 404, 'warning');
  }
  const revisionArgs = ref ? [ref] : [`--exclude=${PULL_REQUEST_REFS}*`, '--all'];
  const text = await gitText(root, 'log', '--date-order', '--decorate=full', '-z', '--format=' + logFormat,
    '--max-count=41', '--skip=' + offset, ...revisionArgs, '--');
  const entries = parseLog(text);
  return { entries: entries.slice(0, 40), more: entries.length > 40 };
}

async function resolveCommit(root: string, ref: string): Promise<string> {
  if (!ref || ref.length > 250 || ref.includes('\0')) throw new ReviewError('Enter a commit, branch, or tag.', 400, 'warning');
  let revision: string;
  try {
    revision = (await gitText(root, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}')).trim();
  } catch {
    throw new ReviewError('Commit or ref not found.', 404, 'warning');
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
    throw new ReviewError('比較元と比較先に共通の祖先が見つかりません。', 422, 'warning');
  }
  const suggestedBasePromise = head.startsWith(PULL_REQUEST_REFS) ? null : inferParentBranch(root, head).catch(() => null);
  if (mergeBase === headRevision) {
    return {
      base: { ref: base, revision: baseRevision },
      head: { ref: head, revision: headRevision },
      mergeBase,
      suggestedBase: await suggestedBasePromise,
      commits: [],
      moreCommits: false,
      files: [],
    };
  }
  const [files, logText, suggestedBase] = await Promise.all([
    listChanges(root, mergeBase, headRevision),
    gitText(root, 'log', '--date-order', '--decorate=full', '-z', '--format=' + logFormat, '--max-count=201', mergeBase + '..' + headRevision, '--'),
    suggestedBasePromise,
  ]);
  const commits = parseLog(logText);
  return {
    base: { ref: base, revision: baseRevision },
    head: { ref: head, revision: headRevision },
    mergeBase,
    suggestedBase,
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
    throw new ReviewError('This path is unavailable as a file in the selected commit.', 404, 'warning');
  }
}

export async function blobDiff(root: string, parent: string, before: string, commit: string, after: string) {
  const oldBlob = requireRevision(parent) + ':' + requirePath(before);
  const newBlob = requireRevision(commit) + ':' + requirePath(after);
  return gitText(root, 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=4', oldBlob, newBlob);
}
