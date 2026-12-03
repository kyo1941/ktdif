import {
  buildFileTree,
  kotlinPath,
  renderCodeSource,
  renderDiffContent,
  renderDiffstat,
  shortSha,
} from './diff-view.js';
import { installRepositoryPicker, recentRepositories, rememberRepository } from './repository-picker.js';
import { installReviewDividers } from './resize.js';

const byId = id => document.getElementById(id);
const dom = Object.fromEntries([
  'toggle-sidebar', 'repo-name', 'mode-switch', 'mode-pr', 'mode-commit',
  'analysis-control', 'analysis-pill', 'analysis-indicator', 'analysis-label', 'analysis-auto-toggle',
  'theme-system', 'theme-light', 'theme-dark',
  'pr-header', 'pr-compare-bar', 'base-ref', 'head-ref', 'swap-refs', 'compare-range', 'pr-total-stat',
  'commit-summary-bar', 'commit-sha', 'commit-title', 'commit-meta', 'commit-total-stat',
  'pr-tabs', 'tab-files', 'tab-commits', 'tab-files-count', 'tab-commits-count',
  'pr-commit-scope', 'scope-sha', 'scope-subject', 'scope-reset',
  'diff-controls', 'viewed-progress', 'viewed-text', 'viewed-bar',
  'layout-split', 'layout-unified', 'toggle-collapse-all',
  'workspace', 'sidebar', 'sidebar-divider',
  'history-panel', 'history-divider', 'ref-filter', 'history', 'load-more',
  'files-panel', 'file-count', 'file-filter', 'file-tree',
  'main-pane', 'empty', 'empty-recent', 'empty-recent-list', 'diff-stream', 'pr-commits',
  'inspector-divider', 'inspector', 'inspector-back', 'inspector-forward',
  'inspector-side-badge', 'inspector-rev', 'inspector-close', 'inspector-path',
  'inspector-location', 'inspector-candidates', 'inspector-body', 'inspector-footer',
  'status',
].map(id => [id, byId(id)]));

const reviewKey = 'ktdif.lastReview';
const layoutKey = 'ktdif.diffLayout';
const autoWarmKey = 'ktdif.autoWarm';
const themeKey = 'ktdif.theme';
const viewedPrefix = 'ktdif.viewed:';

function savedTheme() {
  const value = localStorage.getItem(themeKey);
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
}

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
  for (const choice of ['system', 'light', 'dark']) {
    const btn = dom['theme-' + choice];
    const active = choice === theme;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
}

applyTheme(savedTheme());

const state = {
  repo: null,
  refs: [],
  mode: 'pr', // 'pr' | 'commit'
  prTab: 'files', // 'files' | 'commits'
  layout: localStorage.getItem(layoutKey) === 'unified' ? 'unified' : 'split',
  autoWarm: localStorage.getItem(autoWarmKey) !== 'false',
  analysisStates: new Map(), // revision -> { status, detail }
  analysisApiError: '',
  warmingRequest: false,
  baseRef: '',
  headRef: '',
  comparison: null,
  prCommit: null, // single Commit when drilling into a PR commit
  historyRef: '',
  history: [],
  commit: null,
  activeFileIndex: null,
  fileFilter: '',
  collapsedDirs: new Set(),
  collapsedFiles: new Set(),
  viewedFiles: new Set(),
  diffCache: new Map(), // index -> Promise/data
  sidebarOpen: true,
  inspector: {
    open: false,
    loading: false,
    pending: null,
    error: '',
    entries: [],
    index: -1,
  },
};

let repositoryRequest = 0;
let reviewRequest = 0;
let historyRequest = 0;
let loadingHistoryRequest = null;
let inspectorRequest = 0;
let inspectorLoadingTimer = null;
let warmTimer = null;
let pollTimer = null;
let analysisGeneration = 0;
let fileObserver = null;
let activeObserver = null;
let reclampDividers = () => {};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function baseName(path) {
  return path.split(/[/\\]/).at(-1) || path;
}

function status(message = '', error = false) {
  dom.status.textContent = message;
  dom.status.hidden = !message;
  dom.status.classList.toggle('error', error);
}

async function api(route, query = {}, body) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  if (route !== 'open' && state.repo) params.set('repo', state.repo.id);
  const qs = params.toString();
  const response = await fetch('/api/' + route + (qs ? '?' + qs : ''), body && {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function activeChangeSet() {
  if (state.mode === 'pr') {
    if (state.prCommit) {
      return {
        scopeKey: 'commit:' + state.prCommit.revision,
        leftRevision: state.prCommit.parent,
        rightRevision: state.prCommit.revision,
        files: state.prCommit.files,
      };
    }
    if (state.comparison) {
      return {
        scopeKey: 'pr:' + state.comparison.mergeBase + '..' + state.comparison.head.revision,
        leftRevision: state.comparison.mergeBase,
        rightRevision: state.comparison.head.revision,
        files: state.comparison.files,
      };
    }
    return { scopeKey: '', leftRevision: null, rightRevision: null, files: [] };
  }
  if (state.commit) {
    return {
      scopeKey: 'commit:' + state.commit.revision,
      leftRevision: state.commit.parent,
      rightRevision: state.commit.revision,
      files: state.commit.files,
    };
  }
  return { scopeKey: '', leftRevision: null, rightRevision: null, files: [] };
}

function viewedStorageKey(scopeKey) {
  return state.repo && scopeKey ? viewedPrefix + state.repo.root + ':' + scopeKey : '';
}

function loadViewed(scopeKey) {
  state.viewedFiles = new Set();
  const key = viewedStorageKey(scopeKey);
  if (!key) return;
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]');
    if (Array.isArray(parsed)) state.viewedFiles = new Set(parsed.filter(v => typeof v === 'string'));
  } catch {
    // Ignore corrupted viewed set.
  }
}

function persistViewed(scopeKey) {
  const key = viewedStorageKey(scopeKey);
  if (!key) return;
  localStorage.setItem(key, JSON.stringify([...state.viewedFiles]));
}

function saveReviewState() {
  if (!state.repo) return;
  localStorage.setItem(reviewKey, JSON.stringify({
    path: state.repo.root,
    mode: state.mode,
    baseRef: state.baseRef,
    headRef: state.headRef,
    historyRef: state.historyRef,
    commit: state.commit?.revision,
  }));
}

function populateRefSelect(select, refs, includeAllLabel) {
  select.replaceChildren();
  if (includeAllLabel) select.append(new Option(includeAllLabel, ''));
  const groups = [
    ['local', 'ローカルブランチ'],
    ['remote', 'リモートブランチ'],
    ['tag', 'タグ'],
  ];
  for (const [kind, label] of groups) {
    const entries = refs.filter(ref => ref.kind === kind);
    if (!entries.length) continue;
    const group = el('optgroup');
    group.label = label;
    group.append(...entries.map(ref => new Option(ref.name + (ref.current ? ' (現在)' : ''), ref.id)));
    select.append(group);
  }
  select.disabled = !refs.length;
}

