import type { Position } from './review.ts';
import type { LspDocumentSymbol } from './service.ts';

export type Span = { start: number; end: number };

export type TypeHeader = {
  constructorParameters: Span | null;
  supertypes: Span | null;
  bodyStart: number;
};

export type MemberAccess = { name: string; receiver: string | null; offset: number };

export type Mention = {
  chain: Array<{ name: string; offset: number }>;
};

const IDENTIFIER = /`[^`\n]+`|[\p{L}_][\p{L}\p{N}_]*/gu;
const OPENERS = '([{';
const CLOSERS = ')]}';

function maskKotlin(text: string): string {
  const out = [...Array(text.length).keys()].map(i => text[i]);
  const blank = (from: number, to: number) => {
    for (let i = from; i < Math.min(to, text.length); i++) {
      if (text[i] !== '\n' && text[i] !== '\r') out[i] = ' ';
    }
  };

  const readCode = (from: number, untilBrace: boolean): number => {
    let i = from;
    let depth = 0;
    while (i < text.length) {
      const ch = text[i];
      if (text.startsWith('//', i)) {
        const newline = text.indexOf('\n', i);
        const end = newline < 0 ? text.length : newline;
        blank(i, end);
        i = end;
      } else if (text.startsWith('/*', i)) {
        let level = 1;
        let end = i + 2;
        while (end < text.length && level > 0) {
          if (text.startsWith('/*', end)) {
            level++;
            end += 2;
          } else if (text.startsWith('*/', end)) {
            level--;
            end += 2;
          } else end++;
        }
        blank(i, end);
        i = end;
      } else if (ch === '`') {
        const close = text.indexOf('`', i + 1);
        i = close < 0 ? text.length : close + 1;
      } else if (ch === '"') {
        i = readString(i);
      } else if (ch === "'") {
        const literal = /^'(?:\\u[0-9a-fA-F]{4}|\\.|[^'\\\n])'/u.exec(text.slice(i, i + 10));
        const end = i + (literal ? literal[0].length : 1);
        blank(i, end);
        i = end;
      } else {
        if (ch === '{') depth++;
        else if (ch === '}') {
          if (untilBrace && depth === 0) return i;
          depth--;
        }
        i++;
      }
    }
    return i;
  };

  const readString = (from: number): number => {
    const quote = text.startsWith('"""', from) ? '"""' : '"';
    let i = from + quote.length;
    blank(from, i);
    while (i < text.length) {
      if (text.startsWith('${', i)) {
        blank(i, i + 2);
        const close = readCode(i + 2, true);
        blank(close, close + 1);
        i = close + 1;
      } else if (quote === '"' && text[i] === '\\') {
        blank(i, i + 2);
        i += 2;
      } else if (text.startsWith(quote, i)) {
        let end = i + quote.length;
        while (quote === '"""' && text[end] === '"') end++;
        blank(i, end);
        return end;
      } else if (quote === '"' && text[i] === '\n') {
        return i;
      } else {
        blank(i, i + 1);
        i++;
      }
    }
    return i;
  };

  readCode(0, false);
  return out.join('');
}

export class KotlinSource {
  readonly text: string;
  readonly code: string;
  private readonly lineStarts: number[];

  constructor(text: string) {
    this.text = text;
    this.code = maskKotlin(text);
    this.lineStarts = [0];
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '\n') this.lineStarts.push(i + 1);
    }
  }

  offsetAt(position: Position): number {
    const start = this.lineStarts[position.line] ?? this.text.length;
    return Math.min(this.text.length, start + position.character);
  }

  positionAt(offset: number): Position {
    let low = 0;
    let high = this.lineStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.lineStarts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return { line: low, character: offset - this.lineStarts[low] };
  }

  get packageName(): string {
    return /^[ \t]*package[ \t]+([\p{L}\p{N}_.`]+)/mu.exec(this.code)?.[1] ?? '';
  }

  get imports(): Map<string, string> {
    const imports = new Map<string, string>();
    for (const match of this.code.matchAll(/^[ \t]*import[ \t]+([\p{L}\p{N}_.`]+)(?:[ \t]+as[ \t]+([\p{L}\p{N}_`]+))?[ \t]*;?[ \t]*\r?$/gmu)) {
      const qualified = match[1];
      if (qualified.endsWith('.')) continue;
      imports.set(match[2] ?? qualified.slice(qualified.lastIndexOf('.') + 1), qualified);
    }
    return imports;
  }

  get wildcardImports(): Set<string> {
    return new Set([...this.code.matchAll(/^[ \t]*import[ \t]+([\p{L}\p{N}_.`]+)\.\*/gmu)].map(match => match[1]));
  }
}

