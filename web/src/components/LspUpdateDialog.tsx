import { useEffect, useRef, useState } from 'react';
import type { LspExpiry } from '../api';

interface LspUpdateDialogProps {
  expiry: LspExpiry;
  onClose: () => void;
  onRetry: () => void;
}

export function LspUpdateDialog({ expiry, onClose, onRetry }: LspUpdateDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pinned = expiry.cause.kind === 'pinned';
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(expiry.updateCommand);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="lsp-update-dialog"
      aria-labelledby="lsp-update-title"
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      onClick={event => {
        if (event.target === dialogRef.current) onClose();
      }}
    >
      <div className="lsp-update-box">
        <h2 id="lsp-update-title">Kotlin LSP の更新が必要です</h2>
        <p>
          Kotlin の解析に使う Kotlin LSP には使用期限があり、今の版は期限が切れて起動できません。
          {pinned
            ? '環境変数 KTDIF_KOTLIN_LSP で版が指定されているため、自動では更新していません。'
            : '最新版への自動更新を試みましたが、失敗しました。'}
        </p>
        {expiry.cause.kind === 'update-failed' && <p className="lsp-update-error">{expiry.cause.detail}</p>}
        <ol>
          <li>
            {pinned
              ? 'ターミナルで次のコマンドを実行し、最新版を入れます（数百 MB のダウンロード）。'
              : 'ネットワークなどを確認し、下の「もう一度更新する」を押します。それでも失敗する場合は、ターミナルで次のコマンドを実行します。'}
            <div className="lsp-update-command">
              <code>{expiry.updateCommand}</code>
              <button type="button" className="ghost-btn" onClick={() => void copyCommand()}>
                {copied ? 'コピーしました' : 'コピー'}
              </button>
            </div>
          </li>
          {pinned ? (
            <li>
              環境変数 <code>KTDIF_KOTLIN_LSP</code> で期限切れの LSP が指定されています。
              指定を外してから、ktdif を起動し直します。
            </li>
          ) : (
            <li>コマンドで更新した場合も、終わったら同じボタンで解析を再開できます。ktdif の再起動は不要です。</li>
          )}
        </ol>
        <p className="lsp-update-note">
          使用中: {expiry.server}
          <br />
          <a href="https://github.com/Kotlin/kotlin-lsp/releases" target="_blank" rel="noreferrer">Kotlin LSP のリリース一覧</a>
        </p>
        <div className="leave-dialog-actions">
          <button type="button" className="ghost-btn" onClick={onClose}>閉じる</button>
          {!pinned && (
            <button type="button" className="primary" onClick={onRetry}>もう一度更新する</button>
          )}
        </div>
      </div>
    </dialog>
  );
}