function computeTotals(files) {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    if (typeof file.additions === 'number') additions += file.additions;
    if (typeof file.deletions === 'number') deletions += file.deletions;
  }
  return { additions, deletions };
}

function renderEmptyRecent() {
  const paths = recentRepositories();
  dom['empty-recent'].hidden = !paths.length;
  dom['empty-recent-list'].replaceChildren(...paths.map(path => {
    const btn = el('button', 'empty-recent-btn');
    btn.type = 'button';
    btn.append(el('span', '', baseName(path)), el('span', '', path));
    btn.onclick = () => void openRepository(path).catch(error => status(error.message, true));
    return btn;
  }));
}

function updateLayoutButtons() {
  const isSplit = state.layout === 'split';
  dom['layout-split'].classList.toggle('active', isSplit);
  dom['layout-split'].setAttribute('aria-pressed', String(isSplit));
  dom['layout-unified'].classList.toggle('active', !isSplit);
  dom['layout-unified'].setAttribute('aria-pressed', String(!isSplit));
}

function updateViewedSummary() {
  const { files } = activeChangeSet();
  if (!files.length) {
    dom['viewed-progress'].hidden = true;
    return;
  }
  const viewed = files.filter(file => state.viewedFiles.has(file.after ?? file.before)).length;
  dom['viewed-progress'].hidden = false;
  dom['viewed-text'].textContent = `${viewed} / ${files.length} 確認済み`;
  dom['viewed-bar'].style.width = `${Math.round((viewed / files.length) * 100)}%`;
}

function updateCollapseAllButton() {
  const { files } = activeChangeSet();
  const allCollapsed = files.length > 0 && state.collapsedFiles.size >= files.length;
  dom['toggle-collapse-all'].textContent = allCollapsed ? 'すべて展開' : 'すべて折りたたむ';
  dom['toggle-collapse-all'].disabled = files.length === 0;
}

function kotlinTargetsForView() {
  const { leftRevision, rightRevision, files } = activeChangeSet();
  const targets = [];
  const hasRightKotlin = Boolean(rightRevision) && files.some(file => kotlinPath(file.after));
  const hasLeftKotlin = Boolean(leftRevision) && leftRevision !== rightRevision && files.some(file => kotlinPath(file.before));
  if (hasRightKotlin) targets.push({ side: 'after', label: '変更後', revision: rightRevision });
  if (hasLeftKotlin) targets.push({ side: 'before', label: '変更前', revision: leftRevision });
  return targets;
}