function closingBracket(code: string, open: number, limit: number): number {
  let depth = 0;
  for (let i = open; i < limit; i++) {
    if (OPENERS.includes(code[i])) depth++;
    else if (CLOSERS.includes(code[i]) && --depth === 0) return i;
  }
  return limit;
}

function closingAngle(code: string, open: number, limit: number): number {
  let depth = 0;
  for (let i = open; i < limit; i++) {
    if (code[i] === '<') depth++;
    else if (code[i] === '>' && code[i - 1] !== '-' && --depth === 0) return i;
  }
  return limit;
}

export function readTypeHeader(code: string, nameEnd: number, limit: number): TypeHeader {
  let constructorParameters: Span | null = null;
  let supertypesStart = -1;
  let supertypesEnd = -1;
  let i = nameEnd;
  for (; i < limit; i++) {
    const ch = code[i];
    if (ch === '{') break;
    if (ch === '(') {
      const close = closingBracket(code, i, limit);
      if (supertypesStart < 0) constructorParameters = { start: i + 1, end: close };
      i = close;
    } else if (ch === '<') {
      i = closingAngle(code, i, limit);
    } else if (ch === ':' && supertypesStart < 0 && supertypesEnd < 0) {
      supertypesStart = i + 1;
    } else if (supertypesEnd < 0 && /^\swhere\s/.test(code.slice(i, i + 7))) {
      supertypesEnd = i;
    }
  }
  return {
    constructorParameters,
    supertypes: supertypesStart < 0 ? null : { start: supertypesStart, end: supertypesEnd < 0 ? i : supertypesEnd },
    bodyStart: i,
  };
}

export function functionBodyStart(code: string, nameEnd: number, limit: number): number {
  for (let i = nameEnd; i < limit; i++) {
    const ch = code[i];
    if (ch === '(' || ch === '[') i = closingBracket(code, i, limit);
    else if (ch === '{' || ch === '=') return i;
  }
  return limit;
}

