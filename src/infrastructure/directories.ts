import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { ReviewError } from '../application/review.ts';

async function isGitFolder(path: string) {
  const marker = await stat(join(path, '.git')).catch(() => null);
  return Boolean(marker?.isDirectory() || marker?.isFile());
}

export async function browseDirectories(requestedPath?: string) {
  const home = homedir();
  const path = normalize(requestedPath ?? home);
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
    name: basename(path) || path,
    parent: dirname(path) === path ? null : dirname(path),
    repository: await isGitFolder(path),
    folders: folders.filter(folder => folder !== null).sort((a, b) =>
      Number(b.repository) - Number(a.repository) || a.name.localeCompare(b.name, undefined, { numeric: true })),
  };
}