function clearAnalysisTimers() {
  if (warmTimer) {
    clearTimeout(warmTimer);
    warmTimer = null;
  }
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function renderAnalysisControl() {
  const targets = state.repo ? kotlinTargetsForView() : [];
  dom['analysis-control'].hidden = !targets.length;
  if (!targets.length) return;

  dom['analysis-auto-toggle'].setAttribute('aria-pressed', String(state.autoWarm));
  dom['analysis-auto-toggle'].textContent = state.autoWarm ? '自動: ON' : '自動: OFF';

  const items = targets.map(target => ({
    ...target,
    ...(state.analysisStates.get(target.revision) ?? { status: 'idle', detail: '' }),
  }));
  const active = items.filter(item => item.status === 'preparing' || item.status === 'queued');
  const ready = items.filter(item => item.status === 'ready');
  const errored = items.filter(item => item.status === 'error');

  const tooltipLines = items.map(item => {
    const stateText = {
      idle: '未解析',
      queued: '待機中',
      preparing: item.detail || '解析中…',
      ready: '準備完了',
      error: item.detail || '解析エラー',
    }[item.status];
    return `${item.label} (${shortSha(item.revision)}): ${stateText}`;
  });

  if (active.length) {
    dom['analysis-indicator'].className = 'analysis-dot spinning';
    const current = active.find(item => item.status === 'preparing') ?? active[0];
    if (ready.length) {
      dom['analysis-label'].textContent = `${ready[0].label} 準備済 · ${current.label} 解析中`;
    } else {
      dom['analysis-label'].textContent = `Kotlin 解析中 (${current.label})`;
    }
    dom['analysis-pill'].title = tooltipLines.join('\n');
  } else if (ready.length === items.length) {
    dom['analysis-indicator'].className = 'analysis-dot ready';
    dom['analysis-label'].textContent = 'Kotlin 準備完了';
    dom['analysis-pill'].title = tooltipLines.join('\n') + '\nシンボルをクリックして定義へジャンプできます';
  } else if (ready.length > 0) {
    dom['analysis-indicator'].className = 'analysis-dot ready';
    const readyLabel = ready.map(item => item.label).join('・');
    const suffix = errored.length ? ' · 一部エラー' : ' · もう一方を解析';
    dom['analysis-label'].textContent = `${readyLabel} 準備完了${suffix}`;
    dom['analysis-pill'].title = tooltipLines.join('\n') + '\nクリックして未解析側を解析';
  } else if (errored.length) {
    dom['analysis-indicator'].className = 'analysis-dot error';
    dom['analysis-label'].textContent = 'Kotlin 解析エラー · 再試行';
    dom['analysis-pill'].title = tooltipLines.join('\n') + '\nクリックして再試行';
  } else if (state.analysisApiError) {
    dom['analysis-indicator'].className = 'analysis-dot error';
    dom['analysis-label'].textContent = state.analysisApiError;
    dom['analysis-pill'].title = 'サーバーを再起動（npm run dev）すると自動解析とステータス表示が有効になります';
  } else if (warmTimer || state.warmingRequest) {
    dom['analysis-indicator'].className = 'analysis-dot';
    dom['analysis-label'].textContent = 'Kotlin 解析を準備中…';
    dom['analysis-pill'].title = tooltipLines.join('\n');
  } else {
    dom['analysis-indicator'].className = 'analysis-dot';
    dom['analysis-label'].textContent = 'Kotlin 未解析 · 今すぐ解析';
    dom['analysis-pill'].title = tooltipLines.join('\n') + '\nクリックしてバックグラウンド解析を開始';
  }
}

function applyAnalysisStates(states) {
  state.analysisApiError = '';
  for (const item of states ?? []) {
    state.analysisStates.set(item.revision, { status: item.status, detail: item.detail ?? '' });
  }
  renderAnalysisControl();
}

function handleAnalysisApiError(error) {
  const message = error?.message || '';
  state.analysisApiError = /not found/i.test(message)
    ? '解析 API 未対応（サーバー再起動が必要）'
    : '解析ステータス取得エラー';
  renderAnalysisControl();
}

async function pollAnalysisStatus(generation, revisions) {
  pollTimer = null;
  if (generation !== analysisGeneration || !state.repo || !revisions.length) return;
  try {
    const { states } = await api('analysis', { revisions: revisions.join(',') });
    if (generation !== analysisGeneration) return;
    applyAnalysisStates(states);
    if (states.some(item => item.status === 'queued' || item.status === 'preparing')) {
      pollTimer = setTimeout(() => void pollAnalysisStatus(generation, revisions), 1_500);
    }
  } catch (error) {
    if (generation === analysisGeneration) handleAnalysisApiError(error);
  }
}

async function triggerWarmNow(revisions) {
  const generation = ++analysisGeneration;
  clearAnalysisTimers();
  if (!state.repo || !revisions.length) return;
  state.warmingRequest = true;
  state.analysisApiError = '';
  renderAnalysisControl();
  try {
    const { states } = await api('warm', {}, { revisions });
    if (generation !== analysisGeneration) return;
    state.warmingRequest = false;
    applyAnalysisStates(states);
    if (states.some(item => item.status === 'queued' || item.status === 'preparing')) {
      pollTimer = setTimeout(() => void pollAnalysisStatus(generation, revisions), 1_500);
    }
  } catch (error) {
    if (generation !== analysisGeneration) return;
    state.warmingRequest = false;
    handleAnalysisApiError(error);
  }
}

function scheduleAnalysisForCurrentView() {
  const generation = ++analysisGeneration;
  clearAnalysisTimers();
  state.warmingRequest = false;
  const targets = kotlinTargetsForView();
  if (!state.repo || !targets.length) {
    renderAnalysisControl();
    return;
  }
  const revisions = targets.map(target => target.revision);
  void api('analysis', { revisions: revisions.join(',') }).then(({ states }) => {
    if (generation !== analysisGeneration) return;
    applyAnalysisStates(states);
    const inFlight = states.some(item => item.status === 'queued' || item.status === 'preparing');
    if (inFlight) {
      pollTimer = setTimeout(() => void pollAnalysisStatus(generation, revisions), 1_500);
      return;
    }
    const needsWarm = states.some(item => item.status === 'idle');
    if (state.autoWarm && needsWarm) {
      warmTimer = setTimeout(() => {
        warmTimer = null;
        void triggerWarmNow(revisions);
      }, 900);
      renderAnalysisControl();
    }
  }).catch(error => {
    if (generation === analysisGeneration) handleAnalysisApiError(error);
  });
}

function scrollContainerTo(container, target, { align = 'center', smooth = false } = {}) {
  if (!container || !target) return;
  const containerRect = container.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const offsetTop = targetRect.top - containerRect.top + container.scrollTop;
  const top = align === 'center'
    ? offsetTop - (container.clientHeight - targetRect.height) / 2
    : offsetTop - 12;
  container.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' });
}

function applyPaneVisibility() {
  const hasRepo = Boolean(state.repo);
  const showSidebar = hasRepo && state.sidebarOpen;
  const showInspector = hasRepo && state.inspector.open;
  dom['toggle-sidebar'].hidden = !hasRepo;
  dom['toggle-sidebar'].setAttribute('aria-expanded', String(showSidebar));
  dom.sidebar.hidden = !showSidebar;
  dom['sidebar-divider'].hidden = !showSidebar;
  dom.inspector.hidden = !showInspector;
  dom['inspector-divider'].hidden = !showInspector;
  dom.workspace.classList.toggle('has-repo', hasRepo);
  dom.workspace.classList.toggle('sidebar-open', showSidebar);
  dom.workspace.classList.toggle('inspector-open', showInspector);
  reclampDividers();
}

function renderHeader() {
  const hasRepo = Boolean(state.repo);
  dom['mode-switch'].hidden = !hasRepo;
  dom['pr-header'].hidden = !hasRepo;
  dom.empty.hidden = hasRepo;
  dom.workspace.dataset.mode = state.mode;
  applyPaneVisibility();
  renderAnalysisControl();

  if (!hasRepo) {
    renderEmptyRecent();
    return;
  }

  const isPr = state.mode === 'pr';
  dom['mode-pr'].classList.toggle('active', isPr);
  dom['mode-pr'].setAttribute('aria-selected', String(isPr));
  dom['mode-commit'].classList.toggle('active', !isPr);
  dom['mode-commit'].setAttribute('aria-selected', String(!isPr));

  dom['history-panel'].hidden = isPr;
  dom['history-divider'].hidden = isPr;
  dom['pr-compare-bar'].hidden = !isPr;
  dom['commit-summary-bar'].hidden = isPr;
  dom['pr-tabs'].hidden = !isPr;

  const { files } = activeChangeSet();
  const totals = computeTotals(files);

  if (isPr) {
    const cmp = state.comparison;
    dom['compare-range'].textContent = cmp
      ? `${shortSha(cmp.mergeBase)}…${shortSha(cmp.head.revision)}`
      : '';
    dom['pr-total-stat'].replaceChildren(renderDiffstat(totals.additions, totals.deletions, true));
    dom['tab-files-count'].textContent = String(cmp?.files.length ?? 0);
    dom['tab-commits-count'].textContent = String(cmp?.commits.length ?? 0);

    const showingFiles = state.prTab === 'files';
    dom['tab-files'].classList.toggle('active', showingFiles);
    dom['tab-files'].setAttribute('aria-selected', String(showingFiles));
    dom['tab-commits'].classList.toggle('active', !showingFiles);
    dom['tab-commits'].setAttribute('aria-selected', String(!showingFiles));

    dom['pr-commit-scope'].hidden = !state.prCommit;
    if (state.prCommit) {
      dom['scope-sha'].textContent = shortSha(state.prCommit.revision);
      dom['scope-subject'].textContent = state.prCommit.subject;
    }

    dom['diff-controls'].hidden = !showingFiles;
    dom['diff-stream'].hidden = !showingFiles;
    dom['pr-commits'].hidden = showingFiles;
  } else {
    dom['pr-commit-scope'].hidden = true;
    dom['diff-controls'].hidden = false;
    dom['diff-stream'].hidden = false;
    dom['pr-commits'].hidden = true;
    if (state.commit) {
      dom['commit-sha'].textContent = shortSha(state.commit.revision);
      dom['commit-title'].textContent = state.commit.subject || '件名なし';
      dom['commit-meta'].textContent = `${state.commit.author} · ${state.commit.date.slice(0, 10)}`;
      dom['commit-total-stat'].replaceChildren(renderDiffstat(totals.additions, totals.deletions, true));
    } else {
      dom['commit-sha'].textContent = '';
      dom['commit-title'].textContent = '';
      dom['commit-meta'].textContent = '';
      dom['commit-total-stat'].replaceChildren();
    }
  }

  updateLayoutButtons();
  updateViewedSummary();
  updateCollapseAllButton();
}

function renderHistoryList() {
  dom.history.replaceChildren();
  const selected = state.commit;
  const entries = selected && !state.history.some(entry => entry.revision === selected.revision)
    ? [selected, ...state.history]
    : state.history;
  for (const entry of entries) {
    const button = el('button', 'list-button');
    button.type = 'button';
    button.title = entry.subject;
    button.setAttribute('aria-current', String(entry.revision === state.commit?.revision));
    const meta = el('span', 'entry-meta');
    meta.append(
      el('code', '', shortSha(entry.revision)),
      el('span', '', entry.date.slice(0, 10)),
      el('span', '', entry.author),
    );
    button.append(el('span', 'entry-subject', entry.subject || '件名なし'), meta);
    button.onclick = () => void selectStandaloneCommit(entry.revision);
    dom.history.append(button);
  }
}

function chevronSvg() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon', 'tree-chevron');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill', 'currentColor');
  path.setAttribute('d', 'M12.78 5.22a.749.749 0 0 1 0 1.06l-4.25 4.25a.749.749 0 0 1-1.06 0L3.22 6.28a.749.749 0 1 1 1.06-1.06L8 8.939l3.72-3.719a.749.749 0 0 1 1.06 0Z');
  svg.append(path);
  return svg;
}

