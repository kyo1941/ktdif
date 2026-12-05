export interface ParsedPathSearch {
  targetDir: string;
  prefix: string;
}

export function formatDirectoryInput(dirPath: string): string {
  if (!dirPath) return '';
  if (dirPath === '/') return '/';
  return dirPath.endsWith('/') ? dirPath : `${dirPath}/`;
}

export function parsePathSearchInput(raw: string, currentDir: string, homeDir: string): ParsedPathSearch {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { targetDir: currentDir, prefix: '' };
  }
  if (trimmed === '~') {
    return { targetDir: homeDir || currentDir, prefix: '' };
  }

  let candidate = trimmed;
  if (trimmed.startsWith('~/') && homeDir) {
    candidate = `${homeDir.replace(/\/+$/, '')}${trimmed.slice(1)}`;
  } else if (!trimmed.startsWith('/')) {
    if (!trimmed.includes('/')) {
      return { targetDir: currentDir, prefix: trimmed };
    }
    candidate = `${formatDirectoryInput(currentDir || '/')}${trimmed}`;
  }

  const collapsed = candidate.replace(/\/+/g, '/');
  if (collapsed === '/') {
    return { targetDir: '/', prefix: '' };
  }
  if (collapsed.endsWith('/')) {
    return { targetDir: collapsed.slice(0, -1) || '/', prefix: '' };
  }
  const lastSlash = collapsed.lastIndexOf('/');
  const targetDir = lastSlash === 0 ? '/' : collapsed.slice(0, lastSlash);
  const prefix = collapsed.slice(lastSlash + 1);
  return { targetDir, prefix };
}

export function filterFoldersByPrefix<T extends { name: string }>(folders: T[], prefix: string): T[] {
  if (!prefix) return folders;
  const needle = prefix.toLowerCase();
  return folders.filter(folder => folder.name.toLowerCase().startsWith(needle));
}
