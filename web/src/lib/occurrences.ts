import type { Occurrence, SourcePosition, SourceRevision } from '../api';

const HIGHLIGHT_NAME = 'variable-occurrence';

export function sourceKey({ revision, path }: SourceRevision): string {
  return `${revision}:${path}`;
}

function rangeInLine(line: Element, start: number, end: number): Range | null {
  const range = document.createRange();
  const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let started = false;
  while (texts.nextNode()) {
    const text = texts.currentNode as Text;
    if (!started && start < offset + text.length) {
      range.setStart(text, start - offset);
      started = true;
    }
    if (started && end <= offset + text.length) {
      range.setEnd(text, end - offset);
      return range;
    }
    offset += text.length;
  }
  return null;
}

export function highlightOccurrences(source: SourceRevision, hovered: SourcePosition, occurrences: ReadonlyArray<Occurrence>) {
  const file = `[data-source="${CSS.escape(sourceKey(source))}"]`;
  const ranges = occurrences
    .filter(({ line, start }) => line !== hovered.line || start !== hovered.character)
    .flatMap(({ line, start, end }) => [...document.querySelectorAll(`${file}[data-line="${line}"]`)]
      .flatMap(element => rangeInLine(element, start, end) ?? []));
  // 要素のクラスで塗ると、差分の全行を描き直すか、描き直しのたびに印が消えるため、描画だけに重ねる。
  if (ranges.length) CSS.highlights?.set(HIGHLIGHT_NAME, new Highlight(...ranges));
  else clearOccurrences();
}

export function clearOccurrences() {
  CSS.highlights?.delete(HIGHLIGHT_NAME);
}
