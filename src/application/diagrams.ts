import { parseHunks } from './diff.ts';
import { requirePath, requireRevision } from './review.ts';
import type { Position, Revision } from './review.ts';
import type {
  DefinitionPort,
  LspDocumentSymbol,
  LspTypeNode,
  RepositoryPort,
} from './service.ts';

export type DiagramKind = 'class';
export type DiagramSide = 'before' | 'after';
export type DiffStatus = 'added' | 'modified' | 'deleted' | 'context';

export type DiagramFileInput = {
  before: string | null;
  after: string | null;
  status?: string;
};

export type ClassDiagramMember = {
  kind: 'property' | 'method';
  name: string;
  signature: string;
  line: number;
  character: number;
  changed?: boolean;
};

export type ClassStereotype =
  | 'class'
  | 'data class'
  | 'sealed class'
  | 'abstract class'
  | 'enum'
  | 'interface'
  | 'fun interface'
  | 'sealed interface'
  | 'object'
  | 'file';

export type ClassDiagramNode = {
  id: string;
  name: string;
  stereotype: ClassStereotype;
  packageName: string;
  path: string;
  line: number;
  character: number;
  status: DiffStatus;
  isTest?: boolean;
  properties: ClassDiagramMember[];
  methods: ClassDiagramMember[];
};

export type ClassDiagramEdge = {
  id: string;
  from: string;
  to: string;
  kind: 'extends' | 'implements' | 'nested' | 'depends';
  label?: string;
};

export type ClassDiagram = {
  kind: 'class';
  revision: string;
  side: DiagramSide;
  nodes: ClassDiagramNode[];
  edges: ClassDiagramEdge[];
  truncated: boolean;
  warnings: string[];
};

export type ReadFileFn = (
  root: string,
  revision: string,
  path: string,
) => Promise<{ text: string | null; lines: string[] | null }>;

export interface DiagramContext {
  root: string;
  revision: string;
  otherRevision: string | null;
  side: DiagramSide;
  files: ReadonlyArray<DiagramFileInput>;
  repository: RepositoryPort;
  definitions: DefinitionPort;
  readFile: ReadFileFn;
  signal?: AbortSignal;
}

const SYMBOL_CLASS = 5;
const SYMBOL_METHOD = 6;
const SYMBOL_PROPERTY = 7;
const SYMBOL_FIELD = 8;
const SYMBOL_CONSTRUCTOR = 9;
const SYMBOL_ENUM = 10;
const SYMBOL_INTERFACE = 11;
const SYMBOL_FUNCTION = 12;
const SYMBOL_VARIABLE = 13;
const SYMBOL_CONSTANT = 14;
const SYMBOL_OBJECT = 19;
const SYMBOL_STRUCT = 23;

const TYPE_KINDS = new Set([SYMBOL_CLASS, SYMBOL_ENUM, SYMBOL_INTERFACE, SYMBOL_OBJECT, SYMBOL_STRUCT]);
const FUNCTION_KINDS = new Set([SYMBOL_METHOD, SYMBOL_FUNCTION, SYMBOL_CONSTRUCTOR]);
const PROPERTY_KINDS = new Set([SYMBOL_PROPERTY, SYMBOL_FIELD, SYMBOL_VARIABLE, SYMBOL_CONSTANT]);

const IGNORED_DEPENDENCY_TYPES = new Set([
  'Any', 'Unit', 'Nothing', 'Boolean', 'Byte', 'Short', 'Int', 'Long', 'Float', 'Double', 'Char',
  'String', 'CharSequence', 'Number', 'Comparable', 'Throwable', 'Exception', 'RuntimeException',
  'Error', 'List', 'MutableList', 'Set', 'MutableSet', 'Map', 'MutableMap', 'Collection',
  'MutableCollection', 'Iterable', 'MutableIterable', 'Sequence', 'Array', 'IntArray', 'LongArray',
  'ByteArray', 'Pair', 'Triple', 'Result', 'Lazy', 'Regex', 'UUID', 'Instant', 'LocalDate',
  'LocalDateTime', 'Duration', 'Flow', 'StateFlow', 'MutableStateFlow', 'SharedFlow',
  'MutableSharedFlow', 'CoroutineScope', 'CoroutineContext', 'CoroutineDispatcher', 'Job',
  'Deferred', 'Channel', 'Context', 'Modifier', 'Composable', 'Color', 'Dp', 'TextUnit',
  'ImmutableList', 'PersistentList',
]);

