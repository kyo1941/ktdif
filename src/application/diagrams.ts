import { parseHunks } from './diff.ts';
import {
  findMemberAccesses,
  findMentions,
  functionBodyStart,
  KotlinSource,
  outlineSymbols,
  propertyBodyStart,
  readTypeHeader,
  splitTopLevel,
  supertypeNameSpans,
  SymbolKind,
} from './kotlin-structure.ts';
import type { MemberAccess, Mention, Span } from './kotlin-structure.ts';
import { requirePath, requireRevision } from './review.ts';
import type { Position, Target } from './review.ts';
import type {
  DefinitionPort,
  LspDocumentSymbol,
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

export type MemberVisibility = 'public' | 'internal' | 'protected' | 'private';

export type ClassDiagramMember = {
  kind: 'entry' | 'property' | 'method';
  name: string;
  signature: string;
  visibility: MemberVisibility;
  line: number;
  character: number;
  changed: boolean;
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
  isTest: boolean;
  members: ClassDiagramMember[];
};

export type ClassDiagramEdgeKind = 'extends' | 'implements' | 'nested' | 'holds' | 'signature' | 'uses';

export type ClassDiagramEdge = {
  id: string;
  from: string;
  to: string;
  kind: ClassDiagramEdgeKind;
  via: string[];
  line: number;
  character: number;
  changed: boolean;
};

export type ClassDiagram = {
  kind: 'class';
  revision: string;
  side: DiagramSide;
  nodes: ClassDiagramNode[];
  edges: ClassDiagramEdge[];
  omittedTypes: string[];
  unansweredLookups: number;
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
  waitForReader?: () => Promise<void>;
  signal?: AbortSignal;
}

const MAX_FILES = 400;
const MAX_CHANGED_CARDS = 80;
const MAX_CONNECTOR_SEARCHES = 10;
const CONNECTOR_SEARCH_TIMEOUT_MS = 10_000;
const PARALLEL_LOOKUPS = 8;

const TYPE_KINDS = new Set<number>([
  SymbolKind.class, SymbolKind.enum, SymbolKind.interface, SymbolKind.object, SymbolKind.struct,
]);
const FUNCTION_KINDS = new Set<number>([SymbolKind.method, SymbolKind.function]);
const PROPERTY_KINDS = new Set<number>([
  SymbolKind.property, SymbolKind.field, SymbolKind.variable, SymbolKind.constant,
]);

const KOTLIN_BUILT_INS = new Set([
  'Any', 'Unit', 'Nothing', 'Boolean', 'Byte', 'Short', 'Int', 'Long', 'Float', 'Double', 'Char',
  'String', 'CharSequence', 'Number', 'Comparable', 'Throwable', 'Exception', 'List', 'MutableList',
  'Set', 'MutableSet', 'Map', 'MutableMap', 'Collection', 'Iterable', 'Sequence', 'Array', 'Pair', 'Triple',
]);

type FileChanges =
  | { kind: 'whole'; status: 'added' | 'deleted' }
  | { kind: 'partial'; lines: ReadonlySet<number>; gaps: ReadonlySet<number> }
  | { kind: 'unknown' }
  | { kind: 'none' };

type Declaration = {
  file: KotlinFile;
  symbol: LspDocumentSymbol | null;
  members: LspDocumentSymbol[];
  parent: Declaration | null;
  children: Declaration[];
  span: Span;
  id: string;
  name: string;
  qualifiedName: string;
  position: Position;
  stereotype: ClassStereotype;
  status: DiffStatus;
};

type KotlinFile = {
  path: string;
  source: KotlinSource;
  packageName: string;
  imports: Map<string, string>;
  wildcardImports: Set<string>;
  changes: FileChanges;
  types: Declaration[];
  topLevel: Declaration | null;
};

type RelationRole = 'inherits' | 'holds' | 'signature' | 'uses';
type Relation = { from: Declaration; to: Declaration; role: RelationRole; via: string; position: Position };
type Region = { span: Span; role: RelationRole; via: string };

const ROLE_STRENGTH: RelationRole[] = ['inherits', 'holds', 'signature', 'uses'];

async function inParallel<T, R>(items: ReadonlyArray<T>, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL_LOOKUPS, items.length) }, worker));
  return results;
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
  if (kind === SymbolKind.interface) return 'interface';
  if (kind === SymbolKind.enum) return 'enum';
  if (kind === SymbolKind.object) return 'object';
  return 'class';
}

function isKotlinFile(path: string | null): path is string {
  return Boolean(path && (path.endsWith('.kt') || path.endsWith('.kts')));
}

function isGeneratedPath(path: string): boolean {
  return /(?:^|\/)build\/generated\//.test(path);
}