function renderFileTree() {
  const { files } = activeChangeSet();
  dom['file-count'].textContent = String(files.length);
  dom['file-tree'].replaceChildren();

  const query = state.fileFilter.trim().toLowerCase();
  const indexed = files
    .map((file, index) => ({ ...file, originalIndex: index }))
    .filter(file => {
      if (!query) return true;
      const target = ((file.after ?? '') + ' ' + (file.before ?? '')).toLowerCase();
      return target.includes(query);
    });

  if (!indexed.length) {
    dom['file-tree'].append(
      el('p', 'folder-status', files.length ? '一致するファイルがありません。' : '変更ファイルはありません。'),
    );
    return;
  }

  const tree = buildFileTree(indexed);
  const appendNodes = (nodes, depth) => {
    for (const node of nodes) {
      if (node.kind === 'dir') {
        const collapsed = state.collapsedDirs.has(node.path);
        const btn = el('button', 'tree-dir-row');
        btn.type = 'button';
        btn.style.paddingLeft = (6 + depth * 12) + 'px';
        btn.setAttribute('aria-expanded', String(!collapsed));
        btn.title = node.path;
        btn.append(chevronSvg(), el('span', 'tree-dir-name', node.name));
        btn.onclick = () => {
          if (state.collapsedDirs.has(node.path)) state.collapsedDirs.delete(node.path);
          else state.collapsedDirs.add(node.path);
          renderFileTree();
        };
        dom['file-tree'].append(btn);
        if (!collapsed) appendNodes(node.children, depth + 1);
      } else {
        const fileIndex = node.originalIndex;
        const filePath = node.after ?? node.before;
        const viewed = state.viewedFiles.has(filePath);
        const btn = el('button', 'tree-file-row');
        btn.type = 'button';
        btn.dataset.fileIndex = String(fileIndex);
        btn.style.paddingLeft = (10 + depth * 12) + 'px';
        btn.classList.toggle('active', state.activeFileIndex === fileIndex);
        btn.classList.toggle('viewed', viewed);
        btn.title = node.before && node.after && node.before !== node.after
          ? `${node.before} → ${node.after}`
          : filePath;
        btn.append(
          el('span', 'status-badge ' + node.status, node.status),
          el('span', 'tree-file-name', node.name),
        );
        if (viewed) btn.append(el('span', 'tree-file-check', '✓'));
        btn.onclick = () => jumpToFile(fileIndex);
        dom['file-tree'].append(btn);
      }
    }
  };
  appendNodes(tree, 0);
}

function setActiveTreeFile(index) {
  if (state.activeFileIndex === index) return;
  state.activeFileIndex = index;
  for (const row of dom['file-tree'].querySelectorAll('.tree-file-row')) {
    row.classList.toggle('active', Number(row.dataset.fileIndex) === index);
  }
}

function jumpToFile(index) {
  if (state.mode === 'pr' && state.prTab !== 'files') {
    state.prTab = 'files';
    renderHeader();
  }
  const card = dom['diff-stream'].querySelector(`.file-card[data-file-index="${index}"]`);
  if (!card) return;
  if (state.collapsedFiles.has(index)) {
    state.collapsedFiles.delete(index);
    card.classList.remove('collapsed');
    updateCollapseAllButton();
  }
  void loadFileDiff(index, card);
  setActiveTreeFile(index);
  scrollContainerTo(dom['main-pane'], card, { align: 'start', smooth: true });
}

function renderFilePath(file) {
  const container = el('span', 'file-card-path');
  const format = path => {
    const frag = document.createDocumentFragment();
    const slash = path.lastIndexOf('/');
    if (slash >= 0) {
      frag.append(el('span', 'dir-part', path.slice(0, slash + 1)), el('span', 'name-part', path.slice(slash + 1)));
    } else {
      frag.append(el('span', 'name-part', path));
    }
    return frag;
  };
  if (file.before && file.after && file.before !== file.after) {
    container.append(format(file.before), el('span', 'rename-arrow', '→'), format(file.after));
    container.title = `${file.before} → ${file.after}`;
  } else {
    const path = file.after ?? file.before ?? '';
    container.append(format(path));
    container.title = path;
  }
  return container;
}

async function loadFileDiff(index, card) {
  const { leftRevision, rightRevision, files } = activeChangeSet();
  const file = files[index];
  if (!file) return;
  const body = card.querySelector('.file-card-body');
  if (!body) return;

  const cached = state.diffCache.get(index);
  if (cached?.data) {
    if (body.dataset.renderedLayout !== state.layout) {
      body.replaceChildren(renderDiffContent(cached.data, state.layout, openDefinitionFromSymbol));
      body.dataset.renderedLayout = state.layout;
    }
    return;
  }

  const requestId = reviewRequest;
  if (!cached) {
    const query = {};
    if (leftRevision && file.before) {
      query.leftRevision = leftRevision;
      query.leftPath = file.before;
    }
    if (rightRevision && file.after) {
      query.rightRevision = rightRevision;
      query.rightPath = file.after;
    }
    const promise = api('file-diff', query);
    state.diffCache.set(index, { promise });
    body.replaceChildren(el('div', 'file-card-state', '差分を読み込み中…'));
    try {
      const data = await promise;
      if (requestId !== reviewRequest) return;
      state.diffCache.set(index, { data });
      body.replaceChildren(renderDiffContent(data, state.layout, openDefinitionFromSymbol));
      body.dataset.renderedLayout = state.layout;
    } catch (error) {
      if (requestId !== reviewRequest) return;
      state.diffCache.delete(index);
      const errBox = el('div', 'file-card-state');
      errBox.append(el('span', '', error.message));
      const retry = el('button', 'ghost-btn', '再試行');
      retry.type = 'button';
      retry.onclick = () => void loadFileDiff(index, card);
      errBox.append(retry);
      body.replaceChildren(errBox);
    }
  } else if (cached.promise) {
    try {
      const data = await cached.promise;
      if (requestId !== reviewRequest) return;
      if (body.dataset.renderedLayout !== state.layout) {
        body.replaceChildren(renderDiffContent(data, state.layout, openDefinitionFromSymbol));
        body.dataset.renderedLayout = state.layout;
      }
    } catch {
      // Handled by initial requester.
    }
  }
}

function disconnectObservers() {
  fileObserver?.disconnect();
  activeObserver?.disconnect();
  fileObserver = null;
  activeObserver = null;
}

