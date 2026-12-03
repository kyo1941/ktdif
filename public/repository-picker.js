const recentKey = 'ktdif.recentRepositories';
const previousKey = 'ktdif.repo';
const recentLimit = 5;

export function recentRepositories(storage = localStorage) {
  const saved = storage.getItem(recentKey);
  if (saved) {
    try {
      const paths = JSON.parse(saved);
      if (Array.isArray(paths)) return [...new Set(paths.filter(path => typeof path === 'string' && path))].slice(0, recentLimit);
    } catch {
      // Recover the last repository from the original storage format.
    }
  }
  const previous = storage.getItem(previousKey);
  return previous ? [previous] : [];
}

export function rememberRepository(path, storage = localStorage) {
  const paths = [path, ...recentRepositories(storage).filter(previous => previous !== path)].slice(0, recentLimit);
  storage.setItem(recentKey, JSON.stringify(paths));
}

function button(label, onClick) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.onclick = onClick;
  return element;
}

export function installRepositoryPicker(openRepository) {
  const get = id => document.getElementById(id);
  const dialog = get('repository-picker');
  const list = get('folder-list');
  const folderPath = get('folder-path');
  const status = get('folder-status');
  const up = get('folder-up');
  const current = get('open-current-folder');
  let directory;
  let request = 0;
  let opening = false;

  function message(text = '', error = false) {
    status.textContent = text;
    status.classList.toggle('error', error);
    status.hidden = !text;
  }

  async function open(path) {
    if (opening) return;
    opening = true;
    ++request;
    message('リポジトリを開いています…');
    try {
      await openRepository(path);
      dialog.close();
    } catch (error) {
      message(error.message, true);
    } finally {
      opening = false;
    }
  }

  function renderRecent() {
    const paths = recentRepositories();
    get('recent-repos').hidden = !paths.length;
    get('recent-list').replaceChildren(...paths.map(path => {
      const name = path.split(/[/\\]/).at(-1);
      const row = button(name, () => void open(path));
      row.className = 'folder-row recent-row';
      const location = document.createElement('span');
      location.className = 'recent-location';
      location.textContent = path;
      row.append(location);
      return row;
    }));
  }

  function render() {
    folderPath.textContent = directory?.path ?? '';
    up.disabled = !directory?.parent;
    current.hidden = !directory?.repository;
    list.replaceChildren(...(directory?.folders ?? []).map(folder => {
      const row = document.createElement('div');
      row.className = 'folder-row';
      const enter = button(folder.name, () => void browse(folder.path));
      enter.className = 'folder-name';
      row.append(enter);
      if (folder.repository) {
        const select = button('開く', () => void open(folder.path));
        select.setAttribute('aria-label', folder.name + ' を開く');
        row.append(select);
      }
      return row;
    }));
    list.scrollTop = 0;
  }

  async function browse(path) {
    if (opening) return;
    const id = ++request;
    const focusList = list.contains(document.activeElement);
    message('フォルダを読み込み中…');
    try {
      const query = path === undefined ? '' : '?' + new URLSearchParams({ path });
      const response = await fetch('/api/directories' + query);
      const result = await response.json();
      if (id !== request) return;
      if (!response.ok) throw new Error(result.error);
      directory = result;
      render();
      message(result.folders.length ? '' : '表示できるサブフォルダはありません。');
      if (focusList) list.focus();
    } catch (error) {
      if (id === request) message(error.message, true);
    }
  }

  function show() {
    if (dialog.open) return;
    renderRecent();
    dialog.showModal();
    void browse(directory?.path);
  }

  get('choose-repo').onclick = show;
  get('choose-repo-empty').onclick = show;
  get('folder-home').onclick = () => void browse();
  up.onclick = () => void browse(directory.parent);
  current.onclick = () => void open(directory.path);
  dialog.addEventListener('cancel', event => {
    if (opening) event.preventDefault();
  });
}
