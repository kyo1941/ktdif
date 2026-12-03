const keywords = new Set(
  'as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while import actual abstract annotation companion const data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec value vararg where'.split(' '),
);

const tokens = /\/\/.*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]+`|@[A-Za-z_][\w.]*|\b0[xXbB][\da-fA-F_]+\b|\b\d[\d_]*(?:\.[\d_]+)?[fFdDlLuU]?\b|[\p{L}_][\p{L}\p{N}_\p{M}]*/gu;

export const kotlinPath = path => /\.kts?$/.test(path ?? '');
export const shortSha = sha => (sha ? sha.slice(0, 8) : '');

export function diffstatPips(additions, deletions) {
  const add = additions ?? 0;
  const del = deletions ?? 0;
  const total = add + del;
  if (!total) return ['neutral', 'neutral', 'neutral', 'neutral', 'neutral'];
  const filled = Math.min(5, total);
  let addCount = add ? Math.round((add / total) * filled) : 0;
  let delCount = del ? filled - addCount : 0;
  if (add > 0 && addCount === 0) {
    addCount = 1;
    delCount = Math.max(0, filled - 1);
  }
  if (del > 0 && delCount === 0) {
    delCount = 1;
    addCount = Math.max(0, filled - 1);
  }
  const pips = [];
  for (let i = 0; i < addCount; i++) pips.push('add');
  for (let i = 0; i < delCount; i++) pips.push('del');
  while (pips.length < 5) pips.push('neutral');
  return pips;
}

export function inlineDiffRanges(beforeText, afterText) {
  if (!beforeText || !afterText || beforeText === afterText) return null;
  let start = 0;
  const minLength = Math.min(beforeText.length, afterText.length);
  while (start < minLength && beforeText[start] === afterText[start]) start++;
  let endBefore = beforeText.length;
  let endAfter = afterText.length;
  while (endBefore > start && endAfter > start && beforeText[endBefore - 1] === afterText[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  if (start === 0 && endBefore === beforeText.length && endAfter === afterText.length) return null;
  return {
    left: endBefore > start ? [start, endBefore] : null,
    right: endAfter > start ? [start, endAfter] : null,
  };
}

export function buildFileTree(files) {
  const root = { name: '', path: '', dirs: new Map(), files: [] };
  files.forEach((file, index) => {
    const fullPath = file.after ?? file.before ?? '';
    const parts = fullPath.split('/');
    const fileName = parts.pop() ?? fullPath;
    let current = root;
    let acc = '';
    for (const part of parts) {
      acc = acc ? acc + '/' + part : part;
      let child = current.dirs.get(part);
      if (!child) {
        child = { name: part, path: acc, dirs: new Map(), files: [] };
        current.dirs.set(part, child);
      }
      current = child;
    }
    current.files.push({ ...file, index, path: fullPath, name: fileName });
  });

  function compact(node) {
    const dirs = [...node.dirs.values()]
      .map(child => {
        let current = child;
        let label = child.name;
        while (current.dirs.size === 1 && current.files.length === 0) {
          const only = [...current.dirs.values()][0];
          label += '/' + only.name;
          current = only;
        }
        return { kind: 'dir', name: label, path: current.path, children: compact(current) };
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const fileNodes = node.files
      .map(file => ({ kind: 'file', ...file }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    return [...dirs, ...fileNodes];
  }

  return compact(root);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function renderDiffstat(additions, deletions, showPips = true) {
  const wrap = document.createDocumentFragment();
  if (additions === null && deletions === null) {
    wrap.append(el('span', 'commit-meta', 'BIN'));
    return wrap;
  }
  const add = additions ?? 0;
  const del = deletions ?? 0;
  wrap.append(el('span', 'stat-add', '+' + add), el('span', 'stat-del', '-' + del));
  if (showPips) {
    const pips = el('span', 'stat-pips');
    pips.setAttribute('aria-hidden', 'true');
    for (const kind of diffstatPips(add, del)) {
      pips.append(el('span', 'stat-pip' + (kind === 'neutral' ? '' : ' ' + kind)));
    }
    wrap.append(pips);
  }
  return wrap;
}

function appendSegment(parent, text, start, range, markClass) {
  if (!text) return;
  if (!range) {
    parent.append(text);
    return;
  }
  const [from, to] = range;
  const end = start + text.length;
  if (end <= from || start >= to) {
    parent.append(text);
    return;
  }
  const localStart = Math.max(0, from - start);
  const localEnd = Math.min(text.length, to - start);
  if (localStart > 0) parent.append(text.slice(0, localStart));
  parent.append(el('mark', markClass, text.slice(localStart, localEnd)));
  if (localEnd < text.length) parent.append(text.slice(localEnd));
}

export function renderCodeSource(lineText, source, lineNumber, { range = null, markClass = '', side = '', onSymbolClick } = {}) {
  const code = el('code', 'line-code');
  if (!kotlinPath(source?.path)) {
    appendSegment(code, lineText, 0, range, markClass);
    return code;
  }
  let offset = 0;
  for (const match of lineText.matchAll(tokens)) {
    const token = match[0];
    const index = match.index;
    appendSegment(code, lineText.slice(offset, index), offset, range, markClass);
    let node;
    if (token.startsWith('//')) {
      node = el('span', 'tok-comment');
    } else if (token.startsWith('"') || token.startsWith("'")) {
      node = el('span', 'tok-literal');
    } else if (token.startsWith('@')) {
      node = el('span', 'tok-annotation');
    } else if (/^\d/.test(token)) {
      node = el('span', 'tok-number');
    } else if (keywords.has(token)) {
      node = el('span', 'tok-keyword');
    } else {
      const isType = /^[A-Z]/.test(token);
      const position = { line: lineNumber - 1, character: index };
      node = el('span', isType ? 'symbol tok-type' : 'symbol');
      node.setAttribute('role', 'link');
      node.tabIndex = 0;
      node.title = '定義を開く (' + token + ')';
      node.onclick = event => {
        event.stopPropagation();
        if (!window.getSelection()?.toString() && onSymbolClick) {
          onSymbolClick(source, position, { side, symbol: token });
        }
      };
      node.onkeydown = event => {
        if (event.key === 'Enter' && onSymbolClick) {
          event.preventDefault();
          onSymbolClick(source, position, { side, symbol: token });
        }
      };
    }
    appendSegment(node, token, index, range, markClass);
    code.append(node);
    offset = index + token.length;
  }
  appendSegment(code, lineText.slice(offset), offset, range, markClass);
  return code;
}

function splitLine(line, source, sideClass, range, onSymbolClick) {
  const kind = line?.kind ?? 'blank';
  const row = el('div', ['code-line', sideClass, kind].filter(Boolean).join(' '));
  if (!line) return row;
  const sign = kind === 'addition' ? '+' : kind === 'deletion' ? '−' : '';
  const markClass = kind === 'addition' ? 'word-add' : kind === 'deletion' ? 'word-del' : '';
  const sideLabel = sideClass === 'right-side' ? 'after' : 'before';
  row.append(
    el('span', 'line-num', String(line.number)),
    el('span', 'line-sign', sign),
    renderCodeSource(line.text, source, line.number, { range, markClass, side: sideLabel, onSymbolClick }),
  );
  return row;
}

function unifiedLine(leftNum, rightNum, line, source, sideLabel, range, onSymbolClick) {
  const kind = line.kind;
  const row = el('div', 'code-line ' + kind);
  const sign = kind === 'addition' ? '+' : kind === 'deletion' ? '−' : '';
  const markClass = kind === 'addition' ? 'word-add' : kind === 'deletion' ? 'word-del' : '';
  row.append(
    el('span', 'line-num', leftNum === null ? '' : String(leftNum)),
    el('span', 'line-num', rightNum === null ? '' : String(rightNum)),
    el('span', 'line-sign', sign),
    renderCodeSource(line.text, source, line.number, { range, markClass, side: sideLabel, onSymbolClick }),
  );
  return row;
}

export function renderDiffContent(data, layout, onSymbolClick) {
  const { left, right, binary, hunks } = data;
  if (binary) return el('div', 'file-card-state', 'バイナリファイルのため差分を表示できません。');
  if (!hunks.length) return el('div', 'file-card-state', '本文の差分はありません（リネームまたは権限のみの変更）。');

  const fragment = document.createDocumentFragment();

  if (layout === 'split') {
    const versions = el('div', 'diff-versions-bar');
    const leftCell = el('div', 'diff-version-cell');
    leftCell.append(el('strong', '', '変更前'), left ? el('code', '', shortSha(left.revision)) : el('span', '', 'なし'));
    const rightCell = el('div', 'diff-version-cell');
    rightCell.append(el('strong', '', '変更後'), right ? el('code', '', shortSha(right.revision)) : el('span', '', 'なし'));
    versions.append(leftCell, rightCell);
    fragment.append(versions);

    const grid = el('div', 'diff-grid');
    for (const hunk of hunks) {
      if (hunk.header) grid.append(el('div', 'hunk-row', hunk.header));
      for (const row of hunk.rows) {
        const inline = row.left?.kind === 'deletion' && row.right?.kind === 'addition'
          ? inlineDiffRanges(row.left.text, row.right.text)
          : null;
        grid.append(
          splitLine(row.left, left, '', inline?.left ?? null, onSymbolClick),
          splitLine(row.right, right, 'right-side', inline?.right ?? null, onSymbolClick),
        );
      }
    }
    fragment.append(grid);
    return fragment;
  }

  const unified = el('div', 'diff-unified');
  for (const hunk of hunks) {
    if (hunk.header) unified.append(el('div', 'hunk-row', hunk.header));
    let removed = [];
    let added = [];
    const flush = () => {
      for (let i = 0; i < removed.length; i++) {
        const paired = removed.length === added.length ? inlineDiffRanges(removed[i].text, added[i].text) : null;
        unified.append(unifiedLine(removed[i].number, null, removed[i], left, 'before', paired?.left ?? null, onSymbolClick));
      }
      for (let i = 0; i < added.length; i++) {
        const paired = removed.length === added.length ? inlineDiffRanges(removed[i].text, added[i].text) : null;
        unified.append(unifiedLine(null, added[i].number, added[i], right, 'after', paired?.right ?? null, onSymbolClick));
      }
      removed = [];
      added = [];
    };
    for (const row of hunk.rows) {
      if (row.left?.kind === 'context' && row.right?.kind === 'context') {
        flush();
        unified.append(unifiedLine(row.left.number, row.right.number, row.right, right, 'after', null, onSymbolClick));
      } else {
        if (row.left) removed.push(row.left);
        if (row.right) added.push(row.right);
      }
    }
    flush();
  }
  fragment.append(unified);
  return fragment;
}
