import { installRepositoryPicker, recentRepositories, rememberRepository } from './repository-picker.js';
import { installReviewDividers } from './resize.js';

const byId = id => document.getElementById(id);
const dom = Object.fromEntries([
  'repo-name', 'ref-filter', 'history', 'load-more',
  'file-count', 'changes', 'empty', 'view', 'commit-sha', 'commit-title', 'file-title',
  'go-back', 'location', 'versions', 'code-view', 'hint', 'status', 'candidates', 'candidate-list',
].map(id => [id, byId(id)]));

const state = { repo: null, ref: '', history: [], commit: null, fileIndex: null, view: null, back: [] };
const reviewKey = 'ktdif.lastReview';
let repositoryRequest = 0;
let historyRequest = 0;
let selectionRequest = 0;
let navigationRequest = 0;
let loadingHistoryRequest = null;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function status(message = '', error = false) {
  dom.status.textContent = message;
  dom.status.hidden = !message;
  dom.status.classList.toggle('error', error);
}

async function api(route, query = {}, body) {
  const params = new URLSearchParams(query);
  if (route !== 'open' && state.repo) params.set('repo', state.repo.id);
  const response = await fetch('/api/' + route + '?' + params, body && {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

const short = sha => sha.slice(0, 8);
const name = path => path.split('/').at(-1);

function renderHistory() {
  dom.history.replaceChildren();
  const selected = state.commit;
  const entries = selected && !state.history.some(entry => entry.revision === selected.revision)
    ? [selected, ...state.history]
    : state.history;
  for (const entry of entries) {
    const button = element('button', 'list-button');
    button.type = 'button';
    button.title = entry.subject;
    button.setAttribute('aria-current', String(entry.revision === state.commit?.revision));
    const meta = element('span', 'entry-meta');
    meta.append(element('code', '', short(entry.revision)), element('span', '', entry.date.slice(0, 10)), element('span', '', entry.author));
    button.append(element('span', 'entry-subject', entry.subject || '件名なし'), meta);
    button.onclick = () => void selectCommit(entry.revision);
    dom.history.append(button);
  }
}

function renderChanges() {
  dom.changes.replaceChildren();
  dom['file-count'].textContent = state.commit ? String(state.commit.files.length) : '';
  state.commit?.files.forEach((file, index) => {
    const path = file.after ?? file.before;
    const button = element('button', 'list-button file-button');
    button.type = 'button';
    button.title = file.before && file.after && file.before !== file.after ? file.before + '\n' + file.after : path;
    button.setAttribute('aria-current', String(index === state.fileIndex));
    const text = element('span');
    text.append(element('span', 'file-name', name(path)), element('span', 'file-dir', path.slice(0, path.lastIndexOf('/'))));
    button.append(element('span', 'file-status ' + ({ A: 'add', D: 'del' }[file.status] ?? ''), file.status), text);
    button.onclick = () => void selectFile(index);
    dom.changes.append(button);
  });
}

const keywords = new Set('as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while import actual abstract annotation companion const data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec value vararg where'.split(' '));
const tokens = /\/\/.*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]+`|[\p{L}_][\p{L}\p{N}_\p{M}]*/gu;
const kotlinPath = path => /\.kts?$/.test(path ?? '');

function highlight(line, source, number) {
  const code = element('code', 'source');
  if (!kotlinPath(source?.path)) {
    code.textContent = line;
    return code;
  }
  let offset = 0;
  for (const match of line.matchAll(tokens)) {
    const token = match[0];
    code.append(line.slice(offset, match.index));
    let node;
    if (token.startsWith('//')) {
      node = element('span', 'token-comment', token);
    } else if (token.startsWith('"') || token.startsWith("'")) {
      node = element('span', 'token-literal', token);
    } else if (keywords.has(token)) {
      node = element('span', 'token-keyword', token);
    } else {
      const position = { line: number - 1, character: match.index };
      node = element('span', 'symbol', token);
      node.setAttribute('role', 'link');
      node.tabIndex = 0;
      node.onclick = () => {
        if (!window.getSelection()?.toString()) void findDefinition(source, position);
      };
      node.onkeydown = event => {
        if (event.key === 'Enter') void findDefinition(source, position);
      };
    }
    code.append(node);
    offset = match.index + token.length;
  }
  code.append(line.slice(offset));
  return code;
}

function codeLine(line, source, side = '', target = false) {
  const row = element('div', ['line', side, line?.kind ?? 'blank', target ? 'target' : ''].join(' '));
  if (line) row.append(element('span', 'number', line.number), highlight(line.text, source, line.number));
  return row;
}

function version(label, source) {
  const node = element('div', 'version');
  node.append(element('strong', '', label));
  if (source) node.append(element('code', '', short(source.revision)), element('span', '', source.path));
  else node.append(element('span', '', 'ファイルなし'));
  return node;
}

function renderView() {
  const view = state.view;
  dom.empty.hidden = Boolean(state.commit);
  dom.view.hidden = !state.commit;
  dom.versions.hidden = view?.kind !== 'diff';
  dom['go-back'].hidden = state.back.length === 0;
  dom['code-view'].replaceChildren();
  dom['code-view'].scrollTop = 0;
  dom['file-title'].textContent = '';
  dom.location.textContent = '';
  dom.hint.textContent = '';
  if (!state.commit) return;
  dom['commit-title'].textContent = state.commit.subject;
  dom['commit-sha'].textContent = short(state.commit.revision);

  if (!view) {
    dom['code-view'].append(element('p', 'placeholder', '表示する差分を選択してください。'));
    return;
  }
  if (view.kind === 'diff') {
    const { left, right, hunks, binary } = view.data;
    dom['file-title'].textContent = right?.path ?? left?.path ?? '';
    dom.versions.replaceChildren(version('変更前', left), version('変更後', right));
    if (kotlinPath(right?.path ?? left?.path)) dom.hint.textContent = 'Kotlin の名前をクリックすると、表示中のコミット内の定義を開きます。';
    if (binary || !hunks.length) {
      dom['code-view'].append(element('p', 'placeholder', binary ? 'バイナリファイルです。' : '本文の差分はありません。'));
      return;
    }
    const grid = element('div', 'diff-grid');
    for (const hunk of hunks) {
      if (hunk.header) grid.append(element('div', 'hunk', hunk.header));
      for (const row of hunk.rows) grid.append(codeLine(row.left, left), codeLine(row.right, right, 'right'));
    }
    dom['code-view'].append(grid);
    return;
  }
  renderDefinition(view);
}

function renderDefinition(view) {
  const { target, lines, from, to } = view;
  dom['file-title'].textContent = target.path;
  dom.location.textContent = short(target.revision) + ' · ' + (target.line + 1) + ':' + (target.character + 1);
  dom.hint.textContent = '定義 · ' + target.revision;
  const nodes = [];
  if (from > 0) {
    const earlier = element('button', 'more', '前の行を表示');
    earlier.onclick = () => {
      view.from = Math.max(0, view.from - 120);
      renderView();
    };
    nodes.push(earlier);
  }
  for (let index = from; index < to; index++) {
    nodes.push(codeLine({ number: index + 1, text: lines[index], kind: 'context' }, target, '', index === target.line));
  }
  if (to < lines.length) {
    const later = element('button', 'more', '後の行を表示');
    later.onclick = () => {
      const scroll = dom['code-view'].scrollTop;
      view.to = Math.min(lines.length, view.to + 120);
      renderView();
      dom['code-view'].scrollTop = scroll;
    };
    nodes.push(later);
  }
  dom['code-view'].append(...nodes);
  dom['code-view'].querySelector('.target')?.scrollIntoView({ block: 'center' });
}

function saveReview() {
  localStorage.setItem(reviewKey, JSON.stringify({
    path: state.repo.root,
    ref: state.ref,
    commit: state.commit?.revision,
    fileIndex: state.fileIndex,
  }));
}

async function openRepository(path, previous = {}) {
  const request = ++repositoryRequest;
  const repo = await api('open', {}, { path });
  if (request !== repositoryRequest) return;
  state.repo = repo;
  dom['repo-name'].textContent = name(repo.root);
  dom['repo-name'].title = repo.root;
  dom['repo-name'].hidden = false;
  rememberRepository(repo.root);
  const refs = await loadRefs(repo);
  if (request !== repositoryRequest) return;
  const ref = refs.some(entry => entry.id === previous.ref) ? previous.ref : '';
  dom['ref-filter'].value = ref;
  void changeHistory(ref, previous);
}

async function loadRefs(repo) {
  const filter = dom['ref-filter'];
  filter.replaceChildren(new Option('すべての履歴', ''));
  filter.disabled = true;
  filter.title = '';
  try {
    const refs = await api('refs');
    if (repo !== state.repo) return [];
    const groups = [
      ['local', 'ローカルブランチ'],
      ['remote', 'リモートブランチ'],
      ['tag', 'タグ'],
    ];
    for (const [kind, label] of groups) {
      const options = refs.filter(ref => ref.kind === kind);
      if (!options.length) continue;
      const group = element('optgroup');
      group.label = label;
      group.append(...options.map(ref => new Option(ref.name, ref.id)));
      filter.append(group);
    }
    filter.disabled = !refs.length;
    return refs;
  } catch (error) {
    if (repo === state.repo) filter.title = error.message;
    return [];
  }
}

async function changeHistory(ref, previous = {}) {
  const request = ++historyRequest;
  const selection = ++selectionRequest;
  ++navigationRequest;
  Object.assign(state, { ref, history: [], commit: null, fileIndex: null, view: null, back: [] });
  dom['load-more'].hidden = true;
  renderHistory();
  renderChanges();
  renderView();
  status('コミットを読み込み中…');
  const loaded = await loadHistory();
  if (!loaded || request !== historyRequest || selection !== selectionRequest) return;
  if (previous.commit) {
    const restored = await selectCommit(previous.commit, previous.fileIndex);
    if (restored || request !== historyRequest || selection + 1 !== selectionRequest) return;
  }
  if (state.history.length) {
    await selectCommit(ref ? state.history[0].revision : 'HEAD');
  } else {
    saveReview();
    status('この履歴にはコミットがありません。');
  }
}

async function loadHistory() {
  const request = historyRequest;
  if (!state.repo || loadingHistoryRequest === request) return false;
  loadingHistoryRequest = request;
  dom['load-more'].disabled = true;
  try {
    const { entries, more } = await api('commits', { offset: state.history.length, ref: state.ref });
    if (request !== historyRequest) return false;
    state.history.push(...entries);
    dom['load-more'].hidden = !more;
    renderHistory();
    return true;
  } catch (error) {
    if (request === historyRequest) status(error.message, true);
    return false;
  } finally {
    if (loadingHistoryRequest === request) {
      loadingHistoryRequest = null;
      dom['load-more'].disabled = false;
    }
  }
}

async function selectCommit(ref, fileIndex = 0) {
  const request = ++selectionRequest;
  ++navigationRequest;
  status('');
  try {
    const commit = await api('commit', { ref });
    if (request !== selectionRequest) return;
    Object.assign(state, { commit, fileIndex: null, view: null, back: [] });
    renderHistory();
    renderChanges();
    renderView();
    if (commit.files.length) {
      const index = Number.isInteger(fileIndex) && commit.files[fileIndex] ? fileIndex : 0;
      await selectFile(index);
    } else {
      saveReview();
    }
    return true;
  } catch (error) {
    if (request === selectionRequest) status(error.message, true);
    return false;
  }
}

async function selectFile(index) {
  const request = ++selectionRequest;
  ++navigationRequest;
  Object.assign(state, { fileIndex: index, view: null, back: [] });
  saveReview();
  renderChanges();
  renderView();
  status('差分を読み込み中…');
  try {
    const data = await api('diff', { revision: state.commit.revision, index });
    if (request !== selectionRequest) return;
    state.view = { kind: 'diff', data };
    renderView();
    status('');
  } catch (error) {
    if (request === selectionRequest) status(error.message, true);
  }
}

async function findDefinition(source, position) {
  const request = ++navigationRequest;
  status('Kotlin の定義を検索中… 初回は Gradle の取り込みに時間がかかります。');
  try {
    const targets = await api('definition', {}, { ...source, position });
    if (request !== navigationRequest) return;
    if (!targets.length) {
      status('このコミット内で定義を解決できませんでした。');
    } else if (targets.length === 1) {
      await openDefinition(targets[0], request);
    } else {
      status('');
      dom['candidate-list'].replaceChildren(...targets.map(target => {
        const button = element('button', '', target.path + ' · ' + (target.line + 1));
        button.onclick = () => {
          dom.candidates.close();
          void openDefinition(target, request).catch(error => status(error.message, true));
        };
        return button;
      }));
      dom.candidates.showModal();
    }
  } catch (error) {
    if (request === navigationRequest) status(error.message, true);
  }
}

async function openDefinition(target, request) {
  const file = await api('file', { revision: target.revision, path: target.path });
  if (request !== navigationRequest) return;
  if (file.text === null) throw new Error('定義のファイルをテキストで表示できません。');
  const lines = file.text.split(/\r?\n/);
  state.back.push({ view: state.view, scroll: dom['code-view'].scrollTop });
  state.view = {
    kind: 'definition', target, lines,
    from: Math.max(0, target.line - 35), to: Math.min(lines.length, target.line + 36),
  };
  renderView();
  status('');
}

installRepositoryPicker(openRepository);
installReviewDividers();
dom['ref-filter'].onchange = () => void changeHistory(dom['ref-filter'].value);
dom['load-more'].onclick = () => void loadHistory();
dom['go-back'].onclick = () => {
  const previous = state.back.pop();
  if (!previous) return;
  ++navigationRequest;
  state.view = previous.view;
  renderView();
  dom['code-view'].scrollTop = previous.scroll;
  status('');
};
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !document.querySelector('dialog[open]')) status('');
});

function restoreReview() {
  let previous;
  try {
    previous = JSON.parse(localStorage.getItem(reviewKey) || 'null');
  } catch {
    // Fall back to the most recently opened repository.
  }
  const path = typeof previous?.path === 'string' ? previous.path : recentRepositories()[0];
  if (path) void openRepository(path, previous ?? {}).catch(error => status(error.message, true));
}

restoreReview();