function renderDiffStream() {
  disconnectObservers();
  dom['diff-stream'].replaceChildren();
  const { scopeKey, files } = activeChangeSet();

  if (!files.length) {
    const empty = el('div', 'stream-placeholder');
    if (state.mode === 'pr' && state.comparison) {
      empty.append(
        el('h2', '', '比較する差分がありません'),
        el('p', '', '選択中の base と compare は同じ内容か、compare に新しい変更がありません。別のブランチを選ぶか「コミット」モードで履歴を閲覧できます。'),
      );
    } else {
      empty.append(el('h2', '', '変更ファイルがありません'));
    }
    dom['diff-stream'].append(empty);
    return;
  }

  fileObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const card = entry.target;
      const index = Number(card.dataset.fileIndex);
      if (!state.collapsedFiles.has(index)) void loadFileDiff(index, card);
    }
  }, { root: dom['main-pane'], rootMargin: '600px 0px' });

  activeObserver = new IntersectionObserver(entries => {
    const visible = entries.filter(e => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
    if (visible.length) setActiveTreeFile(Number(visible[0].target.dataset.fileIndex));
  }, { root: dom['main-pane'], rootMargin: '-48px 0px -65% 0px' });

  files.forEach((file, index) => {
    const filePath = file.after ?? file.before ?? '';
    const viewed = state.viewedFiles.has(filePath);
    const collapsed = state.collapsedFiles.has(index);

    const card = el('article', 'file-card');
    card.dataset.fileIndex = String(index);
    card.classList.toggle('collapsed', collapsed);
    card.classList.toggle('viewed', viewed);

    const header = el('header', 'file-card-header');
    const left = el('div', 'file-card-left');

    const collapseBtn = el('button', 'icon-btn collapse-btn');
    collapseBtn.type = 'button';
    collapseBtn.title = '折りたたむ / 展開';
    collapseBtn.setAttribute('aria-label', filePath + ' を折りたたむ / 展開');
    collapseBtn.append(chevronSvg());
    collapseBtn.onclick = () => {
      if (state.collapsedFiles.has(index)) {
        state.collapsedFiles.delete(index);
        card.classList.remove('collapsed');
        void loadFileDiff(index, card);
      } else {
        state.collapsedFiles.add(index);
        card.classList.add('collapsed');
      }
      updateCollapseAllButton();
    };

    const copyBtn = el('button', 'icon-btn copy-path-btn', 'コピー');
    copyBtn.type = 'button';
    copyBtn.title = 'ファイルパスをコピー';
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(filePath);
        copyBtn.textContent = '済';
        setTimeout(() => { copyBtn.textContent = 'コピー'; }, 1200);
      } catch {
        // Clipboard may be unavailable.
      }
    };

    left.append(collapseBtn, el('span', 'status-badge ' + file.status, file.status), renderFilePath(file), copyBtn);

    const right = el('div', 'file-card-right');
    const stat = el('span', 'file-card-stat');
    stat.append(renderDiffstat(file.additions, file.deletions, true));

    const viewedLabel = el('label', 'viewed-toggle' + (viewed ? ' checked' : ''));
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = viewed;
    checkbox.onchange = () => {
      if (checkbox.checked) {
        state.viewedFiles.add(filePath);
        state.collapsedFiles.add(index);
        card.classList.add('viewed', 'collapsed');
        viewedLabel.classList.add('checked');
      } else {
        state.viewedFiles.delete(filePath);
        state.collapsedFiles.delete(index);
        card.classList.remove('viewed', 'collapsed');
        viewedLabel.classList.remove('checked');
        void loadFileDiff(index, card);
      }
      persistViewed(scopeKey);
      updateViewedSummary();
      updateCollapseAllButton();
      renderFileTree();
    };
    viewedLabel.append(checkbox, el('span', '', '確認済み'));

    right.append(stat, viewedLabel);
    header.append(left, right);

    const body = el('div', 'file-card-body');
    body.append(el('div', 'file-card-state', 'スクロールで差分を読み込みます…'));

    card.append(header, body);
    dom['diff-stream'].append(card);

    fileObserver.observe(card);
    activeObserver.observe(card);

    if (index < 8 && !collapsed) {
      void loadFileDiff(index, card);
    }
  });
}

function renderPrCommits() {
  dom['pr-commits'].replaceChildren();
  const commits = state.comparison?.commits ?? [];
  if (!commits.length) {
    const empty = el('div', 'stream-placeholder');
    empty.append(el('h2', '', 'この比較範囲にコミットはありません'));
    dom['pr-commits'].append(empty);
    return;
  }
  for (const commit of commits) {
    const card = el('button', 'commit-card');
    card.type = 'button';
    const main = el('div', 'commit-card-main');
    main.append(
      el('div', 'commit-card-subject', commit.subject || '件名なし'),
      el('div', 'commit-card-meta', `${commit.author} · ${commit.date.slice(0, 10)}`),
    );
    const right = el('div', 'commit-card-right');
    right.append(el('code', 'sha-pill', shortSha(commit.revision)));
    card.append(main, right);
    card.onclick = () => void openPrCommit(commit.revision);
    dom['pr-commits'].append(card);
  }
  if (state.comparison?.moreCommits) {
    dom['pr-commits'].append(el('p', 'folder-status', '先頭 200 件のコミットを表示しています。'));
  }
}

function resetDiffState() {
  const { scopeKey, files } = activeChangeSet();
  state.diffCache = new Map();
  state.collapsedFiles = new Set();
  state.activeFileIndex = files.length ? 0 : null;
  loadViewed(scopeKey);
  files.forEach((file, index) => {
    if (state.viewedFiles.has(file.after ?? file.before)) state.collapsedFiles.add(index);
  });
}

function renderReviewArea() {
  renderHeader();
  renderFileTree();
  renderDiffStream();
  if (state.mode === 'pr') renderPrCommits();
  dom['main-pane'].scrollTop = 0;
  scheduleAnalysisForCurrentView();
}

// ─── Right Definition Inspector ───

function clearInspectorLoadingTimer() {
  if (inspectorLoadingTimer) {
    clearTimeout(inspectorLoadingTimer);
    inspectorLoadingTimer = null;
  }
}

function stopInspectorLoading() {
  clearInspectorLoadingTimer();
  state.inspector.loading = false;
  state.inspector.pending = null;
  if (state.inspector.entries[state.inspector.index]) {
    if (state.inspector.open) renderInspector();
  } else if (state.inspector.open) {
    setInspectorOpen(false);
  }
}

const skeletonPattern = [
  [0, 34], [0, 0], [0, 52], [2, 68], [2, 44], [4, 74], [4, 58],
  [2, 26], [0, 0], [0, 62], [2, 80], [2, 48], [2, 64], [4, 42],
  [2, 30], [0, 18],
];

