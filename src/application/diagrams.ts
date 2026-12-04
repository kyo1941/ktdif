import { parseHunks } from './diff.ts';
import { requirePath, requireRevision } from './review.ts';
import type { Position, Revision } from './review.ts';
import type {
  DefinitionPort,
  LspCallNode,
  LspDocumentSymbol,
  LspTypeNode,
  RepositoryPort,
} from './service.ts';

export type DiagramKind = 'class' | 'callGraph' | 'sequence';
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
  properties: ClassDiagramMember[];
  methods: ClassDiagramMember[];
};

export type ClassDiagramEdge = {
  id: string;
  from: string;
  to: string;
  kind: 'extends' | 'implements' | 'depends';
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

export type CallGraphNode = {
  id: string;
  name: string;
  container: string;
  path: string;
  line: number;
  character: number;
  status: DiffStatus;
  role: 'caller' | 'changed' | 'callee';
};

export type CallGraphEdge = {
  id: string;
  from: string;
  to: string;
  callLine?: number;
  callCharacter?: number;
};

export type CallGraphDiagram = {
  kind: 'callGraph';
  revision: string;
  side: DiagramSide;
  nodes: CallGraphNode[];
  edges: CallGraphEdge[];
  truncated: boolean;
  warnings: string[];
};

export type SequenceEntryOption = {
  id: string;
  name: string;
  container: string;
  path: string;
  line: number;
  character: number;
  status: DiffStatus;
};

export type SequenceParticipant = {
  id: string;
  name: string;
  sublabel?: string;
  path: string;
  line: number;
  character: number;
  status: DiffStatus;
};

export type SequenceStep = {
  id: string;
  from: string;
  to: string;
  label: string;
  depth: number;
  callPath: string;
  callLine: number;
  callCharacter: number;
  targetPath: string;
  targetLine: number;
  targetCharacter: number;
  selfCall: boolean;
};

export type SequenceDiagram = {
  kind: 'sequence';
  revision: string;
  side: DiagramSide;
  entries: SequenceEntryOption[];
  selectedEntryId: string | null;
  participants: SequenceParticipant[];
  steps: SequenceStep[];
  truncated: boolean;
  warnings: string[];
};

export type DiagramResult = ClassDiagram | CallGraphDiagram | SequenceDiagram;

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

function baseNameNoExt(path: string): string {
  const file = path.split('/').pop() ?? path;
  return file.replace(/\.kts?$/, '');
}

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

function formatMethodLabel(name: string): string {
  const clean = cleanMethodName(name);
  if (!clean) return name;
  return `${clean}()`;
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

function findEnclosingTypeInLines(lines: ReadonlyArray<string>, lineIdx: number): { name: string; line: number; character: number } | null {
  const classDecl = /\b(?:class|interface|object)\s+(`[^`]+`|[\p{L}_][\p{L}\p{N}_]*)/u;
  let braceBalance = 0;
  for (let row = Math.min(lineIdx, lines.length - 1); row >= 0; row--) {
    const line = lines[row];
    if (row < lineIdx) {
      for (let i = line.length - 1; i >= 0; i--) {
        if (line[i] === '}') braceBalance++;
        else if (line[i] === '{') braceBalance--;
      }
      if (braceBalance < 0) {
        const m = classDecl.exec(line);
        if (m) {
          return { name: m[1], line: row, character: m.index + m[0].length - m[1].length };
        }
        braceBalance = 0;
      }
    } else {
      const m = classDecl.exec(line);
      if (m) {
        return { name: m[1], line: row, character: m.index + m[0].length - m[1].length };
      }
    }
  }
  return null;
}

function isKotlinFile(path: string | null): path is string {
  return Boolean(path && (path.endsWith('.kt') || path.endsWith('.kts')));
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

function collectTypeSymbols(symbols: ReadonlyArray<LspDocumentSymbol>, out: LspDocumentSymbol[] = []): LspDocumentSymbol[] {
  for (const sym of symbols) {
    if (TYPE_KINDS.has(sym.kind)) {
      out.push(sym);
    }
    if (sym.children.length) {
      collectTypeSymbols(sym.children, out);
    }
  }
  return out;
}

type FlatFunction = {
  symbol: LspDocumentSymbol;
  container: string;
};

function collectFunctionSymbols(
  symbols: ReadonlyArray<LspDocumentSymbol>,
  container: string,
  out: FlatFunction[] = [],
): FlatFunction[] {
  for (const sym of symbols) {
    if (FUNCTION_KINDS.has(sym.kind)) {
      out.push({ symbol: sym, container });
    }
    const nextContainer = TYPE_KINDS.has(sym.kind) ? sym.name : container;
    if (sym.children.length) {
      collectFunctionSymbols(sym.children, nextContainer, out);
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

  const registerNode = (node: ClassDiagramNode) => {
    nodesById.set(node.id, node);
    nodeIdByPathAndLine.set(`${node.path}:${node.line}`, node.id);
    if (!nodeIdByName.has(node.name)) nodeIdByName.set(node.name, node.id);
  };

  const addEdge = (from: string, to: string, kind: ClassDiagramEdge['kind'], label?: string) => {
    if (from === to) return;
    if (!nodesById.has(from) || !nodesById.has(to)) return;
    // Prefer extends/implements over a redundant depends edge between the same pair.
    if (kind === 'depends') {
      if (edgesById.has(`${from}->${to}:extends`) || edgesById.has(`${from}->${to}:implements`)) return;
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

    const typeSymbols = collectTypeSymbols(symbols);
    for (const sym of typeSymbols) {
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

      const properties: ClassDiagramMember[] = [];
      const methods: ClassDiagramMember[] = [];
      for (const child of sym.children) {
        const cLine = child.selectionRange.start.line;
        const cChar = child.selectionRange.start.character;
        const memberChanged = fileStatus === 'added' || fileStatus === 'deleted' || rangeIntersectsLines(child.range, changedLines);
        if (PROPERTY_KINDS.has(child.kind)) {
          properties.push({
            kind: 'property',
            name: child.name,
            signature: cleanMemberSignature(lines[cLine] ?? child.name, child.name),
            line: cLine,
            character: cChar,
            changed: memberChanged,
          });
        } else if (FUNCTION_KINDS.has(child.kind)) {
          methods.push({
            kind: 'method',
            name: cleanMethodName(child.name),
            signature: cleanMemberSignature(lines[cLine] ?? child.name, child.name),
            line: cLine,
            character: cChar,
            changed: memberChanged,
          });
        }
      }

      // Prioritize changed members, then keep concise limits for readability.
      const sortMembers = (list: ClassDiagramMember[], cap: number) =>
        [...list].sort((a, b) => Number(Boolean(b.changed)) - Number(Boolean(a.changed)) || a.line - b.line).slice(0, cap);

      const node: ClassDiagramNode = {
        id: makeTypeId(validPath, lineIdx),
        name: sym.name,
        stereotype,
        packageName,
        path: validPath,
        line: lineIdx,
        character: charIdx,
        status: nodeStatus,
        properties: sortMembers(properties, 7),
        methods: sortMembers(methods, 9),
      };
      registerNode(node);
      diffTypes.push({ node, symbol: sym, text, lines });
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
    const stereotype = detectStereotype(declLine, item.kind);
    const packageName = lines ? parsePackageName(lines) : (item.detail ?? '');
    const id = makeTypeId(item.path, item.line);
    registerNode({
      id,
      name: item.name,
      stereotype,
      packageName,
      path: item.path,
      line: item.line,
      character: item.character,
      status: 'context',
      properties: [],
      methods: [],
    });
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
        const edgeKind = supNode && (supNode.stereotype === 'interface' || supNode.stereotype === 'sealed interface')
          ? 'implements'
          : 'extends';
        addEdge(meta.node.id, supId, edgeKind);
      }
      for (const sub of graph.subtypes.slice(0, 6)) {
        const subId = await ensureContextTypeNode(sub);
        if (!subId) continue;
        const edgeKind = meta.node.stereotype === 'interface' || meta.node.stereotype === 'sealed interface'
          ? 'implements'
          : 'extends';
        addEdge(subId, meta.node.id, edgeKind);
      }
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

type DiffFunctionMeta = {
  id: string;
  name: string;
  container: string;
  path: string;
  line: number;
  character: number;
  status: DiffStatus;
  text: string;
};

async function collectDiffFunctions(ctx: DiagramContext, maxFiles: number, maxFunctions: number): Promise<{
  functions: DiffFunctionMeta[];
  truncated: boolean;
  warnings: string[];
}> {
  const warnings: string[] = [];
  let truncated = false;
  const ktFiles = ctx.files
    .map(file => ({ file, path: ctx.side === 'after' ? file.after : file.before }))
    .filter((entry): entry is { file: DiagramFileInput; path: string } => isKotlinFile(entry.path));

  if (ktFiles.length > maxFiles) {
    truncated = true;
    warnings.push(`変更 Kotlin ファイルが多いため、先頭 ${maxFiles} ファイルから関数を抽出しました。`);
  }

  const changedFns: DiffFunctionMeta[] = [];
  const fallbackFns: DiffFunctionMeta[] = [];
  const seen = new Set<string>();

  for (const { file, path } of ktFiles.slice(0, maxFiles)) {
    if (ctx.signal?.aborted) break;
    const validPath = requirePath(path);
    const { text, lines } = await ctx.readFile(ctx.root, ctx.revision, validPath);
    if (text === null || !lines) continue;

    const { status: fileStatus, changedLines } = await computeChangedLinesForSide(ctx, file, validPath);
    const source: Revision = { revision: ctx.revision, path: validPath };
    let symbols: LspDocumentSymbol[] = [];
    if (ctx.definitions.documentSymbols) {
      symbols = await ctx.definitions.documentSymbols(ctx.root, source, text, ctx.signal).catch(() => []);
    }
    if (!symbols.length) {
      symbols = fallbackSymbolsFromSource(lines);
    }

    const fileBase = baseNameNoExt(validPath);
    const flatFns = collectFunctionSymbols(symbols, fileBase);
    let addedInFile = 0;

    for (const { symbol, container } of flatFns) {
      const lineIdx = symbol.selectionRange.start.line;
      const charIdx = symbol.selectionRange.start.character;
      const id = `${validPath}:${lineIdx}`;
      if (seen.has(id)) continue;
      seen.add(id);

      const name = cleanMethodName(symbol.name);
      if (!name) continue;
      const isChanged = fileStatus === 'added' || fileStatus === 'deleted' || !changedLines || rangeIntersectsLines(symbol.range, changedLines);
      const item: DiffFunctionMeta = {
        id,
        name,
        container,
        path: validPath,
        line: lineIdx,
        character: charIdx,
        status: isChanged ? fileStatus : 'context',
        text,
      };
      if (isChanged) {
        changedFns.push(item);
        addedInFile++;
      } else if (fallbackFns.length < maxFunctions) {
        fallbackFns.push(item);
      }
      if (changedFns.length >= maxFunctions) {
        truncated = true;
        break;
      }
      if (addedInFile >= 4) break;
    }
    if (changedFns.length >= maxFunctions) break;
  }

  const functions = changedFns.length ? changedFns : fallbackFns.slice(0, maxFunctions);
  return { functions, truncated, warnings };
}

async function resolveCallNodeContainer(ctx: DiagramContext, node: LspCallNode): Promise<string> {
  const { lines } = await ctx.readFile(ctx.root, node.revision, node.path).catch(() => ({ text: null, lines: null }));
  if (lines) {
    const enclosing = findEnclosingTypeInLines(lines, node.line);
    if (enclosing) return enclosing.name;
  }
  return baseNameNoExt(node.path);
}

export async function buildCallGraphDiagram(ctx: DiagramContext): Promise<CallGraphDiagram> {
  const MAX_CHANGED_FUNCTIONS = 12;
  const MAX_NODES = 42;
  const MAX_NEIGHBORS = 7;

  const { functions, truncated: fnTruncated, warnings } = await collectDiffFunctions(ctx, 14, MAX_CHANGED_FUNCTIONS);
  let truncated = fnTruncated;

  const nodesById = new Map<string, CallGraphNode>();
  const edgesById = new Map<string, CallGraphEdge>();

  for (const fn of functions) {
    nodesById.set(fn.id, {
      id: fn.id,
      name: fn.name,
      container: fn.container,
      path: fn.path,
      line: fn.line,
      character: fn.character,
      status: fn.status,
      role: 'changed',
    });
  }

  const addEdge = (from: string, to: string, callSite?: Position) => {
    if (from === to) return;
    const id = `${from}->${to}`;
    if (!edgesById.has(id)) {
      edgesById.set(id, {
        id,
        from,
        to,
        callLine: callSite?.line,
        callCharacter: callSite?.character,
      });
    }
  };

  if (ctx.definitions.callHierarchy) {
    for (const fn of functions) {
      if (ctx.signal?.aborted) break;
      const source: Revision = { revision: ctx.revision, path: fn.path };
      const ch = await ctx.definitions.callHierarchy(
        ctx.root,
        source,
        { line: fn.line, character: fn.character },
        fn.text,
        'both',
        ctx.signal,
      ).catch(() => ({ item: null, incoming: [], outgoing: [] }));

      for (const inc of ch.incoming.slice(0, MAX_NEIGHBORS)) {
        const callerId = `${inc.node.path}:${inc.node.line}`;
        if (!nodesById.has(callerId)) {
          if (nodesById.size >= MAX_NODES) {
            truncated = true;
            continue;
          }
          const container = await resolveCallNodeContainer(ctx, inc.node);
          nodesById.set(callerId, {
            id: callerId,
            name: cleanMethodName(inc.node.name),
            container,
            path: inc.node.path,
            line: inc.node.line,
            character: inc.node.character,
            status: 'context',
            role: 'caller',
          });
        }
        addEdge(callerId, fn.id, inc.callSites[0]);
      }

      for (const out of ch.outgoing.slice(0, MAX_NEIGHBORS)) {
        const calleeId = `${out.node.path}:${out.node.line}`;
        if (!nodesById.has(calleeId)) {
          if (nodesById.size >= MAX_NODES) {
            truncated = true;
            continue;
          }
          const container = await resolveCallNodeContainer(ctx, out.node);
          nodesById.set(calleeId, {
            id: calleeId,
            name: cleanMethodName(out.node.name),
            container,
            path: out.node.path,
            line: out.node.line,
            character: out.node.character,
            status: 'context',
            role: 'callee',
          });
        }
        addEdge(fn.id, calleeId, out.callSites[0]);
      }
    }
  } else {
    warnings.push('Kotlin LSP の Call Hierarchy が利用できないため、変更関数のみ表示しています。');
  }

  return {
    kind: 'callGraph',
    revision: ctx.revision,
    side: ctx.side,
    nodes: [...nodesById.values()],
    edges: [...edgesById.values()],
    truncated,
    warnings,
  };
}

export async function buildSequenceDiagram(
  ctx: DiagramContext,
  requestedEntryId?: string | null,
): Promise<SequenceDiagram> {
  const MAX_ENTRIES = 20;
  const MAX_DEPTH = 3;
  const MAX_STEPS = 34;

  const { functions, truncated: fnTruncated, warnings } = await collectDiffFunctions(ctx, 16, MAX_ENTRIES);
  let truncated = fnTruncated;

  const entries: SequenceEntryOption[] = functions.map(fn => ({
    id: fn.id,
    name: fn.name,
    container: fn.container,
    path: fn.path,
    line: fn.line,
    character: fn.character,
    status: fn.status,
  }));

  if (!functions.length) {
    return {
      kind: 'sequence',
      revision: ctx.revision,
      side: ctx.side,
      entries: [],
      selectedEntryId: null,
      participants: [],
      steps: [],
      truncated,
      warnings,
    };
  }

  const entryFn = (requestedEntryId && functions.find(f => f.id === requestedEntryId)) || functions[0];
  const participantsById = new Map<string, SequenceParticipant>();
  const steps: SequenceStep[] = [];

  const ensureParticipant = async (
    name: string,
    path: string,
    line: number,
    character: number,
    status: DiffStatus,
  ): Promise<string> => {
    const id = `${path}::${name}`;
    if (participantsById.has(id)) return id;
    const { lines } = await ctx.readFile(ctx.root, ctx.revision, path).catch(() => ({ text: null, lines: null }));
    const enclosing = lines ? findEnclosingTypeInLines(lines, line) : null;
    const pkg = lines ? parsePackageName(lines) : '';
    participantsById.set(id, {
      id,
      name,
      sublabel: pkg ? pkg.split('.').slice(-2).join('.') : undefined,
      path,
      line: enclosing?.line ?? line,
      character: enclosing?.character ?? character,
      status,
    });
    return id;
  };

  const diffFnStatusById = new Map(functions.map(f => [f.id, f.status]));
  const rootParticipantId = await ensureParticipant(
    entryFn.container,
    entryFn.path,
    entryFn.line,
    entryFn.character,
    entryFn.status,
  );

  // Add an initial entry arrow so the reader sees which function starts the sequence.
  steps.push({
    id: 'step-0',
    from: rootParticipantId,
    to: rootParticipantId,
    label: formatMethodLabel(entryFn.name),
    depth: 0,
    callPath: entryFn.path,
    callLine: entryFn.line,
    callCharacter: entryFn.character,
    targetPath: entryFn.path,
    targetLine: entryFn.line,
    targetCharacter: entryFn.character,
    selfCall: true,
  });

  if (ctx.definitions.callHierarchy) {
    const visitedStack = new Set<string>([entryFn.id]);

    const walk = async (
      fnPath: string,
      fnLine: number,
      fnChar: number,
      fromParticipantId: string,
      depth: number,
    ) => {
      if (depth >= MAX_DEPTH || steps.length >= MAX_STEPS || ctx.signal?.aborted) return;
      const { text } = await ctx.readFile(ctx.root, ctx.revision, fnPath).catch(() => ({ text: null, lines: null }));
      if (text === null) return;

      const ch = await ctx.definitions.callHierarchy!(
        ctx.root,
        { revision: ctx.revision, path: fnPath },
        { line: fnLine, character: fnChar },
        text,
        'outgoing',
        ctx.signal,
      ).catch(() => ({ item: null, incoming: [], outgoing: [] }));

      // Flatten each outgoing call site and sort by source line/character order (top-to-bottom).
      const occurrences: Array<{ node: LspCallNode; site: Position }> = [];
      for (const edge of ch.outgoing) {
        const sites = edge.callSites.length ? edge.callSites : [{ line: fnLine, character: fnChar }];
        for (const site of sites.slice(0, 3)) {
          occurrences.push({ node: edge.node, site });
        }
      }
      occurrences.sort((a, b) => a.site.line - b.site.line || a.site.character - b.site.character);

      for (const occ of occurrences) {
        if (steps.length >= MAX_STEPS || ctx.signal?.aborted) {
          truncated = true;
          break;
        }
        const targetId = `${occ.node.path}:${occ.node.line}`;
        const container = await resolveCallNodeContainer(ctx, occ.node);
        const toParticipantId = await ensureParticipant(
          container,
          occ.node.path,
          occ.node.line,
          occ.node.character,
          diffFnStatusById.get(targetId) ?? 'context',
        );
        steps.push({
          id: `step-${steps.length}`,
          from: fromParticipantId,
          to: toParticipantId,
          label: formatMethodLabel(occ.node.name),
          depth: depth + 1,
          callPath: fnPath,
          callLine: occ.site.line,
          callCharacter: occ.site.character,
          targetPath: occ.node.path,
          targetLine: occ.node.line,
          targetCharacter: occ.node.character,
          selfCall: fromParticipantId === toParticipantId,
        });

        if (!visitedStack.has(targetId) && depth + 1 < MAX_DEPTH) {
          visitedStack.add(targetId);
          await walk(occ.node.path, occ.node.line, occ.node.character, toParticipantId, depth + 1);
          visitedStack.delete(targetId);
        }
      }
    };

    await walk(entryFn.path, entryFn.line, entryFn.character, rootParticipantId, 0);
  } else {
    warnings.push('Kotlin LSP の Call Hierarchy が利用できないため、呼び出しシーケンスを展開できませんでした。');
  }

  return {
    kind: 'sequence',
    revision: ctx.revision,
    side: ctx.side,
    entries,
    selectedEntryId: entryFn.id,
    participants: [...participantsById.values()],
    steps,
    truncated,
    warnings,
  };
}

export function validateDiagramKind(value: unknown): DiagramKind | null {
  if (value === 'class' || value === 'callGraph' || value === 'sequence') return value;
  return null;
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