function parsePackageName(lines: ReadonlyArray<string>): string {
  for (let i = 0; i < Math.min(lines.length, 30); i++) {
    const m = /^\s*package\s+([A-Za-z0-9_.`]+)/.exec(lines[i]);
    if (m) return m[1];
  }
  return '';
}

export function detectStereotype(lineText: string, kind: number): ClassStereotype {
  const trimmed = lineText.trim();
  if (/\bsealed\s+interface\b/.test(trimmed)) return 'sealed interface';
  if (/\bfun\s+interface\b/.test(trimmed)) return 'fun interface';
  if (/\bsealed\s+class\b/.test(trimmed)) return 'sealed class';
  if (/\bdata\s+class\b/.test(trimmed)) return 'data class';
  if (/\benum\s+class\b/.test(trimmed)) return 'enum';
  if (/\babstract\s+class\b/.test(trimmed)) return 'abstract class';
  if (/\binterface\b/.test(trimmed)) return 'interface';
  if (/\bobject\b/.test(trimmed)) return 'object';
  if (kind === SYMBOL_INTERFACE) return 'interface';
  if (kind === SYMBOL_ENUM) return 'enum';
  if (kind === SYMBOL_OBJECT) return 'object';
  return 'class';
}

function cleanMethodName(name: string): string {
  const paren = name.indexOf('(');
  const raw = paren >= 0 ? name.slice(0, paren).trim() : name.trim();
  const dot = raw.lastIndexOf('.');
  return dot >= 0 ? raw.slice(dot + 1) : raw;
}

function cleanMemberSignature(lineText: string, fallback: string): string {
  const trimmed = lineText.trim().replace(/\s*\{.*$/, '').replace(/\s*=\s*.*$/, '').trim();
  if (!trimmed) return fallback;
  const compact = trimmed.replace(/\s+/g, ' ');
  return compact.length > 52 ? compact.slice(0, 51) + '…' : compact;
}

function rangeIntersectsLines(range: { start: Position; end: Position }, changedLines: ReadonlySet<number> | null): boolean {
  if (!changedLines || !changedLines.size) return false;
  for (const line of changedLines) {
    if (line >= range.start.line && line <= range.end.line) return true;
  }
  return false;
}

function isKotlinFile(path: string | null): path is string {
  return Boolean(path && (path.endsWith('.kt') || path.endsWith('.kts')));
}

export function isKotlinTestPath(path: string): boolean {
  if (/(?:^|\/)(?:test|tests|commonTest|jvmTest|androidTest|androidUnitTest|androidInstrumentedTest|iosTest|desktopTest|jsTest|wasmJsTest|nativeTest|unitTest|integrationTest|screenshotTest|uiTest)(?:\/|$)/i.test(path)) {
    return true;
  }
  return /(?:Test|Tests|Spec)\.kts?$/.test(path);
}

async function computeChangedLinesForSide(
  ctx: DiagramContext,
  file: DiagramFileInput,
  targetPath: string,
): Promise<{ status: DiffStatus; changedLines: Set<number> | null }> {
  if (ctx.side === 'after') {
    if (!file.before) return { status: 'added', changedLines: null };
    if (!ctx.otherRevision) return { status: 'modified', changedLines: null };
    try {
      const rawDiff = await ctx.repository.diff(ctx.root, ctx.otherRevision, requirePath(file.before), ctx.revision, targetPath);
      const hunks = parseHunks(rawDiff);
      const changed = new Set<number>();
      for (const hunk of hunks) {
        for (const row of hunk.rows) {
          if (row.right?.kind === 'addition') changed.add(row.right.number - 1);
        }
      }
      return { status: 'modified', changedLines: changed };
    } catch {
      return { status: 'modified', changedLines: null };
    }
  }

  // before side
  if (!file.after) return { status: 'deleted', changedLines: null };
  if (!ctx.otherRevision) return { status: 'modified', changedLines: null };
  try {
    const rawDiff = await ctx.repository.diff(ctx.root, ctx.revision, targetPath, ctx.otherRevision, requirePath(file.after));
    const hunks = parseHunks(rawDiff);
    const changed = new Set<number>();
    for (const hunk of hunks) {
      for (const row of hunk.rows) {
        if (row.left?.kind === 'deletion') changed.add(row.left.number - 1);
      }
    }
    return { status: 'modified', changedLines: changed };
  } catch {
    return { status: 'modified', changedLines: null };
  }
}

function fallbackSymbolsFromSource(lines: ReadonlyArray<string>): LspDocumentSymbol[] {
  const typeRegex = /\b(?:(?:data|sealed|abstract|enum|inner|open|value)\s+)*(?:class|interface|object)\s+(`[^`]+`|[\p{L}_][\p{L}\p{N}_]*)/u;
  const funRegex = /\bfun\s+(?:<[^>()]+>\s+)?(?:[^()=:{}]+\.)?(`[^`]+`|[\p{L}_][\p{L}\p{N}_]*)/u;
  const propRegex = /\b(?:val|var)\s+(`[^`]+`|[\p{L}_][\p{L}\p{N}_]*)/u;

  const topLevel: LspDocumentSymbol[] = [];
  let currentType: LspDocumentSymbol | null = null;
  let depth = 0;
  let typeDepth = -1;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const commentIdx = raw.indexOf('//');
    const code = commentIdx >= 0 ? raw.slice(0, commentIdx) : raw;

    if (!trimmed.startsWith('//') && !trimmed.startsWith('*')) {
      const tm = typeRegex.exec(code);
      if (tm && !/\bcompanion\s+object\b/.test(code)) {
        const char = tm.index + tm[0].length - tm[1].length;
        const kind = /\binterface\b/.test(code)
          ? SYMBOL_INTERFACE
          : /\benum\b/.test(code)
            ? SYMBOL_ENUM
            : /\bobject\b/.test(code)
              ? SYMBOL_OBJECT
              : SYMBOL_CLASS;
        const sym: LspDocumentSymbol = {
          name: tm[1],
          kind,
          range: { start: { line: i, character: 0 }, end: { line: i, character: raw.length } },
          selectionRange: { start: { line: i, character: char }, end: { line: i, character: char + tm[1].length } },
          children: [],
        };
        topLevel.push(sym);
        currentType = sym;
        typeDepth = depth;
      } else {
        const fm = funRegex.exec(code);
        if (fm) {
          const char = fm.index + fm[0].length - fm[1].length;
          const sym: LspDocumentSymbol = {
            name: fm[1],
            kind: currentType ? SYMBOL_METHOD : SYMBOL_FUNCTION,
            range: { start: { line: i, character: 0 }, end: { line: i, character: raw.length } },
            selectionRange: { start: { line: i, character: char }, end: { line: i, character: char + fm[1].length } },
            children: [],
          };
          if (currentType) currentType.children.push(sym);
          else topLevel.push(sym);
        } else if (currentType && depth === typeDepth + 1) {
          const pm = propRegex.exec(code);
          if (pm) {
            const char = pm.index + pm[0].length - pm[1].length;
            currentType.children.push({
              name: pm[1],
              kind: SYMBOL_PROPERTY,
              range: { start: { line: i, character: 0 }, end: { line: i, character: raw.length } },
              selectionRange: { start: { line: i, character: char }, end: { line: i, character: char + pm[1].length } },
              children: [],
            });
          }
        }
      }
    }

    for (const ch of code) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth = Math.max(0, depth - 1);
        if (currentType && depth <= typeDepth) {
          currentType.range.end = { line: i, character: raw.length };
          currentType = null;
          typeDepth = -1;
        }
      }
    }
  }
  return topLevel;
}

