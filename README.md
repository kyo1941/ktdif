# ktdif

ローカルの Git リポジトリを GitHub PR のような画面でレビューでき、**変更前・変更後それぞれのリビジョンで Kotlin LSP による定義ジャンプ・参照検索・型ホバー**が行えるローカルレビューアプリです。

AI エージェント（Claude Code / Codex 等）へレビュー指摘を Markdown で渡すワークフローにも合わせて設計されています。

---

## 主な機能

- **PR 比較（`base ← compare`）**
  - `merge-base` 基準の 3-dot diff を GitHub PR 風の `Files changed` / `Commits` タブで閲覧
  - Split / Unified 表示切替、ファイルツリー、ファイルごとの折りたたみ・**確認済み**チェック（差分ハッシュ基準でリロードや新コミットをまたいで維持し、差分が変わったファイルだけ自動で未確認に戻す）
  - **新コミット検知**: タブ表示中の定期チェック＋フォーカス復帰でブランチ更新を検知し、自動リロードせず通知バナーを表示。更新後は新規コミットと既存コミットの境界に赤い「新規」区切り線を表示
- **過去のコミット閲覧 & Git グラフ**
  - 左サイドバー上部で **履歴リスト / SVG コミットグラフ** を切替（ブランチ・タグ絞り込み、マージ線・ブランチバッジ表示に対応）
- **リビジョン厳密な Kotlin LSP ナビゲーション**
  - **左クリック**: 利用箇所なら定義へジャンプ、宣言箇所なら参照元一覧（ファイルグルーピング・Read/Write アイコン・書込のみ / import 除外フィルタ）を表示
  - **右クリック**: インターフェース・抽象クラス ↔ 実装（具体）・親の型（抽象）を自動切替
  - **ホバー**: Android Studio 風のシンタックスハイライト付き型・シグネチャ・KDoc ポップアップ
  - **バックグラウンド自動解析**: PR / コミット表示時に変更後 → 変更前の順で裏側で自動プリウォーム（自動 ON/OFF 切替・キャンセル対応）
- **AI 向けレビューコメント（PR 風）**
  - 行番号のクリックまたはドラッグで行範囲を指定してコメント作成（色付き diff 引用プレビュー付き）
  - Pending 中は編集可能。`Finish review` から `Comment` / `Request changes`＋Submit コメントを選び、Pending コメントのみを AI 向け Markdown として確定＆クリップボードへコピー
  - `Open` メニューからのスレッド直接ジャンプ、スレッドごとの Close / Reopen / 削除、一括「すべてClose」「すべて削除」
- **ブラウザ操作・快適 UI**
  - ブラウザの「戻る / 進む」（右サイドバーの定義ジャンプ履歴も含む）＋ルートでの誤離脱防止ダイアログ
  - 左右サイドバーの幅調整・開閉ショートカット、システム / ライト / ダークテーマ切替

---

## 動作要件

- **Node.js 24 以上**（Node ネイティブ TypeScript 実行を使用）
- **Git**
- **Kotlin LSP**（定義ジャンプ・参照検索・型ホバーを使う場合。Git 差分レビューだけなら不要）

---

## インストール & 使い方

### 1. セットアップ（`ktdif` コマンドとして使う）

```sh
git clone https://github.com/kyo1941/ktdif.git
cd ktdif
npm install
npm run build
npm link
```

これでどのディレクトリからでも `ktdif` コマンドで起動できます。コードを更新した場合は `npm run build` だけで反映されます（`npm link` を解除するときは `npm unlink -g ktdif`）。

### 2. 起動コマンド

```sh
# カレントディレクトリが Git リポジトリならそのまま開く（それ以外は前回開いたリポジトリ）
ktdif

# パスを指定して開く
ktdif ~/projects/my-kotlin-app

# ポートを指定してブラウザを自動起動せずに立ち上げる
ktdif --port 4200 --no-open
```

