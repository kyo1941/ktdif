export type GitRefKind = 'local' | 'remote' | 'tag' | 'pull';

export interface GitRefLike {
  id: string;
  name: string;
  kind: GitRefKind;
  current?: boolean;
}

export interface RefGroup<T extends GitRefLike = GitRefLike> {
  kind: GitRefKind;
  label: string;
  items: T[];
}

export interface HighlightSegment {
  text: string;
  matched: boolean;
}

const REF_GROUPS: ReadonlyArray<readonly [GitRefKind, string]> = [
  ['pull', 'PR'],
  ['local', 'ローカルブランチ'],
  ['remote', 'リモートブランチ'],
  ['tag', 'タグ'],
];

const SEGMENT_BOUNDARY = /[/\-_.]/;

export function parseRefSearchTokens(query: string): string[] {
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of query.trim().toLowerCase().split(/[\s\u3000]+/)) {
    if (!part || seen.has(part)) continue;
    seen.add(part);
    tokens.push(part);
  }
  return tokens;
}

export function matchesRefTokens(text: string, tokens: readonly string[]): boolean {
  if (!tokens.length) return true;
  const lower = text.toLowerCase();
  return tokens.every(token => lower.includes(token));
}

function matchesAtBoundary(lower: string, token: string): boolean {
  let index = lower.indexOf(token);
  while (index >= 0) {
    if (index === 0 || SEGMENT_BOUNDARY.test(lower[index - 1])) {
      return true;
    }
    index = lower.indexOf(token, index + 1);
  }
  return false;
}

function rankRefMatch(name: string, normalizedQuery: string, tokens: readonly string[]): number {
  const lower = name.toLowerCase();
  if (lower === normalizedQuery) return 0;
  if (lower.startsWith(normalizedQuery)) return 1;
  if (tokens.every(token => matchesAtBoundary(lower, token))) return 2;
  return 3;
}

export function filterRefGroups<T extends GitRefLike>(refs: readonly T[], query: string): RefGroup<T>[] {
  const tokens = parseRefSearchTokens(query);
  const normalizedQuery = tokens.join(' ');
  const groups: RefGroup<T>[] = [];

  for (const [kind, label] of REF_GROUPS) {
    const matched = refs.filter(ref => ref.kind === kind && matchesRefTokens(ref.name, tokens));
    if (!matched.length) continue;
    if (tokens.length) {
      matched.sort((a, b) => rankRefMatch(a.name, normalizedQuery, tokens) - rankRefMatch(b.name, normalizedQuery, tokens));
    }
    groups.push({ kind, label, items: matched });
  }
  return groups;
}

export function buildHighlightSegments(text: string, query: string): HighlightSegment[] {
  if (!text) return [];
  const tokens = parseRefSearchTokens(query);
  if (!tokens.length) return [{ text, matched: false }];

  const lower = text.toLowerCase();
  const ranges: Array<[number, number]> = [];
  for (const token of tokens) {
    let from = 0;
    while (from < lower.length) {
      const idx = lower.indexOf(token, from);
      if (idx < 0) break;
      ranges.push([idx, idx + token.length]);
      from = idx + 1;
    }
  }
  if (!ranges.length) return [{ text, matched: false }];

  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const [start, end] = ranges[i];
    const last = merged[merged.length - 1];
    if (start <= last[1]) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), matched: false });
    }
    segments.push({ text: text.slice(start, end), matched: true });
    cursor = end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), matched: false });
  }
  return segments;
}

function displayCharUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) <= 0x7f ? 1 : 2;
  }
  return units;
}

export function estimateRefDisplayWidthChars(
  refs: readonly GitRefLike[],
  allOptionLabel?: string,
): number {
  let maxUnits = allOptionLabel ? displayCharUnits(allOptionLabel) : 0;
  for (const ref of refs) {
    const units = displayCharUnits(ref.name) + (ref.current ? 6 : 0);
    if (units > maxUnits) maxUnits = units;
  }
  return maxUnits;
}
