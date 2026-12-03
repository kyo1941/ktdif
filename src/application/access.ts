export type ReferenceAccess = 'read' | 'write';

const identifierPattern = /^(`[^`]+`|[\p{L}_][\p{L}\p{N}_\p{M}]*)/u;
const declarationBeforePattern = /\b(?:val|var|fun|class|interface|object|enum|typealias|const|package|import)\s+$/;
const writableBeforePattern = /(?:^|[;(,{}\)]|->|\belse|\.\s*|\?\.\s*|!!\.\s*)$/;
const assignmentAfterPattern = /^\s*(?:=(?![=>])|[+\-*/%]=)/;
const prefixIncDecPattern = /(?:\+\+|--)\s*$/;
const postfixIncDecPattern = /^\s*(?:\+\+|--)/;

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

  if (assignmentAfterPattern.test(after)) {
    return writableBeforePattern.test(before.trimEnd()) ? 'write' : 'read';
  }

  return 'read';
}
