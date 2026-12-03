import { classifyReferenceAccess } from './access.ts';
import type { ReferenceAccess } from './access.ts';
import { decodeText, oneSided, parseHunks, textLines } from './diff.ts';
import { requirePath, requirePosition, requireRevision, ReviewError } from './review.ts';
import type { Position, Revision, Target } from './review.ts';

export type Change = {
  status: string;
  before: string | null;
  after: string | null;
  additions: number | null;
  deletions: number | null;
};
export type CommitEntry = {
  revision: string;
  parents: string[];
  author: string;
  date: string;
  subject: string;
};

export type GitRef = { id: string; name: string; kind: 'local' | 'remote' | 'tag'; current?: boolean };

export type Commit = CommitEntry & { parent: string | null; files: Change[] };

export type RepoDefaults = { currentRef: string | null; defaultBase: string | null };

export type Comparison = {
  base: { ref: string; revision: string };
  head: { ref: string; revision: string };
  mergeBase: string;
  commits: CommitEntry[];
  moreCommits: boolean;
  files: Change[];
};

export interface RepositoryPort {
  open(root: string): Promise<string>;
  defaults(root: string): Promise<RepoDefaults>;
  refs(root: string): Promise<GitRef[]>;
  commits(root: string, offset: number, ref?: string): Promise<{ entries: CommitEntry[]; more: boolean }>;
  commit(root: string, ref: string): Promise<Commit>;
  compare(root: string, base: string, head: string): Promise<Comparison>;
  blob(root: string, revision: string, path: string): Promise<Buffer>;
  diff(root: string, parent: string, before: string, commit: string, after: string): Promise<string>;
}

export type AnalysisState = {
  revision: string;
  status: 'idle' | 'queued' | 'preparing' | 'ready' | 'error';
  detail?: string;
};

export type NavigateMode = 'auto' | 'definition' | 'references';

export type ResolvedTarget = Target & { preview: string; access?: ReferenceAccess };

export type NavigationResult = {
  kind: 'definition' | 'references';
  targets: ResolvedTarget[];
};

export interface DefinitionPort {
  find(root: string, source: Revision, position: Position, text: string): Promise<Target[]>;
  references?(root: string, source: Revision, position: Position, text: string): Promise<Target[]>;
  warm?(root: string, revisions: string[]): void;
  status?(root: string, revisions: string[]): AnalysisState[];
  cancelWarm?(root?: string): void;
}

