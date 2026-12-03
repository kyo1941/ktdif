import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { DirectoryListing } from '../api';
import { baseName } from '../lib/diff';

interface RepositoryPickerProps {
  open: boolean;
  recentPaths: string[];
  onClose: () => void;
  onSelectRepository: (path: string) => Promise<void>;
}

export function RepositoryPicker({ open, recentPaths, onClose, onSelectRepository }: RepositoryPickerProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const requestIdRef = useRef(0);

  const [directory, setDirectory] = useState<DirectoryListing | null>(null);
  const [message, setMessage] = useState('');
  const [isError, setIsError] = useState(false);
  const [opening, setOpening] = useState(false);

  const browse = useCallback(async (path?: string) => {
    const id = ++requestIdRef.current;
    const focusList = Boolean(listRef.current?.contains(document.activeElement));
    setMessage('フォルダを読み込み中…');
    setIsError(false);
    try {
      const result = await api.browseDirectories(path);
      if (id !== requestIdRef.current) return;
      setDirectory(result);
      setMessage(result.folders.length ? '' : '表示できるサブフォルダはありません。');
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
      void browse(directory?.path);
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const handleOpen = async (path: string) => {
    if (opening) return;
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
  };

  return (
    <dialog
      ref={dialogRef}
      className="repository-picker"
      aria-labelledby="repository-picker-title"
      onCancel={event => {
        if (opening) event.preventDefault();
        else onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="repository-picker-title">リポジトリを選ぶ</h2>
        <button type="button" className="ghost-btn" disabled={opening} onClick={onClose}>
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
                disabled={opening}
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
          <button type="button" className="ghost-btn" disabled={opening} onClick={() => void browse()}>
            ホーム
          </button>
          <button
            type="button"
            className="ghost-btn"
            disabled={opening || !directory?.parent}
            onClick={() => {
              if (directory?.parent) void browse(directory.parent);
            }}
          >
            上のフォルダ
          </button>
          {directory?.repository && (
            <button
              type="button"
              className="primary"
              disabled={opening}
              onClick={() => void handleOpen(directory.path)}
            >
              このリポジトリを開く
            </button>
          )}
        </div>

        <div className="folder-path">{directory?.path ?? ''}</div>
        {message && (
          <p className={`folder-status${isError ? ' error' : ''}`} role="status">
            {message}
          </p>
        )}

        <div ref={listRef} className="folder-list" tabIndex={-1}>
          {(directory?.folders ?? []).map(folder => (
            <div key={folder.path} className="folder-row">
              <button
                type="button"
                className="folder-name"
                disabled={opening}
                onClick={() => void browse(folder.path)}
              >
                {folder.name}
              </button>
              {folder.repository && (
                <button
                  type="button"
                  aria-label={`${folder.name} を開く`}
                  disabled={opening}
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
