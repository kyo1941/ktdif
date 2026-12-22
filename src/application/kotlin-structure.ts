import type { Position } from './review.ts';

export type Span = { start: number; end: number };

export type TypeHeader = {
  constructorParameters: Span | null;
  supertypes: Span | null;
  bodyStart: number;
};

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
