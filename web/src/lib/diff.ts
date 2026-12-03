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

export const PANE_DIVIDER_WIDTH = 5;

export function clampPaneWidths(
  containerWidth: number,
  sidebarPref: number,
  inspectorPref: number,
  sidebarOpen: boolean,
  inspectorOpen: boolean,
): { sidebar: number; inspector: number; sidebarMax: number; inspectorMax: number } {
  const safeWidth = containerWidth > 0 ? containerWidth : 1280;
  const minCenter = 330;
  const sidebarMaxBase = Math.max(160, Math.min(480, Math.floor(safeWidth * 0.4)));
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

export function computeInspectorWidthForSidebarToggle(
  containerWidth: number,
  sidebarPref: number,
  inspectorPref: number,
  nextSidebarOpen: boolean,
): number {
  if (!nextSidebarOpen) {
    const current = clampPaneWidths(containerWidth, sidebarPref, inspectorPref, true, true);
    const desired = current.inspector + current.sidebar + PANE_DIVIDER_WIDTH;
    return clampPaneWidths(containerWidth, sidebarPref, desired, false, true).inspector;
  }
  const current = clampPaneWidths(containerWidth, sidebarPref, inspectorPref, false, true);
  const targetSidebar = clampPaneWidths(containerWidth, sidebarPref, inspectorPref, true, false).sidebar;
  const desired = current.inspector - (targetSidebar + PANE_DIVIDER_WIDTH);
  return clampPaneWidths(containerWidth, sidebarPref, desired, true, true).inspector;
}
