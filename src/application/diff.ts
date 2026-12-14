export type ScopeSpan = {
  kind: string;
  name: string;
  startLine: number;
  endLine: number;
};

type Line = { number: number; text: string; kind: 'context' | 'addition' | 'deletion' };
type Row = { left: Line | null; right: Line | null };
type Hunk = { header: string; rows: Row[] };

const TYPE_MODIFIER_PATTERN =
  '(?:public|private|protected|internal|abstract|open|final|sealed|data|inner|value|enum|annotation|expect|actual|fun|external|static|export|default|declare|readonly|partial|pub)';
const KEEP_MODIFIERS = new Set(['sealed', 'data', 'enum', 'inner', 'value', 'abstract', 'annotation', 'fun']);
const COMPANION_DECL_RE = new RegExp(
  `^(?:${TYPE_MODIFIER_PATTERN}\\s+)*companion\\s+object(?:\\s+(\`[^\`]+\`|[\\p{L}_][\\p{L}\\p{N}_]*))?(?=$|[\\s:{(])`,
  'u',
);
const TYPE_DECL_RE = new RegExp(
  `^((?:${TYPE_MODIFIER_PATTERN}\\s+)*)(class|interface|object|struct|trait|protocol|actor)\\s+(\`[^\`]+\`|[\\p{L}_][\\p{L}\\p{N}_]*)(?=$|[\\s:<({;,])`,
  'u',
);
const LEADING_ANNOTATION_RE = /^@[\p{L}_][\p{L}\p{N}_.]*(?:\([^)]*\))?\s*/u;
const HEADER_CONTINUATION_RE = /^(?:[{:,)>]|where\b|extends\b|implements\b|(?:(?:public|private|protected|internal)\s+)?constructor\b)/;

function stripLeadingAnnotations(text: string): string {
  let current = text;
  while (current.startsWith('@')) {
    const match = LEADING_ANNOTATION_RE.exec(current);
    if (!match) break;
    current = current.slice(match[0].length);
  }
  return current;
}

function matchTypeDeclaration(trimmed: string): { kind: string; name: string } | null {
  const withoutAnnotations = stripLeadingAnnotations(trimmed);
  const companion = COMPANION_DECL_RE.exec(withoutAnnotations);
  if (companion) {
    return { kind: 'companion object', name: companion[1] ?? '' };
  }
  const match = TYPE_DECL_RE.exec(withoutAnnotations);
  if (!match) return null;
  const modifiers = match[1]
    .trim()
    .split(/\s+/)
    .filter(mod => KEEP_MODIFIERS.has(mod));
  const kind = modifiers.length ? `${modifiers.join(' ')} ${match[2]}` : match[2];
  return { kind, name: match[3] };
}