export function isKotlinTestPath(path: string): boolean {
  if (/(?:^|\/)(?:test|tests|commonTest|jvmTest|androidTest|androidUnitTest|androidInstrumentedTest|iosTest|desktopTest|jsTest|wasmJsTest|nativeTest|unitTest|integrationTest|screenshotTest|uiTest)(?:\/|$)/i.test(path)) {
    return true;
  }
  return /(?:Test|Tests|Spec)\.kts?$/.test(path);
}

function changesFromPatch(patch: string, side: DiagramSide): FileChanges {
  const lines = new Set<number>();
  const gaps = new Set<number>();
  for (const hunk of parseHunks(patch)) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(hunk.header);
    if (!header) continue;
    const [start, count] = side === 'before' ? [header[1], header[2]] : [header[3], header[4]];
    let nextLine = Number(start) - (count === '0' ? 0 : 1);
    for (const row of hunk.rows) {
      const own = side === 'before' ? row.left : row.right;
      if (own) {
        if (own.kind !== 'context') lines.add(own.number - 1);
        nextLine = own.number;
      } else {
        gaps.add(nextLine);
      }
    }
  }
  return { kind: 'partial', lines, gaps };
}

function touches(changes: FileChanges, start: number, end: number): boolean {
  if (changes.kind === 'none') return false;
  if (changes.kind !== 'partial') return true;
  for (const line of changes.lines) if (line >= start && line <= end) return true;
  for (const gap of changes.gaps) if (gap > start && gap <= end) return true;
  return false;
}

function statusOf(changes: FileChanges, start: number, end: number): DiffStatus {
  if (changes.kind === 'whole') return changes.status;
  return touches(changes, start, end) ? 'modified' : 'context';
}

const isChanged = (declaration: Declaration) => declaration.status !== 'context';
const isInterface = (declaration: Declaration) => declaration.stereotype.endsWith('interface');
const isTest = (declaration: Declaration) => isKotlinTestPath(declaration.file.path);
const isCompanion = (symbol: LspDocumentSymbol, code: string, start: number) =>
  symbol.kind === SymbolKind.object && (symbol.name === 'Companion' || /\bcompanion\s+object\s*$/.test(code.slice(Math.max(0, start - 40), start)));

function hasOwnCard(declaration: Declaration): boolean {
  if (!declaration.parent) return true;
  const hasBehavior = declaration.children.length > 0 || declaration.members.some(member => FUNCTION_KINDS.has(member.kind));
  return isChanged(declaration) && hasBehavior;
}

function cardFor(declaration: Declaration): Declaration {
  let current = declaration;
  while (current.parent && !hasOwnCard(current)) current = current.parent;
  return current;
}

function isCollaborator(declaration: Declaration): boolean {
  const { code } = declaration.file.source;
  const modifiers = declaration.symbol
    ? code.slice(declaration.span.start, declaration.file.source.offsetAt(declaration.position))
    : '';
  return !/\b(?:data|value|enum)\s+class\s+$/.test(modifiers)
    && declaration.members.some(member => FUNCTION_KINDS.has(member.kind));
}

function foldedChildren(declaration: Declaration): Declaration[] {
  return declaration.children.filter(child => !hasOwnCard(child));
}

function declareTypes(file: KotlinFile, symbols: ReadonlyArray<LspDocumentSymbol>): void {
  const { source, changes } = file;
  const declare = (symbol: LspDocumentSymbol, parent: Declaration | null) => {
    const start = source.offsetAt(symbol.selectionRange.start);
    const members: LspDocumentSymbol[] = [];
    const nested: LspDocumentSymbol[] = [];
    for (const child of symbol.children) {
      if (!TYPE_KINDS.has(child.kind)) members.push(child);
      else if (isCompanion(child, source.code, source.offsetAt(child.selectionRange.start))) {
        for (const inner of child.children) (TYPE_KINDS.has(inner.kind) ? nested : members).push(inner);
      } else nested.push(child);
    }
    const span = { start: source.offsetAt(symbol.range.start), end: source.offsetAt(symbol.range.end) };
    const declaration: Declaration = {
      file,
      symbol,
      members,
      parent,
      children: [],
      span,
      id: `${file.path}:${symbol.selectionRange.start.line}:${symbol.selectionRange.start.character}`,
      name: parent ? `${parent.name}.${symbol.name}` : symbol.name,
      qualifiedName: [parent ? parent.qualifiedName : file.packageName, symbol.name].filter(Boolean).join('.'),
      position: symbol.selectionRange.start,
      stereotype: detectStereotype(source.code.slice(span.start, start), symbol.kind),
      status: statusOf(changes, symbol.range.start.line, symbol.range.end.line),
    };
    file.types.push(declaration);
    parent?.children.push(declaration);
    for (const child of nested) declare(child, declaration);
  };
  for (const symbol of symbols) if (TYPE_KINDS.has(symbol.kind)) declare(symbol, null);

  const topLevelMembers = symbols.filter(symbol => FUNCTION_KINDS.has(symbol.kind) || PROPERTY_KINDS.has(symbol.kind));
  if (!topLevelMembers.length) return;
  const touched = topLevelMembers.filter(member => touches(changes, member.range.start.line, member.range.end.line));
  const first = touched[0] ?? topLevelMembers[0];
  file.topLevel = {
    file,
    symbol: null,
    members: topLevelMembers,
    parent: null,
    children: [],
    span: { start: 0, end: source.code.length },
    id: `${file.path}:file`,
    name: file.path.slice(file.path.lastIndexOf('/') + 1),
    qualifiedName: `${file.packageName}/${file.path}`,
    position: first.selectionRange.start,
    stereotype: 'file',
    status: changes.kind === 'whole' ? changes.status : touched.length ? 'modified' : 'context',
  };
}

