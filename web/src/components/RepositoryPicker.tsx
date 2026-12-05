import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { api } from '../api';
import type { DirectoryListing } from '../api';
import { baseName } from '../lib/diff';
import { filterFoldersByPrefix, formatDirectoryInput, parsePathSearchInput } from '../lib/pathSearch';
import { FolderIcon } from './Icons';

interface RepositoryPickerProps {
  open: boolean;
  recentPaths: string[];
  onClose: () => void;
  onSelectRepository: (path: string) => Promise<void>;
}

export function RepositoryPicker({ open, recentPaths, onClose, onSelectRepository }: RepositoryPickerProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const requestIdRef = useRef(0);
  const browseTimerRef = useRef<number | null>(null);

  const [directory, setDirectory] = useState<DirectoryListing | null>(null);
  const [homeDir, setHomeDir] = useState('');
  const [pathInput, setPathInput] = useState('');
  const [message, setMessage] = useState('');
  const [isError, setIsError] = useState(false);
  const [opening, setOpening] = useState(false);
  const [picking, setPicking] = useState(false);

  const busy = opening || picking;

  const clearBrowseTimer = useCallback(() => {
    if (browseTimerRef.current !== null) {
      window.clearTimeout(browseTimerRef.current);
      browseTimerRef.current = null;
    }
  }, []);

  const browse = useCallback(async (
    path?: string,
    options: { syncInput?: boolean; silent?: boolean; afterMessage?: string } = {},
  ) => {
    const { syncInput = true, silent = false, afterMessage } = options;
    const id = ++requestIdRef.current;
    const focusList = Boolean(listRef.current?.contains(document.activeElement));
    if (!silent) {
      setMessage('フォルダを読み込み中…');
      setIsError(false);
    }
    try {
      const result = await api.browseDirectories(path);
      if (id !== requestIdRef.current) return;
      setDirectory(result);
      if (result.home) setHomeDir(result.home);
      if (syncInput) {
        setPathInput(formatDirectoryInput(result.path));
      }
      setMessage(afterMessage ?? '');
      setIsError(false);
      if (focusList) listRef.current?.focus();
    } catch (error) {
      if (id !== requestIdRef.current) return;
      setMessage(error instanceof Error ? error.message : String(error));
      setIsError(true);
    }
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
      clearBrowseTimer();
      void browse(directory?.path, { syncInput: true });
      window.requestAnimationFrame(() => {
        const input = inputRef.current;
        if (input) {
          input.focus();
          const len = input.value.length;
          input.setSelectionRange(len, len);
        }
      });
    } else {
      clearBrowseTimer();
      if (dialog.open) dialog.close();
    }
  }, [open]);

  useEffect(() => () => clearBrowseTimer(), [clearBrowseTimer]);

  const parsedInput = useMemo(
    () => parsePathSearchInput(pathInput, directory?.path ?? homeDir, homeDir),
    [directory?.path, homeDir, pathInput],
  );

  const filteredFolders = useMemo(() => {
    if (!directory) return [];
    if (parsedInput.targetDir && parsedInput.targetDir !== directory.path) {
      return [];
    }
    return filterFoldersByPrefix(directory.folders, parsedInput.prefix);
  }, [directory, parsedInput.prefix, parsedInput.targetDir]);

  const handleOpen = useCallback(async (path: string) => {
    if (opening) return;
    clearBrowseTimer();
    setOpening(true);
    ++requestIdRef.current;
    setMessage('リポジトリを開いています…');
    setIsError(false);
    try {
      await onSelectRepository(path);
      onClose();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      setIsError(true);
    } finally {
      setOpening(false);
    }
  }, [clearBrowseTimer, onClose, onSelectRepository, opening]);

  const handlePathInputChange = (nextValue: string) => {
    setPathInput(nextValue);
    clearBrowseTimer();
    const nextParsed = parsePathSearchInput(nextValue, directory?.path ?? homeDir, homeDir);
    if (!nextParsed.targetDir) return;
    if (nextParsed.targetDir === directory?.path) {
      if (isError || message) {
        setMessage('');
        setIsError(false);
      }
      return;
    }
    browseTimerRef.current = window.setTimeout(() => {
      browseTimerRef.current = null;
      void browse(nextParsed.targetDir, { syncInput: false, silent: true });
    }, 120);
  };

  const handlePathKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (busy) return;
    if (event.key === 'Tab' && parsedInput.prefix && filteredFolders.length > 0) {
      event.preventDefault();
      clearBrowseTimer();
      const top = filteredFolders[0];
      void browse(top.path, { syncInput: true });
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      clearBrowseTimer();
      if (!parsedInput.prefix && directory && parsedInput.targetDir === directory.path) {
        if (directory.repository) {
          void handleOpen(directory.path);
        }
        return;
      }
      if (parsedInput.targetDir && parsedInput.targetDir !== directory?.path) {
        void browse(parsedInput.targetDir, { syncInput: false, silent: false });
        return;
      }
      const exact = filteredFolders.find(
        folder => folder.name.toLowerCase() === parsedInput.prefix.toLowerCase(),
      );
      const target = exact ?? (filteredFolders.length === 1 ? filteredFolders[0] : null);
      if (!target) return;
      if (target.repository) {
        void handleOpen(target.path);
      } else {
        void browse(target.path, { syncInput: true });
      }
    }
  };

  const handlePickFromFiler = async () => {
    if (busy) return;
    clearBrowseTimer();
    setPicking(true);
    setMessage('ファイラーでフォルダを選択中…');
    setIsError(false);
    try {
      const result = await api.pickDirectory(parsedInput.targetDir || directory?.path);
      if (result.canceled || !result.path) {
        setMessage('');
        return;
      }
      setPicking(false);
      if (result.repository) {
        await handleOpen(result.path);
      } else {
        await browse(result.path, {
          syncInput: true,
          afterMessage: '選択したフォルダは Git リポジトリではないため、中のフォルダを表示しています。',
        });
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      setIsError(true);
    } finally {
      setPicking(false);
    }
  };

  const statusText = useMemo(() => {
    if (message) return message;
    if (!directory) return '';
    if (parsedInput.targetDir && parsedInput.targetDir !== directory.path) {
      return 'フォルダを読み込み中…';
    }
    if (directory.folders.length === 0) {
      return '表示できるサブフォルダはありません。';
    }
    if (parsedInput.prefix && filteredFolders.length === 0) {
      return `「${parsedInput.prefix}」に前方一致するフォルダはありません。`;
    }
    return '';
  }, [directory, filteredFolders.length, message, parsedInput.prefix, parsedInput.targetDir]);

  const prefixLen = parsedInput.prefix.length;

  return (
    <dialog
      ref={dialogRef}
      className="repository-picker"
      aria-labelledby="repository-picker-title"
      onCancel={event => {
        if (busy) event.preventDefault();
        else onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="repository-picker-title">リポジトリを選ぶ</h2>
        <button type="button" className="ghost-btn" disabled={busy} onClick={onClose}>
          閉じる
        </button>
      </div>

      {recentPaths.length > 0 && (
        <section className="recent-repos">
          <h3>最近開いたリポジトリ</h3>
          <div className="folder-list">
            {recentPaths.map(path => (
              <button
                key={path}
                type="button"
                className="folder-row recent-row"
                disabled={busy}
                onClick={() => void handleOpen(path)}
              >
                <span>{baseName(path)}</span>
                <span className="recent-location">{path}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="browse-folders" aria-label="ローカルのフォルダ">
        <div className="folder-toolbar">
          <button
            type="button"
            className="ghost-btn"
            disabled={busy}
            onClick={() => {
              clearBrowseTimer();
              void browse(undefined, { syncInput: true });
            }}
          >
            ホーム
          </button>
          <button
            type="button"
            className="ghost-btn"
            disabled={busy || !directory?.parent}
            onClick={() => {
              if (directory?.parent) {
                clearBrowseTimer();
                void browse(directory.parent, { syncInput: true });
              }
            }}
          >
            上のフォルダ
          </button>
          {directory?.repository && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void handleOpen(directory.path)}
            >
              このリポジトリを開く
            </button>
          )}
        </div>

        <div className="folder-path-bar">
          <input
            ref={inputRef}
            type="text"
            className="folder-path-input"
            value={pathInput}
            placeholder="パスを入力して前方一致で検索（例: ~/work/）"
            aria-label="フォルダパスで検索"
            spellCheck={false}
            autoComplete="off"
            disabled={busy}
            onChange={event => handlePathInputChange(event.target.value)}
            onKeyDown={handlePathKeyDown}
          />
          <button
            type="button"
            className="folder-filer-btn"
            title="ファイラーでフォルダを選ぶ"
            aria-label="ファイラーでフォルダを選ぶ"
            disabled={busy}
            onClick={() => void handlePickFromFiler()}
          >
            <FolderIcon />
          </button>
        </div>

        {statusText && (
          <p className={`folder-status${isError ? ' error' : ''}`} role="status">
            {statusText}
          </p>
        )}

        <div ref={listRef} className="folder-list" tabIndex={-1}>
          {filteredFolders.map(folder => (
            <div key={folder.path} className="folder-row">
              <button
                type="button"
                className="folder-name"
                disabled={busy}
                onClick={() => {
                  clearBrowseTimer();
                  void browse(folder.path, { syncInput: true });
                }}
              >
                {prefixLen > 0 ? (
                  <>
                    <mark className="folder-match-prefix">{folder.name.slice(0, prefixLen)}</mark>
                    {folder.name.slice(prefixLen)}
                  </>
                ) : (
                  folder.name
                )}
              </button>
              {folder.repository && (
                <button
                  type="button"
                  aria-label={`${folder.name} を開く`}
                  disabled={busy}
                  onClick={() => void handleOpen(folder.path)}
                >
                  開く
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    </dialog>
  );
}
