import { useEffect, useRef, useState } from 'react';
import type { LspExpiry } from '../api';

interface LspUpdateDialogProps {
  expiry: LspExpiry;
  onClose: () => void;
  onReanalyze: () => void;
}

export function LspUpdateDialog({ expiry, onClose, onReanalyze }: LspUpdateDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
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
          最新版に更新すると、定義ジャンプやクラス図をまた使えます。
        </p>
        <ol>
          <li>
            ターミナルで次のコマンドを実行します。最新版のダウンロードから入れ替えまで行います（数百 MB）。
            <div className="lsp-update-command">
              <code>{expiry.updateCommand}</code>
              <button type="button" className="ghost-btn" onClick={() => void copyCommand()}>
                {copied ? 'コピーしました' : 'コピー'}
              </button>
            </div>
          </li>
          {expiry.pinned ? (
            <li>
              環境変数 <code>KTDIF_KOTLIN_LSP</code> で期限切れの LSP が指定されています。
              指定を外してから、ktdif を起動し直します。
            </li>
          ) : (
            <li>「更新しました」と表示されたら、下の「再解析する」を押します。ktdif の再起動は不要です。</li>
          )}
        </ol>
        <p className="lsp-update-note">
          使用中: {expiry.server}
          <br />
          <a href="https://github.com/Kotlin/kotlin-lsp/releases" target="_blank" rel="noreferrer">Kotlin LSP のリリース一覧</a>
        </p>
        <div className="leave-dialog-actions">
          <button type="button" className="ghost-btn" onClick={onClose}>閉じる</button>
          {!expiry.pinned && (
            <button type="button" className="primary" onClick={onReanalyze}>再解析する</button>
          )}
        </div>
      </div>
    </dialog>
  );
}