function declarationAt(file: KotlinFile, position: Position): Declaration | null {
  const offset = file.source.offsetAt(position);
  const enclosing = file.types.filter(type => type.span.start <= offset && offset <= type.span.end);
  if (enclosing.length) return enclosing.reduce((inner, type) => (type.span.start >= inner.span.start ? type : inner));
  const isTopLevelMember = file.topLevel?.members.some(member =>
    file.source.offsetAt(member.range.start) <= offset && offset <= file.source.offsetAt(member.range.end));
  return isTopLevelMember ? file.topLevel : null;
}

function nameSpan(source: KotlinSource, symbol: LspDocumentSymbol): Span {
  const start = source.offsetAt(symbol.selectionRange.start);
  const name = /^(?:`[^`\n]+`|[\p{L}_][\p{L}\p{N}_]*)/u.exec(source.code.slice(start, start + 200));
  return { start, end: start + (name?.[0].length ?? 0) };
}

function relationRegions(declaration: Declaration): Region[] {
  const { source } = declaration.file;
  const { code } = source;
  const regions: Region[] = [];
  let constructorParameters: Span | null = null;

  if (declaration.symbol) {
    const name = nameSpan(source, declaration.symbol);
    const header = readTypeHeader(code, name.end, declaration.span.end);
    constructorParameters = header.constructorParameters;
    regions.push({ span: { start: declaration.span.start, end: name.start }, role: 'uses', via: '' });
    for (const parameter of constructorParameters ? splitTopLevel(code, constructorParameters) : []) {
      const text = code.slice(parameter.start, parameter.end);
      const defaultValue = /=(?!=)/.exec(text);
      const typeEnd = defaultValue ? parameter.start + defaultValue.index : parameter.end;
      const parameterName = /(`[^`\n]+`|[\p{L}_][\p{L}\p{N}_]*)\s*:/u.exec(text)?.[1] ?? '';
      const role = /\b(?:val|var)\s/.test(text.slice(0, typeEnd - parameter.start)) ? 'holds' : 'signature';
      regions.push({ span: { start: parameter.start, end: typeEnd }, role, via: parameterName });
      if (defaultValue) regions.push({ span: { start: typeEnd, end: parameter.end }, role: 'uses', via: parameterName });
    }
    if (header.supertypes) {
      let cursor = header.supertypes.start;
      for (const supertype of supertypeNameSpans(code, header.supertypes)) {
        regions.push({ span: { start: cursor, end: supertype.start }, role: 'uses', via: '' });
        regions.push({ span: supertype, role: 'inherits', via: '' });
        cursor = supertype.end;
      }
      regions.push({ span: { start: cursor, end: header.supertypes.end }, role: 'uses', via: '' });
    }
  }

  for (const member of declaration.members) {
    const span = { start: source.offsetAt(member.range.start), end: source.offsetAt(member.range.end) };
    const name = nameSpan(source, member);
    if (constructorParameters && name.start >= constructorParameters.start && name.start < constructorParameters.end) continue;
    if (FUNCTION_KINDS.has(member.kind)) {
      const body = functionBodyStart(code, name.end, span.end);
      regions.push({ span: { start: span.start, end: body }, role: 'signature', via: member.name });
      regions.push({ span: { start: body, end: span.end }, role: 'uses', via: member.name });
    } else if (PROPERTY_KINDS.has(member.kind)) {
      const body = propertyBodyStart(code, name.end, span.end);
      const assignment = /=(?!=)/.exec(code.slice(name.end, body));
      const typeEnd = assignment ? name.end + assignment.index : body;
      const isExtension = code.slice(span.start, name.start).trimEnd().endsWith('.');
      regions.push({ span: { start: span.start, end: typeEnd }, role: isExtension ? 'signature' : 'holds', via: member.name });
      regions.push({ span: { start: typeEnd, end: span.end }, role: 'uses', via: member.name });
    } else if (member.kind === SymbolKind.constructor && constructorParameters && span.start <= constructorParameters.start && span.end >= constructorParameters.end) {
      continue;
    } else {
      regions.push({ span, role: 'uses', via: '' });
    }
  }

  for (const child of foldedChildren(declaration)) {
    const childName = child.symbol?.name ?? '';
    for (const region of relationRegions(child)) {
      regions.push({
        span: region.span,
        role: region.role === 'inherits' ? 'uses' : region.role,
        via: region.via ? `${childName}.${region.via}` : childName,
      });
    }
  }
  return regions.filter(region => region.span.end > region.span.start);
}