export function propertyBodyStart(code: string, nameEnd: number, limit: number): number {
  const accessor = /\{|\b[gs]et\s*\(/g;
  accessor.lastIndex = nameEnd;
  const match = accessor.exec(code);
  return match && match.index < limit ? match.index : limit;
}

export function splitTopLevel(code: string, span: Span): Span[] {
  const parts: Span[] = [];
  let depth = 0;
  let start = span.start;
  for (let i = span.start; i < span.end; i++) {
    const ch = code[i];
    if (OPENERS.includes(ch) || ch === '<') depth++;
    else if (CLOSERS.includes(ch) || (ch === '>' && code[i - 1] !== '-')) depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push({ start, end: i });
      start = i + 1;
    }
  }
  if (code.slice(start, span.end).trim()) parts.push({ start, end: span.end });
  return parts;
}

export function supertypeNameSpans(code: string, span: Span): Span[] {
  return splitTopLevel(code, span).map(part => {
    const argument = /[<(]|\s+by\s/.exec(code.slice(part.start, part.end));
    return { start: part.start, end: argument ? part.start + argument.index : part.end };
  });
}

const startsUpperCase = (name: string) => /^\p{Lu}/u.test(name);

export function findMentions(code: string, span: Span, lowerCaseNames: ReadonlySet<string>): Mention[] {
  const mentions: Mention[] = [];
  let previous: { mention: Mention | null; end: number } | null = null;
  IDENTIFIER.lastIndex = span.start;
  for (let match = IDENTIFIER.exec(code); match && match.index < span.end; match = IDENTIFIER.exec(code)) {
    const name = match[0];
    const offset = match.index;
    const before = code.slice(Math.max(0, offset - 80), offset).trimEnd();
    const isAnnotation = before.endsWith('@') || /@(?:file|get|set|field|param|property|receiver|delegate|setparam):$/.test(before);
    let mention: Mention | null = null;
    if (!isAnnotation && startsUpperCase(name)) {
      const qualifies: boolean = Boolean(previous?.mention) && /^\s*\.\s*$/.test(code.slice(previous!.end, offset));
      if (qualifies) {
        mention = previous!.mention!;
        mention.chain.push({ name, offset });
      } else {
        mention = { chain: [{ name, offset }] };
        mentions.push(mention);
      }
    } else if (!isAnnotation && lowerCaseNames.has(name)) {
      mentions.push({ chain: [{ name, offset }] });
    }
    previous = { mention, end: offset + name.length };
  }
  return mentions;
}

export function findMemberAccesses(code: string, span: Span, names: ReadonlySet<string>): MemberAccess[] {
  const accesses: MemberAccess[] = [];
  IDENTIFIER.lastIndex = span.start;
  for (let match = IDENTIFIER.exec(code); match && match.index < span.end; match = IDENTIFIER.exec(code)) {
    if (!names.has(match[0])) continue;
    const access = /([\p{L}\p{N}_`]*)\s*(?:!!)?\s*(?:\?\.|\.|::)\s*$/u.exec(code.slice(Math.max(span.start, match.index - 80), match.index));
    if (!access || startsUpperCase(access[1])) continue;
    const isNamed = access[1] !== '' && access[1] !== 'it';
    accesses.push({ name: match[0], receiver: isNamed ? access[1] : null, offset: match.index });
  }
  return accesses;
}

export const SymbolKind = {
  class: 5,
  method: 6,
  property: 7,
  field: 8,
  constructor: 9,
  enum: 10,
  interface: 11,
  function: 12,
  variable: 13,
  constant: 14,
  object: 19,
  enumEntry: 22,
  struct: 23,
} as const;

function declarationEnd(code: string, from: number, limit: number): number {
  for (let i = from; i < limit; i++) {
    if (OPENERS.includes(code[i])) {
      i = closingBracket(code, i, limit);
    } else if (CLOSERS.includes(code[i]) || code[i] === ';') {
      return i;
    } else if (code[i] === '\n') {
      const continuesBefore = /(?:[:,=.(<&|+*/-]|->|\belse)\s*$/.test(code.slice(Math.max(from, i - 40), i));
      const continuesAfter = /^\s*(?:[:{.=,]|\?[.:]|&&|\|\||(?:where|constructor|else|get|set)\b)/.test(code.slice(i, i + 200));
      if (!continuesBefore && !continuesAfter) return i;
    }
  }
  return limit;
}

function annotationsStart(code: string, from: number, declarationStart: number): number {
  const annotation = /\s*@(?:[\p{L}]+:)?[\p{L}_][\p{L}\p{N}_.]*/uy;
  let start = declarationStart;
  let cursor = from;
  while (cursor < declarationStart) {
    annotation.lastIndex = cursor;
    const match = annotation.exec(code);
    if (match) {
      start = Math.min(start, match.index + match[0].indexOf('@'));
      cursor = annotation.lastIndex;
      if (code[cursor] === '(') cursor = closingBracket(code, cursor, declarationStart) + 1;
    } else {
      if (code.slice(cursor, declarationStart).trim()) start = declarationStart;
      const next = code.indexOf('@', cursor + 1);
      cursor = OPENERS.includes(code[cursor])
        ? closingBracket(code, cursor, declarationStart) + 1
        : next < 0 ? declarationStart : Math.min(next, ...[...OPENERS].map(opener => code.indexOf(opener, cursor + 1)).filter(at => at >= 0));
    }
  }
  return start;
}

export function outlineSymbols(source: KotlinSource, span: Span = { start: 0, end: source.code.length }): LspDocumentSymbol[] {
  const { code } = source;
  const symbols: LspDocumentSymbol[] = [];
  const keyword = /[([{]|(?<![\p{L}\p{N}_:.])(?:class|interface|object|fun|val|var)(?![\p{L}\p{N}_])/gu;
  const symbolAt = (kind: number, name: string, nameStart: number, range: Span, children: LspDocumentSymbol[] = []): LspDocumentSymbol => ({
    name,
    kind,
    range: { start: source.positionAt(range.start), end: source.positionAt(range.end) },
    selectionRange: { start: source.positionAt(nameStart), end: source.positionAt(nameStart + name.length) },
    children,
  });
  keyword.lastIndex = span.start;
  let previousEnd = span.start;
  for (let match = keyword.exec(code); match && match.index < span.end; match = keyword.exec(code)) {
    if (OPENERS.includes(match[0])) {
      keyword.lastIndex = closingBracket(code, match.index, span.end) + 1;
      continue;
    }
    const after = match.index + match[0].length;
    if (match[0] === 'fun' && /^\s+interface\b/.test(code.slice(after, after + 40))) continue;
    const pattern = match[0] === 'fun'
      ? /\s*(?:<[^()]*?>\s*)?(?:[^()=:{}\n]+\.)?(`[^`\n]+`|[\p{L}_][\p{L}\p{N}_]*)\s*(?=\()/uy
      : match[0] === 'val' || match[0] === 'var'
        ? /\s*(?:<[^()]*?>\s*)?(?:[^()=:{}\n]+\.)?(`[^`\n]+`|[\p{L}_][\p{L}\p{N}_]*)/uy
        : /\s+(`[^`\n]+`|[\p{L}_][\p{L}\p{N}_]*)/uy;
    pattern.lastIndex = after;
    const named = pattern.exec(code);
    const lineStart = code.lastIndexOf('\n', match.index) + 1;
    const modifiers = code.slice(Math.max(lineStart, span.start), match.index);
    const isCompanion = match[0] === 'object' && /\bcompanion\s*$/.test(modifiers);
    if (!named && !isCompanion) continue;
    const name = named?.[1] ?? 'Companion';
    const nameStart = named ? named.index + named[0].trimEnd().length - name.length : match.index;
    const nameEnd = named ? nameStart + name.length : after;
    const end = declarationEnd(code, nameEnd, span.end);
    const range = { start: annotationsStart(code, previousEnd, Math.max(lineStart, span.start)), end };

    if (match[0] === 'fun') {
      symbols.push(symbolAt(SymbolKind.function, name, nameStart, range));
    } else if (match[0] === 'val' || match[0] === 'var') {
      symbols.push(symbolAt(SymbolKind.property, name, nameStart, range));
    } else {
      const header = readTypeHeader(code, nameEnd, end);
      const children: LspDocumentSymbol[] = [];
      for (const parameter of header.constructorParameters ? splitTopLevel(code, header.constructorParameters) : []) {
        const property = /\b(?:val|var)\s+(`[^`\n]+`|[\p{L}_][\p{L}\p{N}_]*)/u.exec(code.slice(parameter.start, parameter.end));
        if (property) {
          const start = parameter.start + property.index + property[0].length - property[1].length;
          children.push(symbolAt(SymbolKind.variable, property[1], start, parameter));
        }
      }
      const isEnum = /\benum\s*$/.test(modifiers);
      if (header.bodyStart < end) {
        const body = { start: header.bodyStart + 1, end: closingBracket(code, header.bodyStart, end) };
        if (isEnum) {
          const semicolon = code.slice(body.start, body.end).indexOf(';');
          const entries = { start: body.start, end: semicolon < 0 ? body.end : body.start + semicolon };
          for (const entry of splitTopLevel(code, entries)) {
            const entryName = /^\s*(`[^`\n]+`|[\p{L}_][\p{L}\p{N}_]*)/u.exec(code.slice(entry.start, entry.end));
            if (!entryName) continue;
            const start = entry.start + entryName[0].length - entryName[1].length;
            children.push(symbolAt(SymbolKind.enumEntry, entryName[1], start, { start, end: entry.end }));
          }
          if (semicolon >= 0) body.start += semicolon + 1;
          else body.start = body.end;
        }
        children.push(...outlineSymbols(source, body));
      }
      const kind = match[0] === 'interface'
        ? SymbolKind.interface
        : match[0] === 'object'
          ? SymbolKind.object
          : isEnum ? SymbolKind.enum : SymbolKind.class;
      symbols.push(symbolAt(kind, name, nameStart, range, children));
    }
    previousEnd = end;
    keyword.lastIndex = Math.max(end, after);
  }
  return symbols;
}
