import type { RepoSession, ReviewMode, ThemeChoice } from '../api';
import type { PullRequestList } from '../hooks/usePullRequests';
import type { KotlinTarget, RevisionAnalysisState } from '../hooks/useAnalysis';
import { baseName, shortSha } from '../lib/diff';
import {
  CaretDownIcon,
  CommitIcon,
  KtdifLogoIcon,
  MonitorIcon,
  MoonIcon,
  PullRequestIcon,
  RepoIcon,
  SunIcon,
} from './Icons';
import { PullRequestMenu } from './PullRequestMenu';

interface TopbarProps {
  repo: RepoSession | null;
  mode: ReviewMode;
  theme: ThemeChoice;
  analysisTargets: KotlinTarget[];
  analysisStates: Record<string, RevisionAnalysisState>;
  autoWarm: boolean;
  analysisApiError: string;
  warmPending: boolean;
  statusSynced: boolean;
  pullRequests: PullRequestList;
  shownPullRequest: number | null;
  onPullRequestsShown: () => void;
  onSelectPullRequest: (number: number) => void;
  onOpenRepoPicker: () => void;
  onModeChange: (mode: ReviewMode) => void;
  onWarmNow: () => void;
  onToggleAutoWarm: () => void;
  onThemeChange: (theme: ThemeChoice) => void;
}