function isCompanionSymbol(sym: LspDocumentSymbol, lines: ReadonlyArray<string>, hasEnclosing: boolean): boolean {
  if (!hasEnclosing) return false;
  const declLine = lines[sym.selectionRange.start.line] ?? '';
  if (/\bcompanion\s+object\b/.test(declLine)) return true;
  return sym.kind === SYMBOL_OBJECT && sym.name === 'Companion';
}

function findEnclosingTypeChain(lines: ReadonlyArray<string>, lineIdx: number): string[] {
  const classDecl = /\b(?:(?:data|sealed|abstract|enum|inner|open|value|fun)\s+)*(?:class|interface|object)\s+(`[^`]+`|[\p{L}_][\p{L}\p{N}_]*)/u;
  const ancestors: string[] = [];
  let braceBalance = 0;
  for (let row = Math.min(lineIdx, lines.length) - 1; row >= 0; row--) {
    const raw = lines[row];
    const commentIdx = raw.indexOf('//');
    const code = commentIdx >= 0 ? raw.slice(0, commentIdx) : raw;
    for (let i = code.length - 1; i >= 0; i--) {
      if (code[i] === '}') braceBalance++;
      else if (code[i] === '{') braceBalance--;
    }
    if (braceBalance < 0) {
      if (!/\bcompanion\s+object\b/.test(code)) {
        const m = classDecl.exec(code);
        if (m) ancestors.unshift(m[1]);
      }
      braceBalance = 0;
    }
  }
  return ancestors;
}

type CollectedTypeSymbol = {
  symbol: LspDocumentSymbol;
  enclosingName: string | null;
  enclosingId: string | null;
  companionChildren: LspDocumentSymbol[];
};

function collectTypeSymbols(
  symbols: ReadonlyArray<LspDocumentSymbol>,
  lines: ReadonlyArray<string>,
  path: string,
  enclosingName: string | null = null,
  enclosingId: string | null = null,
  out: CollectedTypeSymbol[] = [],
): CollectedTypeSymbol[] {
  for (const sym of symbols) {
    if (TYPE_KINDS.has(sym.kind)) {
      if (isCompanionSymbol(sym, lines, enclosingName !== null)) {
        // Companion objects are folded into their enclosing type rather than shown as standalone cards.
        continue;
      }
      const companionChildren: LspDocumentSymbol[] = [];
      for (const child of sym.children) {
        if (TYPE_KINDS.has(child.kind) && isCompanionSymbol(child, lines, true)) {
          companionChildren.push(...child.children);
        }
      }
      const symId = `${path}:${sym.selectionRange.start.line}`;
      const qualifiedName = enclosingName ? `${enclosingName}.${sym.name}` : sym.name;
      out.push({
        symbol: sym,
        enclosingName,
        enclosingId,
        companionChildren,
      });
      if (sym.children.length) {
        collectTypeSymbols(sym.children, lines, path, qualifiedName, symId, out);
      }
    } else if (sym.children.length) {
      collectTypeSymbols(sym.children, lines, path, enclosingName, enclosingId, out);
    }
  }
  return out;
}

export function extractDependencyTypeRefs(
  lines: ReadonlyArray<string>,
  startLine: number,
  endLine: number,
  selfName: string,
  limit = 6,
): Array<{ name: string; label?: string; line: number; character: number }> {
  const results: Array<{ name: string; label?: string; line: number; character: number }> = [];
  const seen = new Set<string>();
  const upperLine = Math.min(lines.length - 1, Math.max(startLine, Math.min(endLine, startLine + 40)));
  const propTypeRegex = /(?:(?:val|var)\s+)?([a-z_][A-Za-z0-9_]*)\s*:\s*([^=,{)\n]+)/g;
  const typeIdentRegex = /\b([A-Z][A-Za-z0-9_]*)\b/g;

  for (let lineIdx = startLine; lineIdx <= upperLine; lineIdx++) {
    const raw = lines[lineIdx];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    // Skip method bodies when scanning class header + top properties.
    if (lineIdx > startLine && /\bfun\s+/.test(trimmed)) break;
    const commentIdx = raw.indexOf('//');
    const code = commentIdx >= 0 ? raw.slice(0, commentIdx) : raw;

    propTypeRegex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = propTypeRegex.exec(code)) !== null) {
      const label = m[1];
      const typeChunk = m[2];
      const typeOffset = m.index + m[0].length - typeChunk.length;
      typeIdentRegex.lastIndex = 0;
      let tm: RegExpExecArray | null;
      while ((tm = typeIdentRegex.exec(typeChunk)) !== null) {
        const typeName = tm[1];
        if (typeName === selfName || IGNORED_DEPENDENCY_TYPES.has(typeName) || seen.has(typeName)) continue;
        seen.add(typeName);
        results.push({
          name: typeName,
          label,
          line: lineIdx,
          character: typeOffset + tm.index,
        });
        if (results.length >= limit) return results;
      }
    }
  }
  return results;
}

export async function buildClassDiagram(ctx: DiagramContext): Promise<ClassDiagram> {
  const MAX_FILES = 16;
  const MAX_NODES = 30;
  const warnings: string[] = [];
  let truncated = false;

  const ktFiles = ctx.files
    .map(file => ({ file, path: ctx.side === 'after' ? file.after : file.before }))
    .filter((entry): entry is { file: DiagramFileInput; path: string } => isKotlinFile(entry.path));

  if (ktFiles.length > MAX_FILES) {
    truncated = true;
    warnings.push(`変更 Kotlin ファイルが多いため、先頭 ${MAX_FILES} ファイルからクラス図を生成しました。`);
  }
  const selectedFiles = ktFiles.slice(0, MAX_FILES);

  const nodesById = new Map<string, ClassDiagramNode>();
  const nodeIdByPathAndLine = new Map<string, string>();
  const nodeIdByName = new Map<string, string>();
  const edgesById = new Map<string, ClassDiagramEdge>();

  const makeTypeId = (path: string, line: number) => `${path}:${line}`;

  const registerNode = (node: ClassDiagramNode, shortName?: string) => {
    nodesById.set(node.id, node);
    nodeIdByPathAndLine.set(`${node.path}:${node.line}`, node.id);
    if (!nodeIdByName.has(node.name)) nodeIdByName.set(node.name, node.id);
    if (shortName && !nodeIdByName.has(shortName)) nodeIdByName.set(shortName, node.id);
  };

  const addEdge = (from: string, to: string, kind: ClassDiagramEdge['kind'], label?: string) => {
    if (from === to) return;
    if (!nodesById.has(from) || !nodesById.has(to)) return;
    // Prefer extends/implements over redundant nested/depends edges between the same pair.
    if (kind === 'depends' || kind === 'nested') {
      if (
        edgesById.has(`${from}->${to}:extends`) ||
        edgesById.has(`${from}->${to}:implements`) ||
        edgesById.has(`${to}->${from}:extends`) ||
        edgesById.has(`${to}->${from}:implements`)
      ) {
        return;
      }
    }
    const id = `${from}->${to}:${kind}`;
    if (!edgesById.has(id)) {
      edgesById.set(id, { id, from, to, kind, label });
    }
  };

  type DiffTypeMeta = {
    node: ClassDiagramNode;
    symbol: LspDocumentSymbol;
    text: string;
    lines: string[];
    enclosingId: string | null;
  };
  const diffTypes: DiffTypeMeta[] = [];

  for (const { file, path } of selectedFiles) {
    if (ctx.signal?.aborted) break;
    const validPath = requirePath(path);
    const { text, lines } = await ctx.readFile(ctx.root, ctx.revision, validPath);
    if (text === null || !lines) continue;

    const { status: fileStatus, changedLines } = await computeChangedLinesForSide(ctx, file, validPath);
    const packageName = parsePackageName(lines);
    const source: Revision = { revision: ctx.revision, path: validPath };

    let symbols: LspDocumentSymbol[] = [];
    if (ctx.definitions.documentSymbols) {
      symbols = await ctx.definitions.documentSymbols(ctx.root, source, text, ctx.signal).catch(() => []);
    }
    if (!symbols.length) {
      symbols = fallbackSymbolsFromSource(lines);
    }

    const typeSymbols = collectTypeSymbols(symbols, lines, validPath);
    for (const collected of typeSymbols) {
      const { symbol: sym, enclosingName, enclosingId, companionChildren } = collected;
      if (nodesById.size >= MAX_NODES) {
        truncated = true;
        break;
      }
      const lineIdx = sym.selectionRange.start.line;
      const charIdx = sym.selectionRange.start.character;
      const declLine = lines[lineIdx] ?? '';
      const stereotype = detectStereotype(declLine, sym.kind);

      let nodeStatus: DiffStatus;
      if (fileStatus === 'added' || fileStatus === 'deleted') {
        nodeStatus = fileStatus;
      } else if (!changedLines || rangeIntersectsLines(sym.range, changedLines)) {
        nodeStatus = 'modified';
      } else {
        nodeStatus = 'context';
      }

      // Skip unchanged nested types (e.g. untouched `AppGraph.Factory`) so they don't float
      // as unrelated cards; hierarchy/dependency resolution still pulls them in when relevant.
      if (enclosingName !== null && nodeStatus === 'context') {
        continue;
      }

      const properties: ClassDiagramMember[] = [];
      const methods: ClassDiagramMember[] = [];
      const pushMember = (child: LspDocumentSymbol, fromCompanion: boolean) => {
        const cLine = child.selectionRange.start.line;
        const cChar = child.selectionRange.start.character;
        const memberLine = lines[cLine] ?? '';
        const memberChanged = fileStatus === 'added' || fileStatus === 'deleted' || rangeIntersectsLines(child.range, changedLines);
        // Only surface companion object members when they were actually changed in the diff.
        if (fromCompanion && !memberChanged) return;
        if (PROPERTY_KINDS.has(child.kind)) {
          properties.push({
            kind: 'property',
            name: child.name,
            signature: cleanMemberSignature(memberLine || child.name, child.name),
            line: cLine,
            character: cChar,
            changed: memberChanged,
          });
        } else if (FUNCTION_KINDS.has(child.kind)) {
          // Skip primary constructors reported on the class/data class header line.
          if (
            child.kind === SYMBOL_CONSTRUCTOR &&
            (cLine === lineIdx || (/\b(?:class|interface|object)\b/.test(memberLine) && !/\bconstructor\b/.test(memberLine)))
          ) {
            return;
          }
          methods.push({
            kind: 'method',
            name: cleanMethodName(child.name),
            signature: cleanMemberSignature(memberLine || child.name, child.name),
            line: cLine,
            character: cChar,
            changed: memberChanged,
          });
        }
      };

      for (const child of sym.children) pushMember(child, false);
      for (const child of companionChildren) pushMember(child, true);

      // Prioritize changed members, then keep concise limits for readability.
      const sortMembers = (list: ClassDiagramMember[], cap: number) =>
        [...list].sort((a, b) => Number(Boolean(b.changed)) - Number(Boolean(a.changed)) || a.line - b.line).slice(0, cap);

      const displayName = enclosingName ? `${enclosingName}.${sym.name}` : sym.name;
      const node: ClassDiagramNode = {
        id: makeTypeId(validPath, lineIdx),
        name: displayName,
        stereotype,
        packageName,
        path: validPath,
        line: lineIdx,
        character: charIdx,
        status: nodeStatus,
        ...(isKotlinTestPath(validPath) ? { isTest: true } : {}),
        properties: sortMembers(properties, 7),
        methods: sortMembers(methods, 9),
      };
      registerNode(node, enclosingName ? undefined : sym.name);
      diffTypes.push({ node, symbol: sym, text, lines, enclosingId });
    }
  }

  const ensureContextTypeNode = async (item: LspTypeNode): Promise<string | null> => {
    const existing = nodeIdByPathAndLine.get(`${item.path}:${item.line}`);
    if (existing) return existing;
    if (nodesById.size >= MAX_NODES) {
      truncated = true;
      return null;
    }
    const { lines } = await ctx.readFile(ctx.root, item.revision, item.path).catch(() => ({ text: null, lines: null }));
    const declLine = lines?.[item.line] ?? '';
    if (/\bcompanion\s+object\b/.test(declLine)) return null;
    const stereotype = detectStereotype(declLine, item.kind);
    const packageName = lines ? parsePackageName(lines) : (item.detail ?? '');
    const enclosingChain = lines ? findEnclosingTypeChain(lines, item.line) : [];
    const displayName = enclosingChain.length && !item.name.includes('.')
      ? `${enclosingChain.join('.')}.${item.name}`
      : item.name;
    const id = makeTypeId(item.path, item.line);
    registerNode({
      id,
      name: displayName,
      stereotype,
      packageName,
      path: item.path,
      line: item.line,
      character: item.character,
      status: 'context',
      ...(isKotlinTestPath(item.path) ? { isTest: true } : {}),
      properties: [],
      methods: [],
    }, enclosingChain.length ? undefined : item.name);
    return id;
  };

  // Resolve inheritance / implementation edges via typeHierarchy.
  if (ctx.definitions.typeHierarchyGraph) {
    for (const meta of diffTypes) {
      if (ctx.signal?.aborted) break;
      const source: Revision = { revision: ctx.revision, path: meta.node.path };
      const graph = await ctx.definitions.typeHierarchyGraph(
        ctx.root,
        source,
        { line: meta.node.line, character: meta.node.character },
        meta.text,
        ctx.signal,
      ).catch(() => ({ item: null, supertypes: [], subtypes: [] }));

      for (const sup of graph.supertypes.slice(0, 6)) {
        const supId = await ensureContextTypeNode(sup);
        if (!supId) continue;
        const supNode = nodesById.get(supId);
        const edgeKind = supNode && (supNode.stereotype === 'interface' || supNode.stereotype === 'sealed interface' || supNode.stereotype === 'fun interface')
          ? 'implements'
          : 'extends';
        addEdge(meta.node.id, supId, edgeKind);
      }
      for (const sub of graph.subtypes.slice(0, 6)) {
        const subId = await ensureContextTypeNode(sub);
        if (!subId) continue;
        const edgeKind = meta.node.stereotype === 'interface' || meta.node.stereotype === 'sealed interface' || meta.node.stereotype === 'fun interface'
          ? 'implements'
          : 'extends';
        addEdge(subId, meta.node.id, edgeKind);
      }
    }
  }

  // Link nested diff types to their enclosing type when they aren't already linked by inheritance.
  for (const meta of diffTypes) {
    if (meta.enclosingId && nodesById.has(meta.enclosingId)) {
      addEdge(meta.enclosingId, meta.node.id, 'nested');
    }
  }

  // Resolve property/constructor type dependencies within the repository.
  for (const meta of diffTypes) {
    if (ctx.signal?.aborted) break;
    const refs = extractDependencyTypeRefs(
      meta.lines,
      meta.symbol.range.start.line,
      meta.symbol.range.end.line,
      meta.node.name,
      5,
    );
    const source: Revision = { revision: ctx.revision, path: meta.node.path };
    for (const ref of refs) {
      if (ctx.signal?.aborted) break;
      const knownId = nodeIdByName.get(ref.name);
      if (knownId) {
        addEdge(meta.node.id, knownId, 'depends', ref.label);
        continue;
      }
      const defs = await ctx.definitions.find(
        ctx.root,
        source,
        { line: ref.line, character: ref.character },
        meta.text,
        ctx.signal,
      ).catch(() => []);
      const target = defs.find(d => d.revision === ctx.revision && isKotlinFile(d.path));
      if (!target) continue;
      const targetId = await ensureContextTypeNode({
        name: ref.name,
        kind: SYMBOL_CLASS,
        revision: target.revision,
        path: target.path,
        line: target.line,
        character: target.character,
      });
      if (targetId) {
        addEdge(meta.node.id, targetId, 'depends', ref.label);
      }
    }
  }

  return {
    kind: 'class',
    revision: ctx.revision,
    side: ctx.side,
    nodes: [...nodesById.values()],
    edges: [...edgesById.values()],
    truncated,
    warnings,
  };
}

export function validateDiagramKind(value: unknown): DiagramKind | null {
  return value === 'class' ? 'class' : null;
}

export function validateDiagramSide(value: unknown): DiagramSide {
  return value === 'before' ? 'before' : 'after';
}

export function validateDiagramFiles(raw: unknown): DiagramFileInput[] {
  if (!Array.isArray(raw)) return [];
  const result: DiagramFileInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const before = typeof obj.before === 'string' && obj.before && !obj.before.includes('\0') ? obj.before : null;
    const after = typeof obj.after === 'string' && obj.after && !obj.after.includes('\0') ? obj.after : null;
    if (!before && !after) continue;
    result.push({
      before,
      after,
      status: typeof obj.status === 'string' ? obj.status : undefined,
    });
    if (result.length >= 60) break;
  }
  return result;
}

export function normalizeDiagramRevision(rev: string): string {
  return requireRevision(rev);
}
