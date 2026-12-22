import type { RepositoryPort } from '../application/service.ts';
import { blobDiff, compareRefs, getCommit, getCommitRange, listCommits, listSelectableRefs, openRepository, readBlob, repoDefaults, repoFingerprint } from './git.ts';

export const repository: RepositoryPort = {
  open: openRepository,
  defaults: repoDefaults,
  refs: listSelectableRefs,
  fingerprint: repoFingerprint,
  commits: listCommits,
  commit: getCommit,
  commitRange: getCommitRange,
  compare: compareRefs,
  blob: readBlob,
  diff: blobDiff,
};