export function Topbar({
  repo,
  mode,
  theme,
  analysisTargets,
  analysisStates,
  autoWarm,
  analysisApiError,
  warmPending,
  statusSynced,
  pullRequests,
  shownPullRequest,
  onPullRequestsShown,
  onSelectPullRequest,
  onOpenRepoPicker,
  onModeChange,
  onWarmNow,
  onToggleAutoWarm,
  onThemeChange,
}: TopbarProps) {
  const analysisDisplay = (() => {
    if (!repo || !analysisTargets.length) return null;
    if (!statusSynced) {
      return {
        dotClass: 'analysis-dot',
        label: autoWarm ? 'Kotlin 解析を準備中…' : 'Kotlin 状態を確認中…',
        steps: null,
        title: '解析ステータスを確認しています…',
        clickable: false,
      };
    }
    const items = analysisTargets.map(target => ({
      ...target,
      ...(analysisStates[target.revision] ?? { status: 'idle' as const, detail: '', step: 0, totalSteps: 4, stage: '' }),
    }));
    const active = items.filter(i => i.status === 'preparing' || i.status === 'queued');
    const ready = items.filter(i => i.status === 'ready');
    const errored = items.filter(i => i.status === 'error');

    const tooltipLines = items.map(item => {
      const total = item.totalSteps ?? 4;
      const preparingText = item.step
        ? `${item.step}/${total} ${item.stage || ''}${item.detail ? ` (${item.detail})` : ''}`.trim()
        : (item.detail || '解析中…');
      const text = {
        idle: '未解析',
        queued: '待機中（前のリビジョンの Gradle 取り込み完了待ち）',
        preparing: preparingText,
        ready: '準備完了',
        error: item.detail || '解析エラー',
      }[item.status];
      return `${item.label} (${shortSha(item.revision)}): ${text}`;
    });

    if (active.length) {
      return {
        dotClass: 'analysis-dot spinning',
        label: '',
        steps: items.map(item => {
          const total = item.totalSteps ?? 4;
          let text: string;
          if (item.status === 'preparing') {
            text = `${item.step ?? 1}/${total} ${item.stage || '準備中'}`;
          } else if (item.status === 'queued') {
            text = '待機中';
          } else if (item.status === 'ready') {
            text = '完了';
          } else if (item.status === 'error') {
            text = 'エラー';
          } else {
            text = '未解析';
          }
          return {
            revision: item.revision,
            label: item.label,
            status: item.status,
            text,
          };
        }),
        title: tooltipLines.join('\n'),
        clickable: false,
      };
    }
    if (ready.length === items.length) {
      return {
        dotClass: 'analysis-dot ready',
        label: 'Kotlin 準備完了',
        steps: null,
        title: tooltipLines.join('\n') + '\nシンボルをクリックして定義へジャンプできます',
        clickable: false,
      };
    }
    if (ready.length > 0) {
      const readyLabel = ready.map(i => i.label).join('・');
      if (warmPending) {
        return {
          dotClass: 'analysis-dot ready',
          label: `${readyLabel} 準備完了 · もう一方を準備中…`,
          steps: null,
          title: tooltipLines.join('\n'),
          clickable: false,
        };
      }
      return {
        dotClass: 'analysis-dot ready',
        label: `${readyLabel} 準備完了${errored.length ? ' · 一部エラー' : ' · もう一方を解析'}`,
        steps: null,
        title: tooltipLines.join('\n') + '\nクリックして未解析側を解析',
        clickable: true,
      };
    }
    if (errored.length) {
      return {
        dotClass: 'analysis-dot error',
        label: 'Kotlin 解析エラー · 再試行',
        steps: null,
        title: tooltipLines.join('\n') + '\nクリックして再試行',
        clickable: true,
      };
    }
    if (analysisApiError) {
      return {
        dotClass: 'analysis-dot error',
        label: analysisApiError,
        steps: null,
        title: 'サーバーを再起動（npm run dev）すると自動解析とステータス表示が有効になります',
        clickable: true,
      };
    }
    if (warmPending) {
      return {
        dotClass: 'analysis-dot',
        label: 'Kotlin 解析を準備中…',
        steps: null,
        title: tooltipLines.join('\n'),
        clickable: false,
      };
    }
    return {
      dotClass: 'analysis-dot',
      label: 'Kotlin 未解析 · 今すぐ解析',
      steps: null,
      title: tooltipLines.join('\n') + '\nクリックしてバックグラウンド解析を開始',
      clickable: true,
    };
  })();

  return (
    <header className="topbar">
      <div className="topbar-left">
        <a href="/" className="brand">
          <span className="mark" aria-hidden="true">
            <KtdifLogoIcon />
          </span>
          <span className="brand-name">ktdif</span>
        </a>
        <span className="topbar-sep" aria-hidden="true">/</span>
        <button type="button" className="repo-trigger" onClick={onOpenRepoPicker}>
          <RepoIcon />
          <span className="repo-name" title={repo?.root ?? ''}>
            {repo ? baseName(repo.root) : 'リポジトリを選ぶ'}
          </span>
          <CaretDownIcon />
        </button>
      </div>

      {repo && (
        <div className="segmented" role="tablist" aria-label="レビューモード">
          <PullRequestMenu
            pullRequests={pullRequests}
            shownNumber={shownPullRequest}
            onOpen={onPullRequestsShown}
            onSelect={onSelectPullRequest}
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'pr'}
              className={`segmented-btn${mode === 'pr' ? ' active' : ''}`}
              onClick={() => onModeChange('pr')}
            >
              <PullRequestIcon />
              PR 比較
              <CaretDownIcon />
            </button>
          </PullRequestMenu>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'commit'}
            className={`segmented-btn${mode === 'commit' ? ' active' : ''}`}
            onClick={() => onModeChange('commit')}
          >
            <CommitIcon />
            過去のコミット
          </button>
        </div>
      )}

      <div className="topbar-right">
        {analysisDisplay && (
          <div className="analysis-control">
            <button
              type="button"
              className={`analysis-pill${analysisDisplay.steps ? ' has-steps' : ''}`}
              title={analysisDisplay.title}
              onClick={() => {
                if (analysisDisplay.clickable) onWarmNow();
              }}
            >
              <span className={analysisDisplay.dotClass} aria-hidden="true" />
              {analysisDisplay.steps ? (
                <span className="analysis-steps">
                  {analysisDisplay.steps.map((item, idx) => (
                    <span key={item.revision} className={`analysis-step-item is-${item.status}`}>
                      {idx > 0 && <span className="analysis-step-sep" aria-hidden="true">·</span>}
                      <span className="analysis-step-side">{item.label}</span>
                      <span className="analysis-step-text">{item.text}</span>
                    </span>
                  ))}
                </span>
              ) : (
                <span>{analysisDisplay.label}</span>
              )}
            </button>
            <button
              type="button"
              className="analysis-toggle"
              aria-pressed={autoWarm}
              title="PR・コミット表示時に裏で Kotlin / Gradle を自動解析する"
              onClick={onToggleAutoWarm}
            >
              {autoWarm ? '自動: ON' : '自動: OFF'}
            </button>
          </div>
        )}

        <div className="segmented small theme-switch" role="group" aria-label="カラーテーマ">
          <button
            type="button"
            className={`segmented-btn theme-btn${theme === 'system' ? ' active' : ''}`}
            aria-pressed={theme === 'system'}
            title="システム設定に合わせる"
            aria-label="システム設定に合わせる"
            onClick={() => onThemeChange('system')}
          >
            <MonitorIcon />
          </button>
          <button
            type="button"
            className={`segmented-btn theme-btn${theme === 'light' ? ' active' : ''}`}
            aria-pressed={theme === 'light'}
            title="ライトテーマ"
            aria-label="ライトテーマ"
            onClick={() => onThemeChange('light')}
          >
            <SunIcon />
          </button>
          <button
            type="button"
            className={`segmented-btn theme-btn${theme === 'dark' ? ' active' : ''}`}
            aria-pressed={theme === 'dark'}
            title="ダークテーマ"
            aria-label="ダークテーマ"
            onClick={() => onThemeChange('dark')}
          >
            <MoonIcon />
          </button>
        </div>
      </div>
    </header>
  );
}
