import { baseName } from '../lib/diff';
import { KtdifLogoIcon } from './Icons';

interface EmptyStateProps {
  recentPaths: string[];
  onOpenPicker: () => void;
  onSelectRepo: (path: string) => void;
}

export function EmptyState({ recentPaths, onOpenPicker, onSelectRepo }: EmptyStateProps) {
  return (
    <div className="empty">
      <div className="empty-card">
        <span className="empty-mark" aria-hidden="true">
          <KtdifLogoIcon />
        </span>
        <h1>Kotlin の変更を PR 感覚でレビュー</h1>
        <p>
          ローカルの Git リポジトリを開いて、ブランチ間の差分や各コミットの変更を閲覧できます。
          変更前・変更後それぞれのリビジョンで Kotlin の定義へジャンプできます。
        </p>
        <button type="button" className="primary large" onClick={onOpenPicker}>
          リポジトリを選ぶ
        </button>

        {recentPaths.length > 0 && (
          <div className="empty-recent">
            <div className="empty-recent-title">最近開いたリポジトリ</div>
            <div className="empty-recent-list">
              {recentPaths.map(path => (
                <button
                  key={path}
                  type="button"
                  className="empty-recent-btn"
                  onClick={() => onSelectRepo(path)}
                >
                  <span>{baseName(path)}</span>
                  <span>{path}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
