import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { requirePath, requireRevision, ReviewError } from '../application/review.ts';

import type { Change, CommitEntry, GitRef } from '../application/service.ts';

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

const logFormat = '%H%x00%P%x00%aN%x00%aI%x00%s';

function parseLog(text: string): CommitEntry[] {
  const fields = text.split('\0');
  const commits = [];
  for (let index = 0; index + 4 < fields.length; index += 5) {
    const [revision, parents, author, date, subject] = fields.slice(index, index + 5);
    commits.push({ revision, parents: parents ? parents.split(' ') : [], author, date, subject });
  }
  return commits;
}

export async function listRefs(root: string): Promise<GitRef[]> {
  const text = await gitText(root, 'for-each-ref', '--format=%(refname)%09%(symref)',
    'refs/heads', 'refs/remotes', 'refs/tags');
  const kinds = { heads: 'local', remotes: 'remote', tags: 'tag' } as const;
  return text.split('\n').filter(Boolean).flatMap(line => {
    const [id, symbolic] = line.split('\t');
    const [, namespace, ...name] = id.split('/');
    if (symbolic || !(namespace in kinds)) return [];
    return [{ id, name: name.join('/'), kind: kinds[namespace as keyof typeof kinds] }];
  });
}

export async function listCommits(root: string, offset: number, ref?: string) {
  if (ref && !(await listRefs(root)).some(branch => branch.id === ref)) {
    throw new ReviewError('ブランチまたはタグが見つかりません。', 404);
  }
  const revisionArgs = ref ? [ref] : ['--all'];
  const text = await gitText(root, 'log', '--date-order', '-z', '--format=' + logFormat,
    '--max-count=41', '--skip=' + offset, ...revisionArgs, '--');
  const entries = parseLog(text);
  return { entries: entries.slice(0, 40), more: entries.length > 40 };
}

export async function getCommit(root: string, ref: string) {
  if (!ref || ref.length > 250 || ref.includes('\0')) throw new ReviewError('Enter a commit, branch, or tag.');
  let revision: string;
  try {
    revision = (await gitText(root, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}')).trim();
  } catch {
    throw new ReviewError('Commit or ref not found.', 404);
  }
  requireRevision(revision);
  const [entry] = parseLog(await gitText(root, 'log', '-1', '-z', '--format=' + logFormat, revision));
  const [parent] = entry.parents;
  const args = ['--name-status', '-z', '--find-renames', '--no-ext-diff'];
  const output = parent
    ? await gitText(root, 'diff', ...args, parent, revision, '--')
    : await gitText(root, 'diff-tree', ...args, '--root', '--no-commit-id', '-r', revision, '--');
  return { ...entry, parent: parent ?? null, files: parseChanges(output) };
}

function parseChanges(output: string): Change[] {
  const fields = output.split('\0');
  const changes: Change[] = [];
  for (let index = 0; index < fields.length - 1;) {
    const status = fields[index++][0];
    const path = fields[index++];
    if (status === 'R' || status === 'C') {
      changes.push({ status, before: path, after: fields[index++] });
    } else {
      changes.push({ status, before: status === 'A' ? null : path, after: status === 'D' ? null : path });
    }
  }
  return changes;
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
