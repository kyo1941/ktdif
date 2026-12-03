import { decodeText, oneSided, parseHunks, textLines } from './diff.ts';
import { requirePath, requirePosition, requireRevision, ReviewError } from './review.ts';
import type { Position, Revision, Target } from './review.ts';

export type Change = { status: string; before: string | null; after: string | null };
export type CommitEntry = {
  revision: string;
  parents: string[];
  author: string;
  date: string;
  subject: string;
};

export type GitRef = { id: string; name: string; kind: 'local' | 'remote' | 'tag' };

export type Commit = CommitEntry & { parent: string | null; files: Change[] };

export interface RepositoryPort {
  open(root: string): Promise<string>;
  refs(root: string): Promise<GitRef[]>;
  commits(root: string, offset: number, ref?: string): Promise<{ entries: CommitEntry[]; more: boolean }>;
  commit(root: string, ref: string): Promise<Commit>;
  blob(root: string, revision: string, path: string): Promise<Buffer>;
  diff(root: string, parent: string, before: string, commit: string, after: string): Promise<string>;
}

export interface DefinitionPort {
  find(root: string, source: Revision, position: Position, text: string): Promise<Target[]>;
}

export function review(repository: RepositoryPort, definitions: DefinitionPort) {
  async function file(root: string, source: Revision) {
    const text = decodeText(await repository.blob(root, requireRevision(source.revision), requirePath(source.path)));
    return { ...source, text };
  }

  return {
    open: repository.open,
    refs: repository.refs,
    commits: repository.commits,
    commit: repository.commit,
    file,
    async diff(root: string, commitId: string, index: number) {
      const commit = await repository.commit(root, requireRevision(commitId));
      const change = commit.files[index];
      if (!change) throw new ReviewError('Changed file not found.', 404);

      const oldSource = commit.parent && change.before ? { revision: commit.parent, path: change.before } : null;
      const newSource = change.after ? { revision: commit.revision, path: change.after } : null;
      const [left, right] = await Promise.all([
        oldSource ? file(root, oldSource) : null,
        newSource ? file(root, newSource) : null,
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
      return { left: oldSource, right: newSource, binary, hunks };
    },
    async definition(root: string, source: Revision, input: unknown) {
      if (!source.path.endsWith('.kt') && !source.path.endsWith('.kts')) {
        throw new ReviewError('Definition navigation is available for Kotlin files.');
      }
      const position = requirePosition(input);
      const { text } = await file(root, source);
      const lines = text === null ? [] : textLines(text);
      if (lines[position.line] === undefined || position.character >= lines[position.line].length) {
        throw new ReviewError('The selected position is outside the Kotlin file.');
      }

      const candidates = await definitions.find(root, source, position, text!);
      const verified = await Promise.all(candidates.map(async target => {
        if (target.revision !== source.revision) return null;
        try {
          requirePosition(target);
          const { text } = await file(root, target);
          const line = text === null ? undefined : textLines(text)[target.line];
          return line !== undefined && target.character <= line.length ? target : null;
        } catch (error) {
          if (error instanceof ReviewError) return null;
          throw error;
        }
      }));
      return verified.filter(target => target !== null);
    },
  };
}
