import type { PullRequest } from '../api.ts';

type RefOwner = { kind: 'pull'; number: number } | { kind: 'branch'; name: string };

function ownerOf(ref: string): RefOwner | null {
  const pull = /^refs\/ktdif\/pull\/(\d+)\//.exec(ref);
  if (pull) return { kind: 'pull', number: Number(pull[1]) };
  const branch = /^refs\/(?:heads|remotes\/[^/]+)\/(.+)$/.exec(ref);
  return branch ? { kind: 'branch', name: branch[1] } : null;
}

export function fetchedPullRequestNumber(ref: string): number | null {
  const owner = ownerOf(ref);
  return owner?.kind === 'pull' ? owner.number : null;
}

export function pullRequestOf(pullRequests: ReadonlyArray<PullRequest>, baseRef: string, headRef: string): PullRequest | null {
  const head = ownerOf(headRef);
  if (!head) return null;
  if (head.kind === 'pull') return pullRequests.find(({ number }) => number === head.number) ?? null;
  const fromBranch = pullRequests.filter(({ headBranch, fromFork }) => !fromFork && headBranch === head.name);
  const base = ownerOf(baseRef);
  return fromBranch.find(({ baseBranch }) => base?.kind === 'branch' && base.name === baseBranch) ?? fromBranch[0] ?? null;
}

export interface PullRequestGroup {
  stack: number | null;
  pullRequests: PullRequest[];
}

export function groupByStack(pullRequests: ReadonlyArray<PullRequest>): PullRequestGroup[] {
  const groups: PullRequestGroup[] = [];
  for (const pullRequest of pullRequests) {
    const stack = pullRequest.stack?.number ?? null;
    const group = stack === null ? groups.at(-1) : groups.find(candidate => candidate.stack === stack);
    if (group && group.stack === stack) group.pullRequests.push(pullRequest);
    else groups.push({ stack, pullRequests: [pullRequest] });
  }
  for (const group of groups) {
    if (group.stack !== null) group.pullRequests.sort((a, b) => a.stack!.position - b.stack!.position);
  }
  return groups;
}
