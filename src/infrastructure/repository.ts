import type { RepositoryPort } from '../application/service.ts';
import { blobDiff, getCommit, listCommits, openRepository, readBlob } from './git.ts';

export const repository: RepositoryPort = {
  open: openRepository,
  commits: listCommits,
  commit: getCommit,
  blob: readBlob,
  diff: blobDiff,
};