function renderInspectorSkeleton() {
  const wrap = el('div', 'inspector-skeleton');
  wrap.setAttribute('aria-busy', 'true');
  wrap.setAttribute('aria-label', '定義を読み込み中');
  skeletonPattern.forEach(([indent, width], index) => {
    const row = el('div', 'skeleton-row');
    row.append(el('span', 'skeleton-num'), el('span', ''));
    const cell = el('div', '');
    if (width > 0) {
      const bar = el('div', 'skeleton-bar');
      bar.style.marginLeft = (indent * 10) + 'px';
      bar.style.width = width + '%';
      bar.style.animationDelay = ((index % 6) * 110) + 'ms';
      cell.append(bar);
    }
    row.append(cell);
    wrap.append(row);
  });
  return wrap;
}

function setInspectorOpen(open) {
  state.inspector.open = open;
  applyPaneVisibility();
}

function renderInspector() {
  const insp = state.inspector;
  setInspectorOpen(insp.open);
  if (!insp.open) return;

  dom['inspector-back'].disabled = insp.index <= 0;
  dom['inspector-forward'].disabled = insp.index < 0 || insp.index >= insp.entries.length - 1;

  if (insp.loading) {
    const pending = insp.pending;
    dom['inspector-side-badge'].hidden = !pending?.side;
    if (pending?.side) {
      dom['inspector-side-badge'].className = 'side-badge ' + pending.side;
      dom['inspector-side-badge'].textContent = pending.side === 'before' ? '変更前' : '変更後';
    }
    dom['inspector-rev'].textContent = pending ? shortSha(pending.sourceRevision) : '';
    dom['inspector-path'].textContent = pending?.symbol || '';
    dom['inspector-location'].textContent = '';
    dom['inspector-candidates'].hidden = true;
    dom['inspector-body'].replaceChildren(renderInspectorSkeleton());
    const revStatus = pending ? state.analysisStates.get(pending.sourceRevision)?.status : '';
    dom['inspector-footer'].textContent = revStatus === 'ready'
      ? ''
      : 'Gradle の取り込み完了後に定義を表示します';
    return;
  }

  const entry = insp.entries[insp.index];
  if (insp.error || !entry) {
    dom['inspector-candidates'].hidden = true;
    dom['inspector-location'].textContent = '';
    dom['inspector-body'].replaceChildren(el('div', 'inspector-state error', insp.error || '定義が見つかりませんでした。'));
    dom['inspector-footer'].textContent = '';
    return;
  }

  const activeTarget = entry.targets[entry.selectedTarget];
  dom['inspector-side-badge'].hidden = !entry.side;
  if (entry.side) {
    dom['inspector-side-badge'].className = 'side-badge ' + entry.side;
    dom['inspector-side-badge'].textContent = entry.side === 'before' ? '変更前' : '変更後';
  }
  dom['inspector-rev'].textContent = shortSha(activeTarget.revision);
  dom['inspector-path'].textContent = activeTarget.path;
  dom['inspector-path'].title = activeTarget.path;
  dom['inspector-location'].textContent = `${activeTarget.line + 1}:${activeTarget.character + 1}`;

  if (entry.targets.length > 1) {
    dom['inspector-candidates'].hidden = false;
    dom['inspector-candidates'].replaceChildren(...entry.targets.map((target, idx) => {
      const chip = el('button', 'candidate-chip' + (idx === entry.selectedTarget ? ' active' : ''),
        `${baseName(target.path)}:${target.line + 1}`);
      chip.type = 'button';
      chip.title = `${target.path}:${target.line + 1}`;
      chip.onclick = () => void switchInspectorCandidate(entry, idx);
      return chip;
    }));
  } else {
    dom['inspector-candidates'].hidden = true;
  }

  const codeWrap = el('div', 'inspector-code');
  if (entry.from > 0) {
    const earlier = el('button', 'inspector-more', '前の行を表示');
    earlier.type = 'button';
    earlier.onclick = () => {
      entry.from = Math.max(0, entry.from - 120);
      renderInspector();
    };
    codeWrap.append(earlier);
  }
  for (let i = entry.from; i < entry.to; i++) {
    const isTarget = i === activeTarget.line;
    const row = el('div', 'code-line context' + (isTarget ? ' target' : ''));
    row.append(
      el('span', 'line-num', String(i + 1)),
      el('span', 'line-sign', ''),
      renderCodeSource(entry.lines[i] ?? '', activeTarget, i + 1, {
        side: entry.side,
        onSymbolClick: openDefinitionFromSymbol,
      }),
    );
    codeWrap.append(row);
  }
  if (entry.to < entry.lines.length) {
    const later = el('button', 'inspector-more', '後の行を表示');
    later.type = 'button';
    later.onclick = () => {
      const prevScroll = dom['inspector-body'].scrollTop;
      entry.to = Math.min(entry.lines.length, entry.to + 120);
      renderInspector();
      dom['inspector-body'].scrollTop = prevScroll;
    };
    codeWrap.append(later);
  }
  dom['inspector-body'].replaceChildren(codeWrap);
  dom['inspector-footer'].textContent = `commit ${activeTarget.revision} · 定義内のシンボルもクリックできます`;
  if (entry.scrollToTarget) {
    entry.scrollToTarget = false;
    scrollContainerTo(dom['inspector-body'], dom['inspector-body'].querySelector('.target'), { align: 'center' });
  }
}

async function loadTargetLines(target) {
  const file = await api('file', { revision: target.revision, path: target.path });
  if (file.text === null) throw new Error('定義ファイルをテキストとして表示できません。');
  return file.text.split(/\r?\n/);
}

async function switchInspectorCandidate(entry, idx) {
  const req = ++inspectorRequest;
  const target = entry.targets[idx];
  clearInspectorLoadingTimer();
  inspectorLoadingTimer = setTimeout(() => {
    inspectorLoadingTimer = null;
    if (req !== inspectorRequest) return;
    state.inspector.loading = true;
    state.inspector.pending = { side: entry.side, symbol: target.path, sourceRevision: target.revision };
    state.inspector.error = '';
    renderInspector();
  }, 180);
  try {
    const lines = await loadTargetLines(target);
    if (req !== inspectorRequest) return;
    clearInspectorLoadingTimer();
    entry.selectedTarget = idx;
    entry.lines = lines;
    entry.from = Math.max(0, target.line - 40);
    entry.to = Math.min(lines.length, target.line + 45);
    entry.scrollToTarget = true;
    state.inspector.loading = false;
    state.inspector.pending = null;
    state.inspector.error = '';
    renderInspector();
  } catch (error) {
    if (req !== inspectorRequest) return;
    clearInspectorLoadingTimer();
    state.inspector.loading = false;
    state.inspector.pending = null;
    status(error.message, true);
    renderInspector();
  }
}

