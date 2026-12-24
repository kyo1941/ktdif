import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ReviewError } from '../application/review.ts';
import type { PullRequest, PullRequestPort, PullRequestStackEntry } from '../application/service.ts';
import { fetchPullRequests, pullRequestRefs, unfetchedPullRequests } from './git.ts';

const exec = promisify(execFile);
const LISTED_PULL_REQUESTS = 100;
const FIELDS = 'number,title,url,author,headRefName,baseRefName,headRefOid,isCrossRepository,isDraft,updatedAt';

type GitHubPullRequest = {
  number: number;
  title: string;
  url: string;
  author: { login: string } | null;
  headRefName: string;
  baseRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
  isDraft: boolean;
  updatedAt: string;
};

export function gitHubFailure(error: { code?: unknown; stderr?: string }): ReviewError {
  if (error.code === 'ENOENT') {
    return new ReviewError('PR の表示には GitHub CLI（gh）が必要です。インストールして gh auth login を実行してください。', 502);
  }
  const reason = error.stderr?.trim() ?? '';
  if (/gh auth login|authentication|HTTP 401/i.test(reason)) {
    return new ReviewError('GitHub にログインしていません。ターミナルで gh auth login を実行してください。', 502);
  }
  if (/no git remotes|none of the git remotes/i.test(reason)) {
    return new ReviewError('このリポジトリには GitHub のリモートがありません。', 502, 'warning');
  }
  return new ReviewError(['GitHub から PR を取得できませんでした。', reason.split('\n')[0]].filter(Boolean).join(' '), 502);
}

async function gh(root: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await exec('gh', args, {
      cwd: root,
      maxBuffer: 16 * 1024 * 1024,
      timeout: 30_000,
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' },
    });
    return stdout;
  } catch (error) {
    throw gitHubFailure(error as { code?: unknown; stderr?: string });
  }
}

function pullRequestFrom(raw: GitHubPullRequest): Omit<PullRequest, 'stack'> {
  return {
    number: raw.number,
    title: raw.title,
    url: raw.url,
    author: raw.author?.login ?? '',
    headBranch: raw.headRefName,
    baseBranch: raw.baseRefName,
    headRevision: raw.headRefOid,
    fromFork: raw.isCrossRepository,
    draft: raw.isDraft,
    updatedAt: raw.updatedAt,
  };
}

const STACK_ENTRIES = `query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequests(first: ${LISTED_PULL_REQUESTS}, states: OPEN, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { number stackEntry { position stack { number size } } }
    }
  }
}`;

type GitHubStackEntries = {
  data: { repository: { pullRequests: { nodes: {
    number: number;
    stackEntry: { position: number; stack: { number: number; size: number } } | null;
  }[] } } };
};

async function stackEntries(root: string): Promise<Map<number, PullRequestStackEntry>> {
  const { data }: GitHubStackEntries = JSON.parse(await gh(root, [
    'api', 'graphql', '--field', 'owner={owner}', '--field', 'repo={repo}', '--raw-field', `query=${STACK_ENTRIES}`,
  ]));
  return new Map(data.repository.pullRequests.nodes.flatMap(({ number, stackEntry }) =>
    stackEntry ? [[number, { ...stackEntry.stack, position: stackEntry.position }] as const] : []));
}

interface PullRequestHost {
  list(root: string): Promise<PullRequest[]>;
  find(root: string, number: number): Promise<Omit<PullRequest, 'stack'>>;
  description(root: string, number: number): Promise<{ html: string }>;
}

const gitHub: PullRequestHost = {
  async list(root) {
    const [listed, stacks] = await Promise.all([
      gh(root, ['pr', 'list', '--limit', String(LISTED_PULL_REQUESTS), '--json', FIELDS]),
      // stack に対応していない GitHub Enterprise Server では、問い合わせ全体がエラーになる。
      stackEntries(root).catch(() => new Map<number, PullRequestStackEntry>()),
    ]);
    return (JSON.parse(listed) as GitHubPullRequest[])
      .map(raw => ({ ...pullRequestFrom(raw), stack: stacks.get(raw.number) ?? null }));
  },
  async find(root, number) {
    return pullRequestFrom(JSON.parse(await gh(root, ['pr', 'view', String(number), '--json', FIELDS])));
  },
  async description(root, number) {
    const html = await gh(root, [
      'api', `repos/{owner}/{repo}/pulls/${number}`,
      '--header', 'Accept: application/vnd.github.full+json',
      '--jq', '.body_html // ""',
    ]);
    return { html: html.trim() };
  },
};

export function pullRequestsOn(host: PullRequestHost): PullRequestPort {
  const listed = new Map<string, PullRequest[]>();
  const fetches = new Map<string, Promise<void>>();

  const inTurn = (root: string, fetch: () => Promise<void>): Promise<void> => {
    const turn = (fetches.get(root) ?? Promise.resolve()).then(fetch);
    fetches.set(root, turn.catch(() => {}));
    return turn;
  };
  const isFetched = async (root: string, pullRequest: PullRequest) => !(await unfetchedPullRequests(root, [pullRequest])).length;

  return {
    async list(root) {
      const pullRequests = await host.list(root);
      listed.set(root, pullRequests);
      void inTurn(root, async () => fetchPullRequests(root, await unfetchedPullRequests(root, pullRequests))).catch(() => {});
      return pullRequests;
    },
    async open(root, number, { latest }) {
      const known = latest ? undefined : listed.get(root)?.find(pullRequest => pullRequest.number === number);
      if (known) {
        if (await isFetched(root, known)) return pullRequestRefs(known);
        await fetches.get(root);
        if (await isFetched(root, known)) return pullRequestRefs(known);
      }
      const pullRequest = await host.find(root, number);
      await inTurn(root, () => fetchPullRequests(root, [pullRequest]));
      return pullRequestRefs(pullRequest);
    },
    description: host.description,
  };
}

export const pullRequests = pullRequestsOn(gitHub);