| オプション / 引数 | 説明 |
| --- | --- |
| `[path]` | 開く Git リポジトリのパス（省略時はカレントディレクトリが Git リポジトリなら自動オープン） |
| `-p, --port <number>` | 待ち受けポート番号（既定: `4173` / 環境変数 `KTDIF_PORT`） |
| `--no-open` | 起動時にブラウザを自動で開かない（環境変数 `KTDIF_NO_OPEN=1`） |
| `-v, --version` | バージョンを表示 |
| `-h, --help` | ヘルプを表示 |

既定ポート `4173` に固定しているため、ブラウザの `localStorage`（レビューコメント・確認済み状態・レイアウト設定）が起動のたびに失われません。

---

## 操作・ショートカット一覧

| 操作 | 動作 |
| --- | --- |
| Kotlin シンボルを **左クリック** | 定義へジャンプ / 宣言上なら参照元一覧を表示 |
| Kotlin シンボルを **右クリック** | 抽象 ↔ 具体（実装 / 親の型）へ移動 |
| Kotlin シンボルに **ホバー** | 型・シグネチャ・KDoc を表示（解析準備完了後） |
| 行番号を **クリック / ドラッグ** | 単一行・複数行範囲にレビューコメントを追加 |
| `⌘ + Enter`（コメント入力中） | コメントを追加 / 保存 / レビューを Submit & コピー |
| `⌘ + B`（Win/Linux: `Ctrl + B`） | 左サイドバーを開閉 |
| `⌘ + Option + B`（Win/Linux: `Ctrl + Alt + B`） | 右サイドバー（定義インスペクタ）を開閉 |
| `Esc` | 右サイドバー・ポップオーバー・トーストを閉じる |
| ブラウザの **戻る / 進む** | タブ・コミット・ブランチ・右サイドバー履歴を移動（先頭では確認ダイアログ表示） |

---

## Kotlin LSP のセットアップ

Kotlin の定義ジャンプ・参照検索・型ホバーには [JetBrains のスタンドアロン Kotlin LSP](https://github.com/Kotlin/kotlin-lsp#install-kotlin-lsp-cli) が必要です。

`ktdif` は次の優先順でサーバーの実行ファイルを探します：

1. 環境変数 `KTDIF_KOTLIN_LSP` に指定した絶対パス
2. リポジトリ内の `.local/kotlin-lsp/bin/intellij-server`
3. `PATH` 上の `kotlin-lsp`

初回解析時には対象コミットの一時 worktree 上で Gradle プロジェクトを取り込みます。**自分で信頼できるリポジトリのみ**で使用してください。Android プロジェクトでは `ANDROID_HOME`（または標準の Android SDK パス）と対象プロジェクトが必要とする JDK が参照されます。解析が完了するまでのあいだも Git の差分・履歴閲覧やコメント作成はそのまま行えます。

---

## 開発

```sh
# ビルドしてローカルサーバーを起動（ブラウザ自動オープンなし）
npm run dev

# フロントエンド HMR 開発（別ターミナルで API サーバーと Vite を併用）
npm start
npm run dev:ui

# 型チェック・テスト
npm run typecheck
npm test

# CLI から定義解決を直接確認するプローブ
npm run probe -- <repo> <ref> <path> '<ジャンプ元のシンボルで始まるテキスト>'
```

Gradle 取り込み時の LSP 通信ログを確認したい場合は `KTDIF_LSP_TRACE=1` を付けて起動します。

---

## プロジェクト構成

- `src/cli.ts` / `src/main.ts` — CLI 引数パース、サーバー起動、ブラウザ自動オープン
- `src/application/` — リポジトリ・差分・Kotlin ナビゲーション・Read/Write 解析のドメインロジック
- `src/infrastructure/` — Git コマンド、一時 worktree、Kotlin LSP JSON-RPC クライアント、ディレクトリ閲覧
- `src/http/` — ローカル HTTP API とビルド済みフロントエンド（`dist/public`）の配信
- `web/` — React 19 + TypeScript + Vite によるレビュー UI
- `test/` — Node テストランナー（`node --test`）によるユニット・結合テスト