function stripStringsAndComments(
  line: string,
  state: { blockCommentDepth: number; inTripleQuote: boolean },
): string {
  const out: string[] = [];
  let i = 0;
  let inQuote: '"' | "'" | null = null;

  while (i < line.length) {
    const ch = line[i];
    const next = line[i + 1];

    if (state.blockCommentDepth > 0) {
      if (ch === '/' && next === '*') {
        state.blockCommentDepth++;
        out.push(' ', ' ');
        i += 2;
      } else if (ch === '*' && next === '/') {
        state.blockCommentDepth--;
        out.push(' ', ' ');
        i += 2;
      } else {
        out.push(' ');
        i++;
      }
      continue;
    }

    if (state.inTripleQuote) {
      if (ch === '"' && next === '"' && line[i + 2] === '"') {
        state.inTripleQuote = false;
        out.push(' ', ' ', ' ');
        i += 3;
      } else {
        out.push(' ');
        i++;
      }
      continue;
    }

    if (inQuote) {
      if (ch === '\\' && i + 1 < line.length) {
        out.push(' ', ' ');
        i += 2;
      } else if (ch === inQuote) {
        inQuote = null;
        out.push(' ');
        i++;
      } else {
        out.push(' ');
        i++;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      while (i < line.length) {
        out.push(' ');
        i++;
      }
      break;
    }
    if (ch === '/' && next === '*') {
      state.blockCommentDepth++;
      out.push(' ', ' ');
      i += 2;
      continue;
    }
    if (ch === '"' && next === '"' && line[i + 2] === '"') {
      state.inTripleQuote = true;
      out.push(' ', ' ', ' ');
      i += 3;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      out.push(' ');
      i++;
      continue;
    }

    out.push(ch);
    i++;
  }

  return out.join('');
}

export function extractTypeScopes(text: string): ScopeSpan[] {
  const lines = textLines(text);
  if (!lines.length) return [];

  const lexState = { blockCommentDepth: 0, inTripleQuote: false };
  const openScopes: Array<{ kind: string; name: string; startLine: number; openBraceDepth: number }> = [];
  const spans: ScopeSpan[] = [];
  let braceDepth = 0;
  let pending: {
    kind: string;
    name: string;
    startLine: number;
    baseBraceDepth: number;
    parenDepth: number;
    continued: boolean;
  } | null = null;

  for (let index = 0; index < lines.length; index++) {
    const lineNo = index + 1;
    const code = stripStringsAndComments(lines[index], lexState);
    const trimmed = code.trim();

    if (trimmed) {
      const decl = !pending || pending.parenDepth === 0 ? matchTypeDeclaration(trimmed) : null;
      if (decl) {
        pending = {
          kind: decl.kind,
          name: decl.name,
          startLine: lineNo,
          baseBraceDepth: braceDepth,
          parenDepth: 0,
          continued: false,
        };
      } else if (pending && pending.parenDepth === 0) {
        const isConstructorAnnotation = trimmed.startsWith('@') && /\bconstructor\b/.test(trimmed);
        if (!pending.continued && !HEADER_CONTINUATION_RE.test(trimmed) && !isConstructorAnnotation) {
          pending = null;
        }
      }
    }

    for (let i = 0; i < code.length; i++) {
      const ch = code[i];
      if (ch === '(') {
        if (pending) pending.parenDepth++;
      } else if (ch === ')') {
        if (pending && pending.parenDepth > 0) pending.parenDepth--;
      } else if (ch === ';') {
        if (pending && pending.parenDepth === 0) pending = null;
      } else if (ch === '{') {
        braceDepth++;
        if (pending && pending.parenDepth === 0 && braceDepth === pending.baseBraceDepth + 1) {
          openScopes.push({
            kind: pending.kind,
            name: pending.name,
            startLine: pending.startLine,
            openBraceDepth: braceDepth,
          });
          pending = null;
        }
      } else if (ch === '}') {
        if (pending && pending.parenDepth === 0 && braceDepth === pending.baseBraceDepth) {
          pending = null;
        }
        while (openScopes.length > 0 && openScopes[openScopes.length - 1].openBraceDepth === braceDepth) {
          const closed = openScopes.pop()!;
          spans.push({
            kind: closed.kind,
            name: closed.name,
            startLine: closed.startLine,
            endLine: lineNo,
          });
        }
        braceDepth = Math.max(0, braceDepth - 1);
      }
    }

    if (pending && trimmed) {
      pending.continued = /(?:[:,(<]|\b(?:where|extends|implements))$/.test(trimmed);
    }
  }

  while (openScopes.length > 0) {
    const unclosed = openScopes.pop()!;
    spans.push({
      kind: unclosed.kind,
      name: unclosed.name,
      startLine: unclosed.startLine,
      endLine: lines.length,
    });
  }

  spans.sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
  return spans;
}

export function textLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

export function oneSided(text: string, side: 'left' | 'right'): Hunk[] {
  const rows = textLines(text).map((line, index) => {
    const value: Line = { number: index + 1, text: line, kind: side === 'left' ? 'deletion' : 'addition' };
    return { left: side === 'left' ? value : null, right: side === 'right' ? value : null };
  });
  return rows.length ? [{ header: '', rows }] : [];
}

export function parseHunks(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let current: Hunk | undefined;
  let leftNumber = 0;
  let rightNumber = 0;
  let removed: Line[] = [];
  let added: Line[] = [];
  function flushChanges() {
    if (!current) return;
    for (let index = 0; index < Math.max(removed.length, added.length); index++) {
      current.rows.push({ left: removed[index] ?? null, right: added[index] ?? null });
    }
    removed = [];
    added = [];
  }
  for (const line of textLines(patch)) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      flushChanges();
      leftNumber = Number(header[1]);
      rightNumber = Number(header[2]);
      current = { header: line, rows: [] };
      hunks.push(current);
    } else if (current && line.startsWith('-')) {
      removed.push({ number: leftNumber++, text: line.slice(1), kind: 'deletion' });
    } else if (current && line.startsWith('+')) {
      added.push({ number: rightNumber++, text: line.slice(1), kind: 'addition' });
    } else if (current && line.startsWith(' ')) {
      flushChanges();
      current.rows.push({
        left: { number: leftNumber++, text: line.slice(1), kind: 'context' },
        right: { number: rightNumber++, text: line.slice(1), kind: 'context' },
      });
    }
  }
  flushChanges();
  return hunks;
}

export function decodeText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}
