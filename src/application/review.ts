export type Revision = { revision: string; path: string };
export type Position = { line: number; character: number };
export type Target = Revision & Position;

export type Severity = 'warning' | 'error';

export class ReviewError extends Error {
  status: number;
  severity: Severity;

  constructor(message: string, status = 400, severity: Severity = 'error') {
    super(message);
    this.status = status;
    this.severity = severity;
  }
}

export function requireRevision(value: string): string {
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(value)) {
    throw new ReviewError('Expected a full commit ID.');
  }
  return value;
}

export function requirePath(value: string): string {
  if (value.includes('\0') || value.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new ReviewError('Expected a repository-relative file path.');
  }
  return value;
}

export function requirePosition(value: unknown): Position {
  const position = value as Position | null;
  if (!position || !Number.isSafeInteger(position.line) || position.line < 0 ||
      !Number.isSafeInteger(position.character) || position.character < 0) {
    throw new ReviewError('Expected a valid source position.');
  }
  return { line: position.line, character: position.character };
}
