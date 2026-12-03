type Line = { number: number; text: string; kind: 'context' | 'addition' | 'deletion' };
type Row = { left: Line | null; right: Line | null };
type Hunk = { header: string; rows: Row[] };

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
