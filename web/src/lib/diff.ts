export interface FileChangeLike {
  status: string;
  before: string | null;
  after: string | null;
  additions?: number | null;
  deletions?: number | null;
}

export interface FileTreeDirNode {
  kind: 'dir';
  name: string;
  path: string;
  children: FileTreeNode[];
}

export interface FileTreeFileNode extends FileChangeLike {
  kind: 'file';
  index: number;
  originalIndex: number;
  path: string;
  name: string;
}

export type FileTreeNode = FileTreeDirNode | FileTreeFileNode;

export type DiffPipKind = 'add' | 'del' | 'neutral';

export type KotlinTokenKind =
  | 'plain'
  | 'comment'
  | 'literal'
  | 'annotation'
  | 'number'
  | 'keyword'
  | 'type'
  | 'symbol';

export interface CodeToken {
  kind: KotlinTokenKind;
  text: string;
  start: number;
}

const keywords = new Set(
  'as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while import actual abstract annotation companion const data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec value vararg where'.split(' '),
);

const tokenRegex = /\/\/.*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]+`|@[A-Za-z_][\w.]*|\b0[xXbB][\da-fA-F_]+\b|\b\d[\d_]*(?:\.[\d_]+)?[fFdDlLuU]?\b|[\p{L}_][\p{L}\p{N}_\p{M}]*/gu;

export const kotlinPath = (path?: string | null): boolean => /\.kts?$/.test(path ?? '');
export const shortSha = (sha?: string | null): string => (sha ? sha.slice(0, 8) : '');
export const baseName = (path: string): string => path.split(/[/\\]/).at(-1) || path;

export function diffstatPips(additions: number | null | undefined, deletions: number | null | undefined): DiffPipKind[] {
  const add = additions ?? 0;
  const del = deletions ?? 0;
  const total = add + del;
  if (!total) return ['neutral', 'neutral', 'neutral', 'neutral', 'neutral'];
  const filled = Math.min(5, total);
  let addCount = add ? Math.round((add / total) * filled) : 0;
  let delCount = del ? filled - addCount : 0;
  if (add > 0 && addCount === 0) {
    addCount = 1;
    delCount = Math.max(0, filled - 1);
  }
  if (del > 0 && delCount === 0) {
    delCount = 1;
    addCount = Math.max(0, filled - 1);
  }
  const pips: DiffPipKind[] = [];
  for (let i = 0; i < addCount; i++) pips.push('add');
  for (let i = 0; i < delCount; i++) pips.push('del');
  while (pips.length < 5) pips.push('neutral');
  return pips;
}

export function inlineDiffRanges(
  beforeText: string | undefined,
  afterText: string | undefined,
): { left: [number, number] | null; right: [number, number] | null } | null {
  if (!beforeText || !afterText || beforeText === afterText) return null;
  let start = 0;
  const minLength = Math.min(beforeText.length, afterText.length);
  while (start < minLength && beforeText[start] === afterText[start]) start++;
  let endBefore = beforeText.length;
  let endAfter = afterText.length;
  while (endBefore > start && endAfter > start && beforeText[endBefore - 1] === afterText[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  if (start === 0 && endBefore === beforeText.length && endAfter === afterText.length) return null;
  return {
    left: endBefore > start ? [start, endBefore] : null,
    right: endAfter > start ? [start, endAfter] : null,
  };
}

export function buildFileTree(files: (FileChangeLike & { originalIndex?: number })[]): FileTreeNode[] {
  interface MutableDir {
    name: string;
    path: string;
    dirs: Map<string, MutableDir>;
    files: FileTreeFileNode[];
  }
  const root: MutableDir = { name: '', path: '', dirs: new Map(), files: [] };

  files.forEach((file, index) => {
    const fullPath = file.after ?? file.before ?? '';
    const parts = fullPath.split('/');
    const fileName = parts.pop() ?? fullPath;
    let current = root;
    let acc = '';
    for (const part of parts) {
      acc = acc ? acc + '/' + part : part;
      let child = current.dirs.get(part);
      if (!child) {
        child = { name: part, path: acc, dirs: new Map(), files: [] };
        current.dirs.set(part, child);
      }
      current = child;
    }
    current.files.push({
      kind: 'file',
      ...file,
      index,
      originalIndex: file.originalIndex ?? index,
      path: fullPath,
      name: fileName,
    });
  });

  function compact(node: MutableDir): FileTreeNode[] {
    const dirs: FileTreeDirNode[] = [...node.dirs.values()]
      .map(child => {
        let current = child;
        let label = child.name;
        while (current.dirs.size === 1 && current.files.length === 0) {
          const only = [...current.dirs.values()][0];
          label += '/' + only.name;
          current = only;
        }
        return { kind: 'dir' as const, name: label, path: current.path, children: compact(current) };
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const fileNodes = [...node.files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return [...dirs, ...fileNodes];
  }

  return compact(root);
}

export function tokenizeKotlinLine(line: string, isKotlin: boolean): CodeToken[] {
  if (!isKotlin) return line ? [{ kind: 'plain', text: line, start: 0 }] : [];
  const result: CodeToken[] = [];
  let offset = 0;
  for (const match of line.matchAll(tokenRegex)) {
    const token = match[0];
    const index = match.index;
    if (index > offset) {
      result.push({ kind: 'plain', text: line.slice(offset, index), start: offset });
    }
    let kind: KotlinTokenKind;
    if (token.startsWith('//')) kind = 'comment';
    else if (token.startsWith('"') || token.startsWith("'")) kind = 'literal';
    else if (token.startsWith('@')) kind = 'annotation';
    else if (/^\d/.test(token)) kind = 'number';
    else if (keywords.has(token)) kind = 'keyword';
    else if (/^[A-Z]/.test(token)) kind = 'type';
    else kind = 'symbol';
    result.push({ kind, text: token, start: index });
    offset = index + token.length;
  }
  if (offset < line.length) {
    result.push({ kind: 'plain', text: line.slice(offset), start: offset });
  }
  return result;
}

export function computeTotals(files: FileChangeLike[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    if (typeof file.additions === 'number') additions += file.additions;
    if (typeof file.deletions === 'number') deletions += file.deletions;
  }
  return { additions, deletions };
}

export interface ReferenceTargetLike {
  revision: string;
  path: string;
  line: number;
  character: number;
  preview: string;
  access?: 'read' | 'write';
}

export interface GroupedReferenceItem<T extends ReferenceTargetLike> {
  target: T;
  targetIndex: number;
  count: number;
  isImport: boolean;
  access: 'read' | 'write';
}

export interface ReferenceFileGroup<T extends ReferenceTargetLike> {
  path: string;
  name: string;
  dir: string;
  items: GroupedReferenceItem<T>[];
}

export function isImportPreview(preview: string): boolean {
  return /^import\s+/.test(preview.trim());
}

export function compactDirPath(filePath: string): string {
  const slash = filePath.lastIndexOf('/');
  if (slash <= 0) return '';
  const parts = filePath.slice(0, slash).split('/');
  if (parts.length <= 3) return parts.join('/');
  return `${parts[0]}/…/${parts.slice(-2).join('/')}`;
}

export function firstPreferredReferenceIndex(targets: ReferenceTargetLike[]): number {
  const idx = targets.findIndex(t => !isImportPreview(t.preview));
  return idx >= 0 ? idx : 0;
}

export function groupReferences<T extends ReferenceTargetLike>(
  targets: T[],
  options: { hideImports: boolean; writesOnly?: boolean; query: string },
): { groups: ReferenceFileGroup<T>[]; totalItems: number; importCount: number; writeCount: number } {
  const deduped: GroupedReferenceItem<T>[] = [];
  const lineIndex = new Map<string, GroupedReferenceItem<T>>();
  let importCount = 0;

  targets.forEach((target, targetIndex) => {
    const key = `${target.path}:${target.line}`;
    const existing = lineIndex.get(key);
    const access = target.access === 'write' ? 'write' : 'read';
    if (existing) {
      existing.count++;
      if (access === 'write') existing.access = 'write';
      return;
    }
    const isImport = isImportPreview(target.preview);
    if (isImport) importCount++;
    const item: GroupedReferenceItem<T> = { target, targetIndex, count: 1, isImport, access };
    lineIndex.set(key, item);
    deduped.push(item);
  });

  const writeCount = deduped.filter(item => !item.isImport && item.access === 'write').length;
  const allImports = deduped.length > 0 && importCount === deduped.length;
  const q = options.query.trim().toLowerCase();
  const groupMap = new Map<string, ReferenceFileGroup<T>>();
  let totalItems = 0;

  for (const item of deduped) {
    if (options.hideImports && !allImports && item.isImport) continue;
    if (options.writesOnly && (item.isImport || item.access !== 'write')) continue;
    if (q && !item.target.path.toLowerCase().includes(q) && !item.target.preview.toLowerCase().includes(q)) continue;
    let group = groupMap.get(item.target.path);
    if (!group) {
      group = {
        path: item.target.path,
        name: baseName(item.target.path),
        dir: compactDirPath(item.target.path),
        items: [],
      };
      groupMap.set(item.target.path, group);
    }
    group.items.push(item);
    totalItems++;
  }

  return { groups: [...groupMap.values()], totalItems, importCount, writeCount };
}

export function clampPaneWidths(
  containerWidth: number,
  sidebarPref: number,
  inspectorPref: number,
  sidebarOpen: boolean,
  inspectorOpen: boolean,
): { sidebar: number; inspector: number; sidebarMax: number; inspectorMax: number } {
  const safeWidth = containerWidth > 0 ? containerWidth : 1280;
  const minCenter = 330;
  const sidebarMaxBase = Math.max(160, Math.floor(safeWidth - minCenter));
  const inspectorMaxBase = Math.max(280, Math.floor(safeWidth - minCenter));

  let sidebar = Math.round(Math.min(Math.max(sidebarPref, 160), sidebarMaxBase));
  let inspector = Math.round(Math.min(Math.max(inspectorPref, 280), inspectorMaxBase));

  const sidebarMax = inspectorOpen
    ? Math.max(160, Math.min(sidebarMaxBase, Math.floor(safeWidth - inspector - minCenter)))
    : sidebarMaxBase;
  sidebar = Math.round(Math.min(Math.max(sidebar, 160), sidebarMax));

  const inspectorMax = sidebarOpen
    ? Math.max(280, Math.min(inspectorMaxBase, Math.floor(safeWidth - sidebar - minCenter)))
    : inspectorMaxBase;
  inspector = Math.round(Math.min(Math.max(inspector, 280), inspectorMax));

  return { sidebar, inspector, sidebarMax, inspectorMax };
}

export function computeNewRevisions(
  previousRevisions: ReadonlySet<string>,
  nextEntries: ReadonlyArray<{ revision: string }>,
): Set<string> {
  if (!previousRevisions.size) return new Set();
  const next = new Set<string>();
  for (const entry of nextEntries) {
    if (!previousRevisions.has(entry.revision)) {
      next.add(entry.revision);
    }
  }
  return next;
}

export function findNewCommitBoundary(
  entries: ReadonlyArray<{ revision: string }>,
  newRevisions: ReadonlySet<string>,
): number {
  if (!newRevisions.size) return -1;
  for (let i = 1; i < entries.length; i++) {
    if (newRevisions.has(entries[i - 1].revision) && !newRevisions.has(entries[i].revision)) {
      return i;
    }
  }
  return -1;
}

const identifierCharRegex = /[\p{L}\p{N}_]/u;

function identifierRangeAt(line: string, character: number): [number, number] | null {
  if (character < 0 || character >= line.length) return null;
  if (!identifierCharRegex.test(line[character])) return null;
  let start = character;
  let end = character + 1;
  while (start > 0 && identifierCharRegex.test(line[start - 1])) start--;
  while (end < line.length && identifierCharRegex.test(line[end])) end++;
  return [start, end];
}

function mergeRanges(raw: Array<[number, number]>): Array<[number, number]> {
  if (raw.length <= 1) return raw;
  const sorted = [...raw].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push([curr[0], curr[1]]);
    }
  }
  return merged;
}

export function findTargetHighlightRanges(
  lineText: string,
  characters: ReadonlyArray<number>,
  symbol: string,
  isKotlin: boolean,
): Array<[number, number]> {
  if (!lineText) return [];
  const tokens = tokenizeKotlinLine(lineText, isKotlin);
  const symbolTokens = tokens.filter(t => t.kind === 'symbol' || t.kind === 'type');
  const ranges: Array<[number, number]> = [];

  for (const rawChar of characters) {
    const char = Math.max(0, Math.min(rawChar, lineText.length - 1));
    if (isKotlin) {
      const hit = tokens.find(t => t.start <= char && char < t.start + t.text.length);
      if (hit && (hit.kind === 'symbol' || hit.kind === 'type')) {
        ranges.push([hit.start, hit.start + hit.text.length]);
        continue;
      }
      if (hit && hit.kind === 'literal') {
        const templateWord = identifierRangeAt(lineText, char);
        if (templateWord && (!symbol || lineText.slice(templateWord[0], templateWord[1]) === symbol)) {
          ranges.push(templateWord);
          continue;
        }
      }
      // Declaration targets sometimes point to leading keywords (e.g. `override fun foo`).
      if (symbol) {
        const afterMatch = symbolTokens.find(t => t.start >= char && t.text === symbol);
        const anyMatch = afterMatch ?? symbolTokens.find(t => t.text === symbol);
        if (anyMatch) {
          ranges.push([anyMatch.start, anyMatch.start + anyMatch.text.length]);
          continue;
        }
      }
      const nextIdent = symbolTokens.find(t => t.start >= char);
      if (nextIdent) {
        ranges.push([nextIdent.start, nextIdent.start + nextIdent.text.length]);
      }
    } else {
      const word = identifierRangeAt(lineText, char);
      if (word) ranges.push(word);
    }
  }

  if (!ranges.length && symbol && isKotlin) {
    for (const token of symbolTokens) {
      if (token.text === symbol) {
        ranges.push([token.start, token.start + token.text.length]);
      }
    }
  }

  return mergeRanges(ranges);
}

export function resolveFileDiffLayout(
  layout: 'split' | 'unified',
  diff: { left: unknown; right: unknown },
): 'split' | 'unified' {
  if (layout === 'unified' || !diff.left || !diff.right) return 'unified';
  return 'split';
}

export interface ScopeSpanLike {
  kind: string;
  name: string;
  startLine: number;
  endLine: number;
}

export interface DiffScopesLike {
  left?: ReadonlyArray<ScopeSpanLike>;
  right?: ReadonlyArray<ScopeSpanLike>;
}

export interface DiffRowLike {
  left: { number: number } | null;
  right: { number: number } | null;
}

export interface DiffHunkLike {
  header: string;
  rows: ReadonlyArray<DiffRowLike>;
}

export interface DiffLineAnchor {
  side: 'before' | 'after';
  line: number;
}

export function enclosingScopesAt(
  scopes: DiffScopesLike | undefined,
  side: 'before' | 'after',
  lineNumber: number,
): ScopeSpanLike[] {
  const list = side === 'before' ? scopes?.left : scopes?.right;
  if (!list?.length || lineNumber <= 0) return [];
  return list.filter(span => span.startLine < lineNumber && lineNumber <= span.endLine);
}

export function formatScopeLabel(span: Pick<ScopeSpanLike, 'kind' | 'name'>): string {
  return span.name ? `${span.kind} ${span.name}` : span.kind;
}

export function formatScopePath(spans: ReadonlyArray<Pick<ScopeSpanLike, 'kind' | 'name'>>): string {
  return spans.map(formatScopeLabel).join(' › ');
}

export function formatHunkRange(header: string): string {
  const match = /^(@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)/.exec(header);
  return match ? match[1] : header;
}

function rowAnchor(row: DiffRowLike | undefined): DiffLineAnchor | null {
  if (!row) return null;
  if (row.right) return { side: 'after', line: row.right.number };
  if (row.left) return { side: 'before', line: row.left.number };
  return null;
}

export function firstDiffLineAnchor(hunks: ReadonlyArray<DiffHunkLike>): DiffLineAnchor | null {
  for (const hunk of hunks) {
    for (const row of hunk.rows) {
      const anchor = rowAnchor(row);
      if (anchor) return anchor;
    }
  }
  return null;
}

export function resolveHunkRowScopes(
  hunks: ReadonlyArray<DiffHunkLike>,
  scopes: DiffScopesLike | undefined,
  hunkIndex: number,
): ScopeSpanLike[] {
  if (hunkIndex <= 0 || !scopes) return [];
  const current = hunks[hunkIndex];
  const prev = hunks[hunkIndex - 1];
  const currentAnchor = current ? rowAnchor(current.rows[0]) : null;
  if (!currentAnchor) return [];
  const currentScopes = enclosingScopesAt(scopes, currentAnchor.side, currentAnchor.line);
  if (!currentScopes.length) return [];

  const prevAnchor = prev ? rowAnchor(prev.rows[prev.rows.length - 1]) : null;
  const prevScopes = prevAnchor ? enclosingScopesAt(scopes, prevAnchor.side, prevAnchor.line) : [];
  if (formatScopePath(currentScopes) === formatScopePath(prevScopes)) return [];
  return currentScopes;
}

export interface KeyEventLike {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
}

export function isDiffLayoutToggleShortcut(event: KeyEventLike): boolean {
  if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
    return false;
  }
  return event.code === 'KeyS' || event.key.toLowerCase() === 's';
}

export interface HoverSignatureToken extends CodeToken {
  hoverType?: {
    typeName: string;
    qualifier: string;
  };
}

const DECL_TYPE_KEYWORDS = new Set(['class', 'interface', 'object', 'typealias']);

export function tokenizeHoverSignatureLine(line: string): HoverSignatureToken[] {
  const tokens = tokenizeKotlinLine(line, true);
  return tokens.map((token, index): HoverSignatureToken => {
    if (token.kind !== 'type') return token;
    if (token.text.length <= 1 || /^[A-Z0-9]+_[A-Z0-9_]+$/.test(token.text)) return token;

    // Skip the declared type name itself (e.g. `data class Foo`) so hovering a card's own title doesn't loop.
    let prev = index - 1;
    while (prev >= 0 && tokens[prev].kind === 'plain' && /^\s+$/.test(tokens[prev].text)) {
      prev--;
    }
    if (prev >= 0 && tokens[prev].kind === 'keyword' && DECL_TYPE_KEYWORDS.has(tokens[prev].text)) {
      return token;
    }

    const parts = [token.text];
    let cursor = index;
    while (cursor >= 2) {
      const dot = tokens[cursor - 1];
      const seg = tokens[cursor - 2];
      if (dot.kind === 'plain' && dot.text === '.' && (seg.kind === 'type' || seg.kind === 'symbol')) {
        parts.unshift(seg.text);
        cursor -= 2;
      } else {
        break;
      }
    }

    return {
      ...token,
      hoverType: {
        typeName: token.text,
        qualifier: parts.join('.'),
      },
    };
  });
}
