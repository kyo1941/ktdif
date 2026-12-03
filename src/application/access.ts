export type ReferenceAccess = 'read' | 'write';

const identifierPattern = /^(`[^`]+`|[\p{L}_][\p{L}\p{N}_\p{M}]*)/u;
const declarationBeforePattern = /\b(?:val|var|fun|class|interface|object|enum|typealias|const|package|import)\s+$/;
const writableBeforePattern = /(?:^|[;{}]|->|\.\s*|\?\.\s*|!!\.\s*)$/;
const assignmentAfterPattern = /^\s*(?:=(?![=>])|[+\-*/%]=)/;
const prefixIncDecPattern = /(?:\+\+|--)\s*$/;
const postfixIncDecPattern = /^\s*(?:\+\+|--)/;

function stripLineStringsAndComments(line: string, limit = line.length): string {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < Math.min(limit, line.length); i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (!inSingle && !inDouble && ch === '/' && next === '/') break;
    if (!inSingle && ch === '"') {
      if (line[i - 1] !== '\\') inDouble = !inDouble;
      continue;
    }
    if (!inDouble && ch === "'") {
      if (line[i - 1] !== '\\') inSingle = !inSingle;
      continue;
    }
    if (!inSingle && !inDouble) out += ch;
  }
  return out;
}

function nearestEnclosingDelimiter(lines: string[], targetLine: number, targetChar: number): '(' | '{' | '[' | null {
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  const startLine = Math.max(0, targetLine - 30);

  for (let row = targetLine; row >= startLine; row--) {
    const raw = lines[row] ?? '';
    const cleaned = stripLineStringsAndComments(raw, row === targetLine ? targetChar : raw.length);
    for (let i = cleaned.length - 1; i >= 0; i--) {
      const ch = cleaned[i];
      if (ch === ')') parenDepth++;
      else if (ch === '(') {
        if (parenDepth === 0) return '(';
        parenDepth--;
      } else if (ch === '}') braceDepth++;
      else if (ch === '{') {
        if (braceDepth === 0) return '{';
        braceDepth--;
      } else if (ch === ']') bracketDepth++;
      else if (ch === '[') {
        if (bracketDepth === 0) return '[';
        bracketDepth--;
      }
    }
  }
  return null;
}

export function classifyReferenceAccess(lines: string[], lineIndex: number, character: number): ReferenceAccess {
  const line = lines[lineIndex];
  if (line === undefined || character < 0 || character >= line.length) return 'read';
  if (/^\s*import\s+/.test(line)) return 'read';

  const tokenMatch = identifierPattern.exec(line.slice(character));
  if (!tokenMatch) return 'read';
  const before = line.slice(0, character);
  const after = line.slice(character + tokenMatch[0].length);

  if (declarationBeforePattern.test(before)) return 'read';
  if (prefixIncDecPattern.test(before) || postfixIncDecPattern.test(after)) return 'write';

  if (/^\s*[+\-*/%]=/.test(after)) {
    return writableBeforePattern.test(before.trimEnd()) ? 'write' : 'read';
  }

  if (assignmentAfterPattern.test(after)) {
    if (!writableBeforePattern.test(before.trimEnd())) return 'read';
    // Treat `name = value` directly inside `(...)` as a named argument rather than a mutation,
    // unless it is qualified (e.g. `foo(obj.prop = 1)`).
    const qualified = /(?:\.|\?\.|!!\.)\s*$/.test(before);
    if (!qualified && nearestEnclosingDelimiter(lines, lineIndex, character) === '(') {
      return 'read';
    }
    return 'write';
  }

  return 'read';
}