export function review(repository: RepositoryPort, definitions: DefinitionPort) {
  async function file(root: string, source: Revision) {
    const text = decodeText(await repository.blob(root, requireRevision(source.revision), requirePath(source.path)));
    return { ...source, text };
  }

  async function fileDiff(root: string, oldSource: Revision | null, newSource: Revision | null) {
    if (!oldSource && !newSource) throw new ReviewError('Specify at least one file revision.');
    const validatedOld = oldSource ? { revision: requireRevision(oldSource.revision), path: requirePath(oldSource.path) } : null;
    const validatedNew = newSource ? { revision: requireRevision(newSource.revision), path: requirePath(newSource.path) } : null;
    const [left, right] = await Promise.all([
      validatedOld ? file(root, validatedOld) : null,
      validatedNew ? file(root, validatedNew) : null,
    ]);
    let hunks = [];
    const binary = left?.text === null || right?.text === null;
    if (!binary) {
      if (left && right) {
        hunks = parseHunks(await repository.diff(root, left.revision, left.path, right.revision, right.path));
      } else if (left) {
        hunks = oneSided(left.text!, 'left');
      } else if (right) {
        hunks = oneSided(right.text!, 'right');
      }
    }
    return { left: validatedOld, right: validatedNew, binary, hunks };
  }

  function normalizeRevisions(revisions: string[]): string[] {
    const unique: string[] = [];
    for (const rev of revisions) {
      const valid = requireRevision(rev);
      if (!unique.includes(valid)) unique.push(valid);
      if (unique.length >= 2) break;
    }
    return unique;
  }

  function analysisStatus(root: string, revisions: string[]): AnalysisState[] {
    const unique = normalizeRevisions(revisions);
    if (!unique.length) return [];
    return definitions.status
      ? definitions.status(root, unique)
      : unique.map(revision => ({ revision, status: 'idle' }));
  }

  async function validateKotlinSource(root: string, source: Revision, input: unknown) {
    if (!source.path.endsWith('.kt') && !source.path.endsWith('.kts')) {
      throw new ReviewError('Definition navigation is available for Kotlin files.');
    }
    const position = requirePosition(input);
    const { text } = await file(root, source);
    const lines = text === null ? [] : textLines(text);
    if (lines[position.line] === undefined || position.character >= lines[position.line].length) {
      throw new ReviewError('The selected position is outside the Kotlin file.');
    }
    return { position, text: text! };
  }

  async function verifyTargets(
    root: string,
    expectedRevision: string,
    candidates: Target[],
    includeAccess = false,
  ): Promise<ResolvedTarget[]> {
    const fileCache = new Map<string, Promise<string[] | null>>();
    const readLines = (path: string) => {
      let cached = fileCache.get(path);
      if (!cached) {
        cached = file(root, { revision: expectedRevision, path })
          .then(({ text }) => (text === null ? null : textLines(text)))
          .catch(error => {
            if (error instanceof ReviewError) return null;
            throw error;
          });
        fileCache.set(path, cached);
      }
      return cached;
    };

    const seen = new Set<string>();
    const verified = await Promise.all(candidates.map(async target => {
      if (target.revision !== expectedRevision) return null;
      try {
        requirePosition(target);
        const key = `${target.path}:${target.line}:${target.character}`;
        if (seen.has(key)) return null;
        seen.add(key);
        const lines = await readLines(target.path);
        const line = lines?.[target.line];
        if (line === undefined || target.character > line.length) return null;
        return includeAccess
          ? { ...target, preview: line.trim(), access: classifyReferenceAccess(lines!, target.line, target.character) }
          : { ...target, preview: line.trim() };
      } catch (error) {
        if (error instanceof ReviewError) return null;
        throw error;
      }
    }));
    return verified.filter((target): target is ResolvedTarget => target !== null);
  }

  function isSameSymbolLocation(target: Target, source: Revision, position: Position): boolean {
    return target.path === source.path &&
      target.line === position.line &&
      Math.abs(target.character - position.character) <= 1;
  }

  async function definition(root: string, source: Revision, input: unknown): Promise<Target[]> {
    const { position, text } = await validateKotlinSource(root, source, input);
    const candidates = await definitions.find(root, source, position, text);
    const verified = await verifyTargets(root, source.revision, candidates);
    return verified.map(({ revision, path, line, character }) => ({ revision, path, line, character }));
  }

  async function references(root: string, source: Revision, input: unknown): Promise<ResolvedTarget[]> {
    const { position, text } = await validateKotlinSource(root, source, input);
    if (!definitions.references) return [];
    const candidates = await definitions.references(root, source, position, text);
    const filtered = candidates.filter(target => !isSameSymbolLocation(target, source, position));
    const verified = await verifyTargets(root, source.revision, filtered, true);
    return verified.sort((a, b) =>
      a.path.localeCompare(b.path) || a.line - b.line || a.character - b.character);
  }

  async function navigate(
    root: string,
    source: Revision,
    input: unknown,
    mode: NavigateMode = 'auto',
  ): Promise<NavigationResult> {
    if (mode === 'references') {
      return { kind: 'references', targets: await references(root, source, input) };
    }
    const { position, text } = await validateKotlinSource(root, source, input);
    const rawDefs = await definitions.find(root, source, position, text);
    const defs = await verifyTargets(root, source.revision, rawDefs);
    if (mode === 'definition') {
      return { kind: 'definition', targets: defs };
    }
    const clickedDefinition = defs.length > 0 && defs.every(target => isSameSymbolLocation(target, source, position));
    if ((clickedDefinition || defs.length === 0) && definitions.references) {
      const rawRefs = await definitions.references(root, source, position, text);
      const filtered = rawRefs.filter(target => !isSameSymbolLocation(target, source, position));
      const refs = (await verifyTargets(root, source.revision, filtered, true))
        .sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.character - b.character);
      if (refs.length > 0 || clickedDefinition) {
        return { kind: 'references', targets: refs };
      }
    }
    return { kind: 'definition', targets: defs };
  }

  return {
    open: repository.open,
    defaults: repository.defaults,
    refs: repository.refs,
    commits: repository.commits,
    commit: repository.commit,
    compare: repository.compare,
    file,
    fileDiff,
    warm(root: string, revisions: string[]) {
      const unique = normalizeRevisions(revisions);
      if (unique.length) definitions.warm?.(root, unique);
      return analysisStatus(root, unique);
    },
    analysisStatus,
    cancelWarm(root?: string) {
      definitions.cancelWarm?.(root);
    },
    async diff(root: string, commitId: string, index: number) {
      const commit = await repository.commit(root, requireRevision(commitId));
      const change = commit.files[index];
      if (!change) throw new ReviewError('Changed file not found.', 404);

      const oldSource = commit.parent && change.before ? { revision: commit.parent, path: change.before } : null;
      const newSource = change.after ? { revision: commit.revision, path: change.after } : null;
      return fileDiff(root, oldSource, newSource);
    },
    definition,
    references,
    navigate,
  };
}