async function openDefinitionFromSymbol(source, position, meta = {}) {
  if (!source || !kotlinPath(source.path)) return;
  const req = ++inspectorRequest;
  clearInspectorLoadingTimer();
  const pendingMeta = {
    side: meta.side || '',
    symbol: meta.symbol || '',
    sourceRevision: source.revision,
  };
  const isWarm = state.analysisStates.get(source.revision)?.status === 'ready';
  inspectorLoadingTimer = setTimeout(() => {
    inspectorLoadingTimer = null;
    if (req !== inspectorRequest) return;
    state.inspector.loading = true;
    state.inspector.pending = pendingMeta;
    state.inspector.error = '';
    setInspectorOpen(true);
    renderInspector();
  }, isWarm ? 180 : 120);

  const targetsForPoll = kotlinTargetsForView().map(target => target.revision);
  if (!isWarm) {
    state.analysisStates.set(source.revision, { status: 'preparing', detail: 'Kotlin の定義を解決中…' });
    renderAnalysisControl();
  }
  if (targetsForPoll.length && !pollTimer) {
    const gen = analysisGeneration;
    pollTimer = setTimeout(() => void pollAnalysisStatus(gen, targetsForPoll), 400);
  }

  try {
    const targets = await api('definition', {}, { ...source, position });
    state.analysisStates.set(source.revision, { status: 'ready', detail: '' });
    renderAnalysisControl();
    if (targetsForPoll.length) void pollAnalysisStatus(analysisGeneration, targetsForPoll);
    if (req !== inspectorRequest) return;
    if (!targets.length) {
      stopInspectorLoading();
      status('このリビジョン内で定義を解決できませんでした。');
      return;
    }
    const lines = await loadTargetLines(targets[0]);
    if (req !== inspectorRequest) return;
    clearInspectorLoadingTimer();
    const entry = {
      ...pendingMeta,
      targets,
      selectedTarget: 0,
      lines,
      from: Math.max(0, targets[0].line - 40),
      to: Math.min(lines.length, targets[0].line + 45),
      scrollToTarget: true,
    };
    const nextEntries = state.inspector.entries.slice(0, state.inspector.index + 1);
    nextEntries.push(entry);
    state.inspector.entries = nextEntries;
    state.inspector.index = nextEntries.length - 1;
    state.inspector.loading = false;
    state.inspector.pending = null;
    state.inspector.error = '';
    status('');
    setInspectorOpen(true);
    renderInspector();
  } catch (error) {
    if (targetsForPoll.length) void pollAnalysisStatus(analysisGeneration, targetsForPoll);
    if (req !== inspectorRequest) return;
    stopInspectorLoading();
    status(error.message, true);
  }
}

// ─── Data Loading Flows ───

async function loadComparison(baseRef, headRef) {
  const req = ++reviewRequest;
  state.baseRef = baseRef;
  state.headRef = headRef;
  state.prCommit = null;
  state.prTab = 'files';
  dom['base-ref'].value = baseRef;
  dom['head-ref'].value = headRef;
  saveReviewState();
  status('PR 差分を読み込み中…');
  try {
    const comparison = await api('compare', { base: baseRef, head: headRef });
    if (req !== reviewRequest) return;
    state.comparison = comparison;
    resetDiffState();
    renderReviewArea();
    status('');
  } catch (error) {
    if (req !== reviewRequest) return;
    state.comparison = null;
    resetDiffState();
    renderReviewArea();
    status(error.message, true);
  }
}

async function openPrCommit(revision) {
  const req = ++reviewRequest;
  status('コミットの差分を読み込み中…');
  try {
    const commit = await api('commit', { ref: revision });
    if (req !== reviewRequest) return;
    state.prCommit = commit;
    state.prTab = 'files';
    resetDiffState();
    renderReviewArea();
    status('');
  } catch (error) {
    if (req === reviewRequest) status(error.message, true);
  }
}

async function changeHistory(ref, preferredCommit) {
  const req = ++historyRequest;
  const revReq = ++reviewRequest;
  state.historyRef = ref;
  state.history = [];
  state.commit = null;
  dom['load-more'].hidden = true;
  renderHistoryList();
  resetDiffState();
  renderReviewArea();
  status('コミットを読み込み中…');
  const loaded = await loadHistory();
  if (!loaded || req !== historyRequest || revReq !== reviewRequest) return;
  if (preferredCommit) {
    const ok = await selectStandaloneCommit(preferredCommit);
    if (ok || req !== historyRequest) return;
  }
  if (state.history.length) {
    await selectStandaloneCommit(ref ? state.history[0].revision : 'HEAD');
  } else {
    saveReviewState();
    status('この履歴にはコミットがありません。');
  }
}

async function loadHistory() {
  const req = historyRequest;
  if (!state.repo || loadingHistoryRequest === req) return false;
  loadingHistoryRequest = req;
  dom['load-more'].disabled = true;
  try {
    const { entries, more } = await api('commits', { offset: state.history.length, ref: state.historyRef });
    if (req !== historyRequest) return false;
    state.history.push(...entries);
    dom['load-more'].hidden = !more;
    renderHistoryList();
    return true;
  } catch (error) {
    if (req === historyRequest) status(error.message, true);
    return false;
  } finally {
    if (loadingHistoryRequest === req) {
      loadingHistoryRequest = null;
      dom['load-more'].disabled = false;
    }
  }
}

async function selectStandaloneCommit(ref) {
  const req = ++reviewRequest;
  status('コミットを読み込み中…');
  try {
    const commit = await api('commit', { ref });
    if (req !== reviewRequest) return false;
    state.commit = commit;
    renderHistoryList();
    resetDiffState();
    renderReviewArea();
    saveReviewState();
    status('');
    return true;
  } catch (error) {
    if (req === reviewRequest) status(error.message, true);
    return false;
  }
}

async function switchMode(mode) {
  if (!state.repo || state.mode === mode) return;
  state.mode = mode;
  state.fileFilter = '';
  dom['file-filter'].value = '';
  saveReviewState();
  if (mode === 'pr') {
    if (state.baseRef && state.headRef) {
      await loadComparison(state.baseRef, state.headRef);
    } else {
      resetDiffState();
      renderReviewArea();
    }
  } else {
    await changeHistory(state.historyRef, state.commit?.revision);
  }
}

async function openRepository(path, previous = {}) {
  const req = ++repositoryRequest;
  const repo = await api('open', {}, { path });
  if (req !== repositoryRequest) return;

  state.repo = repo;
  state.comparison = null;
  state.prCommit = null;
  state.commit = null;
  state.history = [];
  state.analysisStates.clear();
  state.analysisApiError = '';
  state.warmingRequest = false;
  clearAnalysisTimers();
  ++analysisGeneration;
  state.fileFilter = '';
  dom['file-filter'].value = '';
  state.collapsedDirs.clear();
  clearInspectorLoadingTimer();
  state.inspector.loading = false;
  state.inspector.pending = null;
  state.sidebarOpen = true;
  setInspectorOpen(false);
  state.inspector.entries = [];
  state.inspector.index = -1;

  dom['repo-name'].textContent = baseName(repo.root);
  dom['repo-name'].title = repo.root;
  rememberRepository(repo.root);

  const refs = await api('refs').catch(() => []);
  if (req !== repositoryRequest) return;
  state.refs = refs;

  populateRefSelect(dom['base-ref'], refs);
  populateRefSelect(dom['head-ref'], refs);
  populateRefSelect(dom['ref-filter'], refs, 'すべての履歴');

  const hasRef = id => Boolean(id) && refs.some(ref => ref.id === id);
  const defaultBase = hasRef(previous.baseRef) ? previous.baseRef : (repo.defaultBase ?? refs[0]?.id ?? '');
  const defaultHead = hasRef(previous.headRef)
    ? previous.headRef
    : (repo.currentRef ?? refs.find(ref => ref.id !== defaultBase)?.id ?? defaultBase);

  state.baseRef = defaultBase;
  state.headRef = defaultHead;
  state.historyRef = hasRef(previous.historyRef) ? previous.historyRef : '';
  dom['base-ref'].value = state.baseRef;
  dom['head-ref'].value = state.headRef;
  dom['ref-filter'].value = state.historyRef;

  const preferredMode = previous.mode === 'pr' || previous.mode === 'commit'
    ? previous.mode
    : (defaultBase && defaultHead && defaultBase !== defaultHead ? 'pr' : 'commit');

  state.mode = preferredMode;
  renderHeader();

  if (preferredMode === 'pr' && state.baseRef && state.headRef) {
    await loadComparison(state.baseRef, state.headRef);
  } else {
    state.mode = 'commit';
    await changeHistory(state.historyRef, previous.commit);
  }
}

