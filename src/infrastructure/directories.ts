import { execFile } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { promisify } from 'node:util';
import { ReviewError } from '../application/review.ts';

const execFileAsync = promisify(execFile);

async function isGitFolder(path: string) {
  const marker = await stat(join(path, '.git')).catch(() => null);
  return Boolean(marker?.isDirectory() || marker?.isFile());
}

export function expandHomePath(requestedPath: string, home = homedir()) {
  if (requestedPath === '~') return home;
  if (requestedPath.startsWith('~/') || requestedPath.startsWith('~\\')) {
    return join(home, requestedPath.slice(2));
  }
  return requestedPath;
}

export async function browseDirectories(requestedPath?: string) {
  const home = homedir();
  const raw = requestedPath === undefined ? home : expandHomePath(requestedPath, home);
  const path = normalize(raw);
  if (!isAbsolute(path)) throw new ReviewError('フォルダの絶対パスを指定してください。');

  const items = await readdir(path, { withFileTypes: true }).catch(error => {
    const status = ['EACCES', 'EPERM'].includes(error.code) ? 403 : 404;
    throw new ReviewError(status === 403 ? 'このフォルダは読み取れません。' : 'フォルダが見つかりません。', status);
  });
  const folders = await Promise.all(items.filter(item => !item.name.startsWith('.') &&
    (item.isDirectory() || item.isSymbolicLink())).map(async item => {
    const child = join(path, item.name);
    if (item.isSymbolicLink() && !(await stat(child).catch(() => null))?.isDirectory()) return null;
    return { name: item.name, path: child, repository: await isGitFolder(child) };
  }));
  return {
    path,
    home,
    name: basename(path) || path,
    parent: dirname(path) === path ? null : dirname(path),
    repository: await isGitFolder(path),
    folders: folders.filter(folder => folder !== null).sort((a, b) =>
      Number(b.repository) - Number(a.repository) || a.name.localeCompare(b.name, undefined, { numeric: true })),
  };
}

export interface PickDirectoryResult {
  canceled: boolean;
  path: string | null;
  repository: boolean;
}

let activePickPromise: Promise<PickDirectoryResult> | null = null;

async function resolveExistingDirectory(candidate?: string): Promise<string> {
  if (!candidate) return '';
  const expanded = normalize(expandHomePath(candidate));
  if (!isAbsolute(expanded)) return '';
  const info = await stat(expanded).catch(() => null);
  return info?.isDirectory() ? expanded : '';
}

function stripTrailingSeparator(path: string): string {
  const normalized = normalize(path.trim());
  if (normalized.length > 1 && (normalized.endsWith('/') || normalized.endsWith('\\'))) {
    return normalized.slice(0, -1);
  }
  return normalized;
}

async function openNativeFolderDialog(initialDir: string): Promise<string | null> {
  if (process.platform === 'darwin') {
    const script = [
      'on run argv',
      '  set defaultPath to ""',
      '  if (count of argv) > 0 then set defaultPath to item 1 of argv',
      '  activate',
      '  try',
      '    if defaultPath is not "" then',
      '      try',
      '        set targetFolder to (POSIX file defaultPath) as alias',
      '        set chosen to choose folder with prompt "Git リポジトリのフォルダを選択" default location targetFolder',
      '      on error errMsg number errNum',
      '        if errNum is -128 then return ""',
      '        set chosen to choose folder with prompt "Git リポジトリのフォルダを選択"',
      '      end try',
      '    else',
      '      set chosen to choose folder with prompt "Git リポジトリのフォルダを選択"',
      '    end if',
      '    return POSIX path of chosen',
      '  on error number -128',
      '    return ""',
      '  end try',
      'end run',
    ].join('\n');
    const { stdout } = await execFileAsync('osascript', ['-e', script, '--', initialDir], {
      maxBuffer: 1024 * 1024,
    });
    const trimmed = stdout.trim();
    return trimmed ? stripTrailingSeparator(trimmed) : null;
  }

  if (process.platform === 'win32') {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$dialog.Description = "Git リポジトリのフォルダを選択"',
      'if ($env:KTDIF_PICK_INITIAL) { $dialog.SelectedPath = $env:KTDIF_PICK_INITIAL }',
      'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }',
    ].join('; ');
    const { stdout } = await execFileAsync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
      { env: { ...process.env, KTDIF_PICK_INITIAL: initialDir }, maxBuffer: 1024 * 1024 },
    );
    const trimmed = stdout.trim();
    return trimmed ? stripTrailingSeparator(trimmed) : null;
  }

  // Linux: try zenity, then kdialog
  for (const [cmd, args] of [
    ['zenity', ['--file-selection', '--directory', '--title=Git リポジトリのフォルダを選択', ...(initialDir ? [`--filename=${initialDir}/`] : [])]],
    ['kdialog', ['--getexistingdirectory', initialDir || homedir(), '--title', 'Git リポジトリのフォルダを選択']],
  ] as const) {
    try {
      const { stdout } = await execFileAsync(cmd, [...args], { maxBuffer: 1024 * 1024 });
      const trimmed = stdout.trim();
      return trimmed ? stripTrailingSeparator(trimmed) : null;
    } catch (error) {
      const err = error as NodeJS.ErrnoException & { code?: number | string };
      if (err.code === 'ENOENT') continue;
      // Non-zero exit code (typically 1) means the user canceled the dialog.
      if (typeof err.code === 'number') return null;
      throw error;
    }
  }
  throw new ReviewError('この環境ではネイティブのフォルダ選択ダイアログを開けません（zenity または kdialog が必要です）。', 501);
}

export async function pickDirectory(initialPath?: string): Promise<PickDirectoryResult> {
  if (activePickPromise) return activePickPromise;
  const run = (async (): Promise<PickDirectoryResult> => {
    const initialDir = await resolveExistingDirectory(initialPath);
    try {
      const chosen = await openNativeFolderDialog(initialDir);
      if (!chosen) {
        return { canceled: true, path: null, repository: false };
      }
      return {
        canceled: false,
        path: chosen,
        repository: await isGitFolder(chosen),
      };
    } catch (error) {
      if (error instanceof ReviewError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new ReviewError(`ファイラーを開けませんでした: ${message}`, 500);
    }
  })();
  activePickPromise = run;
  try {
    return await run;
  } finally {
    if (activePickPromise === run) activePickPromise = null;
  }
}
