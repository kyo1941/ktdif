import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ReviewError } from '../application/review.ts';
import type { PullRequest, PullRequestPort } from '../application/service.ts';
import { fetchPullRequest } from './git.ts';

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

export function explainGitHubFailure(error: { code?: unknown; stderr?: string }): string {
  if (error.code === 'ENOENT') return 'PR の表示には GitHub CLI（gh）が必要です。インストールして gh auth login を実行してください。';
  const reason = error.stderr?.trim() ?? '';
  if (/gh auth login|authentication|HTTP 401/i.test(reason)) return 'GitHub にログインしていません。ターミナルで gh auth login を実行してください。';
  if (/no git remotes|none of the git remotes/i.test(reason)) return 'このリポジトリには GitHub のリモートがありません。';
  return ['GitHub から PR を取得できませんでした。', reason.split('\n')[0]].filter(Boolean).join(' ');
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
    throw new ReviewError(explainGitHubFailure(error as { code?: unknown; stderr?: string }), 502);
  }
}

function pullRequestFrom(raw: GitHubPullRequest): PullRequest {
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

export const pullRequests: PullRequestPort = {
  async list(root) {
    const raw: GitHubPullRequest[] = JSON.parse(await gh(root, ['pr', 'list', '--limit', String(LISTED_PULL_REQUESTS), '--json', FIELDS]));
    return raw.map(pullRequestFrom);
  },
  async open(root, number) {
    const pullRequest = pullRequestFrom(JSON.parse(await gh(root, ['pr', 'view', String(number), '--json', FIELDS])));
    return { pullRequest, ...await fetchPullRequest(root, pullRequest) };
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
