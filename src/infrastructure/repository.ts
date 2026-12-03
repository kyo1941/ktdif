import type { RepositoryPort } from '../application/service.ts';
import { blobDiff, compareRefs, getCommit, listCommits, listRefs, openRepository, readBlob, repoDefaults } from './git.ts';

export const repository: RepositoryPort = {
  open: openRepository,
  defaults: repoDefaults,
  refs: listRefs,
  commits: listCommits,
  commit: getCommit,
  compare: compareRefs,
  blob: readBlob,
  diff: blobDiff,
};
