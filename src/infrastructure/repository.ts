import type { RepositoryPort } from '../application/service.ts';
import { blobDiff, getCommit, listCommits, listRefs, openRepository, readBlob } from './git.ts';

export const repository: RepositoryPort = {
  open: openRepository,
  refs: listRefs,
  commits: listCommits,
  commit: getCommit,
  blob: readBlob,
  diff: blobDiff,
};