// ─── Event Wiring ───

installRepositoryPicker(openRepository);
reclampDividers = installReviewDividers();

dom['toggle-sidebar'].onclick = () => {
  state.sidebarOpen = !state.sidebarOpen;
  applyPaneVisibility();
};

dom['mode-pr'].onclick = () => void switchMode('pr');
dom['mode-commit'].onclick = () => void switchMode('commit');

for (const choice of ['system', 'light', 'dark']) {
  dom['theme-' + choice].onclick = () => {
    localStorage.setItem(themeKey, choice);
    applyTheme(choice);
  };
}

dom['analysis-pill'].onclick = () => {
  const revisions = kotlinTargetsForView().map(target => target.revision);
  if (!revisions.length) return;
  const anyActive = revisions.some(rev => {
    const st = state.analysisStates.get(rev)?.status;
    return st === 'preparing' || st === 'queued';
  });
  if (!anyActive) void triggerWarmNow(revisions);
};

dom['analysis-auto-toggle'].onclick = async () => {
  state.autoWarm = !state.autoWarm;
  localStorage.setItem(autoWarmKey, String(state.autoWarm));
  if (state.autoWarm) {
    const revisions = kotlinTargetsForView().map(target => target.revision);
    if (revisions.length) void triggerWarmNow(revisions);
    else renderAnalysisControl();
  } else {
    ++analysisGeneration;
    clearAnalysisTimers();
    if (state.repo) {
      await api('warm/cancel', {}, {}).catch(() => {});
      const revisions = kotlinTargetsForView().map(target => target.revision);
      if (revisions.length) {
        const { states } = await api('analysis', { revisions: revisions.join(',') }).catch(() => ({ states: [] }));
        applyAnalysisStates(states);
      }
    }
    renderAnalysisControl();
  }
};

dom['base-ref'].onchange = () => void loadComparison(dom['base-ref'].value, dom['head-ref'].value);
dom['head-ref'].onchange = () => void loadComparison(dom['base-ref'].value, dom['head-ref'].value);
dom['swap-refs'].onclick = () => {
  if (!dom['base-ref'].value || !dom['head-ref'].value) return;
  void loadComparison(dom['head-ref'].value, dom['base-ref'].value);
};

dom['tab-files'].onclick = () => {
  state.prTab = 'files';
  renderHeader();
};
dom['tab-commits'].onclick = () => {
  state.prTab = 'commits';
  renderHeader();
};
dom['scope-reset'].onclick = () => {
  state.prCommit = null;
  state.prTab = 'files';
  resetDiffState();
  renderReviewArea();
};

function setLayout(layout) {
  if (state.layout === layout) return;
  state.layout = layout;
  localStorage.setItem(layoutKey, layout);
  updateLayoutButtons();
  for (const card of dom['diff-stream'].querySelectorAll('.file-card')) {
    const index = Number(card.dataset.fileIndex);
    const cached = state.diffCache.get(index);
    if (cached?.data && !state.collapsedFiles.has(index)) {
      const body = card.querySelector('.file-card-body');
      body.replaceChildren(renderDiffContent(cached.data, state.layout, openDefinitionFromSymbol));
      body.dataset.renderedLayout = state.layout;
    }
  }
}

dom['layout-split'].onclick = () => setLayout('split');
dom['layout-unified'].onclick = () => setLayout('unified');

dom['toggle-collapse-all'].onclick = () => {
  const { files } = activeChangeSet();
  const shouldExpand = state.collapsedFiles.size >= files.length;
  for (const card of dom['diff-stream'].querySelectorAll('.file-card')) {
    const index = Number(card.dataset.fileIndex);
    if (shouldExpand) {
      state.collapsedFiles.delete(index);
      card.classList.remove('collapsed');
      if (index < 12) void loadFileDiff(index, card);
    } else {
      state.collapsedFiles.add(index);
      card.classList.add('collapsed');
    }
  }
  updateCollapseAllButton();
};

dom['ref-filter'].onchange = () => void changeHistory(dom['ref-filter'].value);
dom['load-more'].onclick = () => void loadHistory();
dom['file-filter'].oninput = () => {
  state.fileFilter = dom['file-filter'].value;
  renderFileTree();
};

dom['inspector-close'].onclick = () => {
  ++inspectorRequest;
  clearInspectorLoadingTimer();
  state.inspector.loading = false;
  state.inspector.pending = null;
  setInspectorOpen(false);
};
dom['inspector-back'].onclick = () => {
  if (state.inspector.index > 0) {
    ++inspectorRequest;
    clearInspectorLoadingTimer();
    state.inspector.index--;
    state.inspector.loading = false;
    state.inspector.pending = null;
    state.inspector.error = '';
    state.inspector.entries[state.inspector.index].scrollToTarget = true;
    renderInspector();
  }
};
dom['inspector-forward'].onclick = () => {
  if (state.inspector.index < state.inspector.entries.length - 1) {
    ++inspectorRequest;
    clearInspectorLoadingTimer();
    state.inspector.index++;
    state.inspector.loading = false;
    state.inspector.pending = null;
    state.inspector.error = '';
    state.inspector.entries[state.inspector.index].scrollToTarget = true;
    renderInspector();
  }
};

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
  if (state.inspector.open) {
    ++inspectorRequest;
    clearInspectorLoadingTimer();
    state.inspector.loading = false;
    state.inspector.pending = null;
    setInspectorOpen(false);
  } else {
    status('');
  }
});

function restoreReview() {
  renderEmptyRecent();
  let previous;
  try {
    previous = JSON.parse(localStorage.getItem(reviewKey) || 'null');
  } catch {
    // Fall back to recent repository list.
  }
  const path = typeof previous?.path === 'string' ? previous.path : recentRepositories()[0];
  if (path) {
    void openRepository(path, previous ?? {}).catch(error => status(error.message, true));
  }
}

restoreReview();