function describeMembers(declaration: Declaration): ClassDiagramMember[] {
  const { source, changes } = declaration.file;
  const { code } = source;
  const describe = (
    symbol: LspDocumentSymbol,
    kind: ClassDiagramMember['kind'],
    signature: string,
  ): ClassDiagramMember => {
    const modifiers = code.slice(source.offsetAt(symbol.range.start), source.offsetAt(symbol.selectionRange.start));
    const visibility = [...modifiers.matchAll(/\b(private|protected|internal|public)\b/g)].at(-1)?.[1] as MemberVisibility | undefined;
    return {
      kind,
      name: symbol.name,
      signature: signature.replace(/\s+/g, ' ').trim(),
      visibility: visibility ?? 'public',
      line: symbol.selectionRange.start.line,
      character: symbol.selectionRange.start.character,
      changed: touches(changes, symbol.range.start.line, symbol.range.end.line),
    };
  };
  const declaredText = (symbol: LspDocumentSymbol, bodyStart: typeof functionBodyStart) => {
    const name = nameSpan(source, symbol);
    return code.slice(name.end, bodyStart(code, name.end, source.offsetAt(symbol.range.end))).split(/=(?!=)/)[0];
  };

  const members: ClassDiagramMember[] = [];
  for (const child of foldedChildren(declaration)) {
    const parameters = child.members
      .filter(member => PROPERTY_KINDS.has(member.kind))
      .map(member => member.name);
    members.push(describe(child.symbol!, 'entry', child.symbol!.name + (parameters.length ? `(${parameters.join(', ')})` : '')));
  }
  const signatureOf = (symbol: LspDocumentSymbol, bodyStart: typeof functionBodyStart) => {
    const [, receiver = '', type] = /^([^(:]+\.)?(.*)$/s.exec(symbol.detail ?? declaredText(symbol, bodyStart))!;
    return receiver + symbol.name + type;
  };
  for (const member of declaration.members) {
    if (member.kind === SymbolKind.enumEntry) {
      members.push(describe(member, 'entry', member.name));
    } else if (PROPERTY_KINDS.has(member.kind)) {
      members.push(describe(member, 'property', signatureOf(member, propertyBodyStart)));
    } else if (FUNCTION_KINDS.has(member.kind)) {
      members.push(describe(member, 'method', signatureOf(member, functionBodyStart)));
    }
  }
  return members;
}

class Islands {
  private readonly parent = new Map<Declaration, Declaration>();

  constructor(cards: Iterable<Declaration>) {
    for (const card of cards) this.parent.set(card, card);
  }

  of(card: Declaration): Declaration {
    let root = card;
    while (this.parent.get(root) !== root) root = this.parent.get(root)!;
    return root;
  }

  join(cards: Iterable<Declaration>): void {
    const [first, ...rest] = cards;
    if (!first) return;
    for (const card of rest) this.parent.set(this.of(card), this.of(first));
  }

  count(cards: Iterable<Declaration>): number {
    return new Set([...cards].map(card => this.of(card))).size;
  }
}

export async function buildClassDiagram(ctx: DiagramContext): Promise<ClassDiagram> {
  const { definitions } = ctx;
  let unansweredLookups = 0;
  const files = new Map<string, Promise<KotlinFile | null>>();
  const relations: Relation[] = [];

  let activeLookups = 0;
  const waitingLookups: (() => void)[] = [];
  const ask = async <T>(lookup: () => Promise<T>, unanswered: T): Promise<T> => {
    if (activeLookups < PARALLEL_LOOKUPS) activeLookups++;
    else await new Promise<void>(resolve => waitingLookups.push(resolve));
    try {
      await ctx.waitForReader?.();
      ctx.signal?.throwIfAborted();
      return await lookup();
    } catch {
      ctx.signal?.throwIfAborted();
      unansweredLookups++;
      return unanswered;
    } finally {
      const next = waitingLookups.shift();
      if (next) next();
      else activeLookups--;
    }
  };

  const readChanges = async (input: DiagramFileInput): Promise<FileChanges> => {
    const { before, after } = input;
    if (!before) return { kind: 'whole', status: 'added' };
    if (!after) return { kind: 'whole', status: 'deleted' };
    const { otherRevision } = ctx;
    if (!otherRevision) return { kind: 'unknown' };
    const [parent, commit] = ctx.side === 'after' ? [otherRevision, ctx.revision] : [ctx.revision, otherRevision];
    return ask<FileChanges>(async () => changesFromPatch(
      await ctx.repository.diff(ctx.root, parent, requirePath(before), commit, requirePath(after)),
      ctx.side,
    ), { kind: 'unknown' });
  };

  const openFile = (path: string, input?: DiagramFileInput): Promise<KotlinFile | null> => {
    const opened = files.get(path);
    if (opened) return opened;
    const opening = (async () => {
      const { text } = await ask(() => ctx.readFile(ctx.root, ctx.revision, requirePath(path)), { text: null, lines: null });
      if (text === null) return null;
      const source = new KotlinSource(text);
      const [changes, reported] = await Promise.all([
        input ? readChanges(input) : { kind: 'none' as const },
        input && definitions.documentSymbols
          ? ask(() => definitions.documentSymbols!(ctx.root, { revision: ctx.revision, path }, text, ctx.signal), [])
          : [],
      ]);
      const file: KotlinFile = {
        path,
        source,
        packageName: source.packageName,
        imports: source.imports,
        wildcardImports: source.wildcardImports,
        changes,
        types: [],
        topLevel: null,
      };
      declareTypes(file, reported.length ? reported : outlineSymbols(source));
      return file;
    })();
    files.set(path, opening);
    return opening;
  };

  const changedInputs = ctx.files.flatMap(input => {
    const path = ctx.side === 'after' ? input.after : input.before;
    return isKotlinFile(path) ? [{ input, path }] : [];
  });
  const changedFiles = (await inParallel(changedInputs, ({ input, path }) => openFile(path, input)))
    .filter(file => file !== null);
  const declaredCards = changedFiles
    .flatMap(file => (file.topLevel ? [...file.types, file.topLevel] : file.types))
    .filter(hasOwnCard);
  const changedCards = declaredCards.filter(isChanged);
  const subjects = changedCards.length ? changedCards : declaredCards;
  const isSubject = new Set(subjects);

  const declaredByQualifiedName = new Map<string, Declaration[]>();
  for (const file of changedFiles) {
    for (const type of file.types) {
      declaredByQualifiedName.set(type.qualifiedName, [...declaredByQualifiedName.get(type.qualifiedName) ?? [], type]);
    }
  }
  const topLevelByQualifiedName = new Map<string, Declaration>();
  for (const { topLevel } of changedFiles) {
    for (const member of topLevel?.members ?? []) {
      topLevelByQualifiedName.set([topLevel!.file.packageName, member.name].filter(Boolean).join('.'), topLevel!);
    }
  }
  const visibleTopLevelNames = (file: KotlinFile): Set<string> => {
    const names = new Set<string>();
    for (const [qualifiedName, { file: { packageName } }] of topLevelByQualifiedName) {
      const name = qualifiedName.slice(packageName ? packageName.length + 1 : 0);
      if (file.packageName === packageName || file.wildcardImports.has(packageName)) names.add(name);
      for (const [alias, imported] of file.imports) if (imported === qualifiedName) names.add(alias);
    }
    return names;
  };

  const uniquelyDeclared = (qualifiedName: string | undefined): Declaration | null => {
    const candidates = qualifiedName ? declaredByQualifiedName.get(qualifiedName) : undefined;
    return candidates?.length === 1 ? candidates[0] : null;
  };

  const locate = async (targets: ReadonlyArray<Target>): Promise<Declaration | null> => {
    const target = targets.find(candidate => candidate.revision === ctx.revision && isKotlinFile(candidate.path) && !isGeneratedPath(candidate.path));
    const file = target && await openFile(target.path);
    return file ? declarationAt(file, target) : null;
  };

  const definitionsByScope = new Map<string, Promise<Declaration | null>>();
  const findDeclaration = (file: KotlinFile, part: { offset: number }, scope: string): Promise<Declaration | null> => {
    const known = definitionsByScope.get(scope);
    if (known) return known;
    const finding = ask(() => definitions.find(
      ctx.root,
      { revision: ctx.revision, path: file.path },
      file.source.positionAt(part.offset),
      file.source.text,
      ctx.signal,
    ), []).then(locate);
    definitionsByScope.set(scope, finding);
    return finding;
  };

  const descend = (declaration: Declaration, names: ReadonlyArray<{ name: string }>): Declaration => {
    let current = declaration;
    for (const { name } of names) {
      const child = current.children.find(candidate => candidate.symbol?.name === name);
      if (!child) break;
      current = child;
    }
    return current;
  };

  const resolveMention = async (card: Declaration, mention: Mention): Promise<Declaration | null> => {
    const { file } = card;
    const { code } = file.source;
    const [head, ...qualified] = mention.chain;
    const isMemberAccess = /\.\s*$/.test(code.slice(Math.max(0, head.offset - 20), head.offset));
    const isType = /^\p{Lu}/u.test(head.name);
    if (isMemberAccess || !isType) {
      return findDeclaration(file, head, `${file.path}@${head.offset}`);
    }
    const imported = file.imports.get(head.name);
    const isCall = !qualified.length && /^\s*[({]/.test(code.slice(head.offset + head.name.length));
    if (isCall && visibleTopLevelNames(file).has(head.name)) return findDeclaration(file, head, `${file.path}@${head.offset}`);
    if (!imported && !qualified.length && KOTLIN_BUILT_INS.has(head.name)) return null;
    const isNestedName = file.types.some(type => type.parent && type.symbol?.name === head.name);
    const scope = `${imported ?? `${file.path}:${isNestedName ? card.id : ''}:${head.name}`}${isCall ? '()' : ''}`;
    const declaration = uniquelyDeclared(imported)
      ?? await findDeclaration(file, head, scope)
      ?? (imported || isNestedName ? null : uniquelyDeclared([file.packageName, head.name].filter(Boolean).join('.')));
    return declaration && descend(declaration, qualified);
  };

  const readRelations = async (card: Declaration, onlyNames?: ReadonlySet<string>): Promise<void> => {
    const { file } = card;
    const { source } = file;
    const topLevelNames = visibleTopLevelNames(file);
    const found = relationRegions(card).flatMap(region =>
      findMentions(source.code, region.span, topLevelNames)
        .filter(mention => !onlyNames || mention.chain.some(part => onlyNames.has(part.name)))
        .map(mention => ({ region, mention })));
    await inParallel(found, async ({ region, mention }) => {
      const target = await resolveMention(card, mention);
      if (target) {
        relations.push({
          from: card,
          to: cardFor(target),
          role: region.role,
          via: region.via,
          position: source.positionAt(mention.chain[0].offset),
        });
      }
    });
  };

  const readInferredProperties = async (card: Declaration): Promise<void> => {
    if (!definitions.typeDefinition) return;
    const { file } = card;
    const { source } = file;
    const untyped = card.members.filter(member => {
      if (!PROPERTY_KINDS.has(member.kind)) return false;
      const name = nameSpan(source, member);
      return /^\s*(?:=|by\b)/.test(source.code.slice(name.end, name.end + 40));
    });
    await inParallel(untyped, async member => {
      const target = await locate(await ask(() => definitions.typeDefinition!(
        ctx.root,
        { revision: ctx.revision, path: file.path },
        member.selectionRange.start,
        source.text,
        ctx.signal,
      ), []));
      if (target) {
        relations.push({ from: card, to: cardFor(target), role: 'holds', via: member.name, position: member.selectionRange.start });
      }
    });
  };

  await inParallel(subjects, async card => {
    await readRelations(card);
    await readInferredProperties(card);
  });

  const ownersByMember = new Map<string, Set<Declaration>>();
  for (const type of subjects.flatMap(card => (card.symbol ? [card, ...foldedChildren(card)] : []))) {
    for (const { name } of type.members) {
      ownersByMember.set(name, (ownersByMember.get(name) ?? new Set()).add(cardFor(type)));
    }
  }
  const memberNames = new Set(ownersByMember.keys());
  const readUnnamedUses = async (card: Declaration): Promise<void> => {
    const { file } = card;
    const { source } = file;
    const known = new Set(relations.filter(({ from }) => from === card).map(({ to }) => to));
    const isKnown = ({ name }: MemberAccess) => [...ownersByMember.get(name)!].every(owner => owner === card || known.has(owner));
    const accesses = new Map<string, { access: MemberAccess; region: Region }>();
    for (const region of relationRegions(card)) {
      for (const access of findMemberAccesses(source.code, region.span, memberNames)) {
        const key = `${region.via}:${access.receiver ?? access.offset}.${access.name}`;
        if (!isKnown(access) && !accesses.has(key)) accesses.set(key, { access, region });
      }
    }
    await inParallel([...accesses.values()], async ({ access, region }) => {
      if (isKnown(access)) return;
      const target = await findDeclaration(file, access, `${file.path}@${access.offset}`);
      const owner = target && cardFor(target);
      if (owner && isSubject.has(owner)) {
        known.add(owner);
        relations.push({ from: card, to: owner, role: 'uses', via: region.via, position: source.positionAt(access.offset) });
      }
    });
  };
  await inParallel(subjects, readUnnamedUses);

  const subjectNames = new Set(subjects.flatMap(card => [
    ...(card.symbol ? [card.symbol.name] : card.members.map(member => member.name)),
    ...foldedChildren(card).map(child => child.symbol!.name),
  ]));
  const readNeighbors = new Set<Declaration>();
  const readNeighborRelations = async (neighbors: Iterable<Declaration>) => {
    const unread = [...new Set(neighbors)].filter(card => !isSubject.has(card) && !readNeighbors.has(card));
    for (const card of unread) readNeighbors.add(card);
    await inParallel(unread, card => readRelations(card, subjectNames));
  };
  await readNeighborRelations(relations.map(relation => relation.to));

  if (definitions.typeHierarchyGraph) {
    const extensible = subjects.filter(card => card.symbol
      && (isInterface(card) || /\b(?:open|abstract|sealed)\b/.test(card.file.source.code.slice(card.span.start, card.file.source.offsetAt(card.position)))));
    const subtypes = await inParallel(extensible, async card => {
      const graph = await ask(() => definitions.typeHierarchyGraph!(
        ctx.root,
        { revision: ctx.revision, path: card.file.path },
        card.position,
        card.file.source.text,
        ctx.signal,
      ), { item: null, supertypes: [], subtypes: [] });
      return Promise.all(graph.subtypes.map(subtype => locate([subtype])));
    });
    await readNeighborRelations(subtypes.flat().filter(card => card !== null).map(cardFor));
  }

  const orderRelations = () => relations.sort((a, b) =>
    a.from.id.localeCompare(b.from.id)
    || a.position.line - b.position.line
    || a.position.character - b.position.character
    || a.to.id.localeCompare(b.to.id));

  const neighborsOf = (candidates: ReadonlySet<Declaration>) => {
    const neighbors = new Map<Declaration, Set<Declaration>>();
    for (const { from, to } of relations) {
      for (const [card, other] of [[from, to], [to, from]]) {
        if (!candidates.has(card) || !isSubject.has(other)) continue;
        neighbors.set(card, (neighbors.get(card) ?? new Set()).add(other));
      }
    }
    return neighbors;
  };
  const contextCandidates = () => new Set(relations.flatMap(({ from, to, role }) => {
    const candidates: Declaration[] = [];
    if (isSubject.has(to)) candidates.push(from);
    if (isSubject.has(from) && (role === 'inherits' || (role === 'holds' && isCollaborator(to)))) candidates.push(to);
    return candidates;
  }).filter(card => !isSubject.has(card) && (!isTest(card) || subjects.every(isTest))));
  const connectSubjects = () => {
    const islands = new Islands(subjects);
    for (const { from, to } of relations) if (isSubject.has(from) && isSubject.has(to)) islands.join([from, to]);
    for (const card of subjects) if (card.parent) islands.join([card, cardFor(card.parent)]);
    return islands;
  };
  const chooseConnectors = (islands: Islands) => {
    const connectors = new Set<Declaration>();
    const waiting = neighborsOf(contextCandidates());
    while (waiting.size) {
      const [best, joined] = [...waiting]
        .map(([card, others]) => [card, islands.count(others)] as const)
        .reduce((a, b) => (b[1] > a[1] ? b : a));
      if (joined < 2) break;
      islands.join(waiting.get(best)!);
      connectors.add(best);
      waiting.delete(best);
    }
    return connectors;
  };

  orderRelations();
  let islands = connectSubjects();
  let connectors = chooseConnectors(islands);
  const production = subjects.filter(card => !isTest(card) && card.symbol);
  if (definitions.references && islands.count(production) > 1) {
    const byIsland = new Map<Declaration, Declaration[]>();
    for (const card of production) {
      const island = islands.of(card);
      byIsland.set(island, [...byIsland.get(island) ?? [], card]);
    }
    const degree = (card: Declaration) => relations.filter(relation => relation.to === card).length;
    const searched = [...byIsland.values()]
      .sort((a, b) => a.length - b.length)
      .slice(0, MAX_CONNECTOR_SEARCHES)
      .map(cards => cards.reduce((a, b) => (degree(b) > degree(a) ? b : a)));
    const deadline = AbortSignal.timeout(CONNECTOR_SEARCH_TIMEOUT_MS);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, deadline]) : deadline;
    const users = await inParallel(searched, async card => {
      const targets = await ask(() => definitions.references!(
        ctx.root,
        { revision: ctx.revision, path: card.file.path },
        card.position,
        card.file.source.text,
        signal,
      ), []);
      const perFile = targets.filter(target => isKotlinFile(target.path) && !isKotlinTestPath(target.path));
      return inParallel(perFile, target => locate([target]));
    });
    await readNeighborRelations(users.flat().filter(card => card !== null).map(cardFor));
    orderRelations();
    islands = connectSubjects();
    connectors = chooseConnectors(islands);
  }

  const collaboratorBudget = Math.max(6 - subjects.length, Math.min(10, Math.floor(subjects.length / 3)));
  const collaborators = [...neighborsOf(contextCandidates())]
    .filter(([card]) => !connectors.has(card))
    .map(([card, others]) => {
      const roles = relations
        .filter(({ from, to }) => (from === card && others.has(to)) || (to === card && others.has(from)))
        .map(relation => ROLE_STRENGTH.indexOf(relation.role));
      return { card, strength: Math.min(...roles), degree: others.size };
    })
    .filter(({ strength }) => strength <= 1)
    .sort((a, b) => Number(b.strength === 0) - Number(a.strength === 0) || b.degree - a.degree || a.strength - b.strength || a.card.name.localeCompare(b.card.name))
    .slice(0, collaboratorBudget)
    .map(({ card }) => card);

  const degree = new Map<Declaration, number>();
  for (const { from, to } of relations) {
    if (from === to) continue;
    degree.set(from, (degree.get(from) ?? 0) + 1);
    degree.set(to, (degree.get(to) ?? 0) + 1);
  }
  const ranked = subjects.length > MAX_CHANGED_CARDS
    ? [...subjects].sort((a, b) => Number(isTest(a)) - Number(isTest(b)) || (degree.get(b) ?? 0) - (degree.get(a) ?? 0))
    : subjects;
  const cards = new Set([...ranked.slice(0, MAX_CHANGED_CARDS), ...connectors, ...collaborators]);

  const shownContext = [...connectors, ...collaborators];
  const shownContextNames = new Set(shownContext.flatMap(card => (card.symbol ? [card.symbol.name] : card.members.map(member => member.name))));
  await inParallel(shownContext, card => readRelations(card, shownContextNames));
  orderRelations();

  const edges = new Map<string, ClassDiagramEdge>();
  const relationsByPair = new Map<string, Relation[]>();
  for (const relation of relations) {
    if (relation.from === relation.to || !cards.has(relation.from) || !cards.has(relation.to)) continue;
    const pair = `${relation.from.id}->${relation.to.id}`;
    relationsByPair.set(pair, [...relationsByPair.get(pair) ?? [], relation]);
  }
  for (const [pair, related] of relationsByPair) {
    const role = ROLE_STRENGTH.find(candidate => related.some(relation => relation.role === candidate))!;
    const strongest = related
      .filter(relation => relation.role === role)
      .sort((a, b) => a.position.line - b.position.line || a.position.character - b.position.character);
    const { from, to, position } = strongest[0];
    const isEnclosing = (outer: Declaration, inner: Declaration) => inner.parent !== null && cardFor(inner.parent) === outer;
    if (role !== 'inherits' && (isEnclosing(from, to) || isEnclosing(to, from))) continue;
    const kind = role === 'inherits'
      ? isInterface(to) && !isInterface(from) ? 'implements' : 'extends'
      : role;
    edges.set(pair, {
      id: `${pair}:${kind}`,
      from: from.id,
      to: to.id,
      kind,
      via: [...new Set(strongest.map(relation => relation.via).filter(Boolean))],
      ...position,
      changed: related.every(relation => touches(from.file.changes, relation.position.line, relation.position.line)),
    });
  }
  for (const card of cards) {
    const enclosing = card.parent && cardFor(card.parent);
    if (!enclosing || !cards.has(enclosing)) continue;
    if (edges.has(`${card.id}->${enclosing.id}`) || edges.has(`${enclosing.id}->${card.id}`)) continue;
    edges.set(`${enclosing.id}->${card.id}`, {
      id: `${enclosing.id}->${card.id}:nested`,
      from: enclosing.id,
      to: card.id,
      kind: 'nested',
      via: [],
      ...card.position,
      changed: touches(card.file.changes, card.position.line, card.position.line),
    });
  }

  return {
    kind: 'class',
    revision: ctx.revision,
    side: ctx.side,
    nodes: [...cards].map(card => ({
      id: card.id,
      name: card.name,
      stereotype: card.stereotype,
      packageName: card.file.packageName,
      path: card.file.path,
      line: card.position.line,
      character: card.position.character,
      status: card.status,
      isTest: isTest(card),
      members: describeMembers(card),
    })),
    edges: [...edges.values()],
    omittedTypes: ranked.slice(MAX_CHANGED_CARDS).map(card => card.name),
    unansweredLookups,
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
    if (result.length >= MAX_FILES) break;
  }
  return result;
}

export function normalizeDiagramRevision(rev: string): string {
  return requireRevision(rev);
}
