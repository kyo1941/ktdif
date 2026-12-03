# ktdif

ローカルの Git コミットを読み、差分の左右からそれぞれのリビジョンにある Kotlin の定義へ移動するレビューアプリです。

## 起動

Node.js 24 以上と Git が必要です。

```sh
npm install
npm run dev
```

フロントエンドのホットリロード開発を行う場合は、別ターミナルで `npm start`（API サーバー）と `npm run dev:ui`（Vite）を併用できます。型チェックは `npm run typecheck` です。

[ローカルのレビュー画面](http://127.0.0.1:4173/) を開き、「リポジトリを選ぶ」からフォルダを辿って開きます。最近開いたリポジトリは5件まで表示されます。「PR 比較」では `base ← compare` ブランチ間の差分（merge-base 基準）と含まれるコミット一覧を、「コミット」では履歴から任意のコミットを閲覧できます。変更ファイルは PR の Files changed 風に縦に並べて表示され、左側のファイルツリーからのジャンプ、Split / Unified 切り替え、ファイルごとの折りたたみ・確認済みチェックに対応しています。差分上の Kotlin の名前をクリックすると、右側の定義インスペクタにそのリビジョンの定義を開きます。マージコミットは最初の親と比較します。`KTDIF_PORT` でポートを変更できます。サイドバーや定義インスペクタの仕切りはドラッグで調整でき、ページを再読み込みしても前回の状態と仕切りの位置を復元します。

Kotlin の定義ジャンプには [JetBrains のスタンドアロン Kotlin LSP](https://github.com/Kotlin/kotlin-lsp#install-kotlin-lsp-cli) が必要です。サーバーの実行ファイルを指定するには `KTDIF_KOTLIN_LSP` に絶対パスを設定します。未指定の場合は `.local/kotlin-lsp/bin/intellij-server`、次に PATH 上の `kotlin-lsp` を探します。

解析の初回には、対象コミットの一時クローンで Gradle を取り込みます。自分で信頼できるリポジトリで使用してください。Kotlin ファイルを含む PR やコミットを開くと、デフォルトでは裏側で変更後→変更前の順に自動解析が始まり、ヘッダー右上のステータス表示から進捗確認や自動解析の ON/OFF 切替ができます。Android プロジェクトでは `ANDROID_HOME` と、対象コミットの Gradle 構成が必要とする SDK・JDK が使用されます。解析が終わるまで Git の履歴と差分は閲覧できます。

## 解析の確認

```sh
npm test
npm run probe -- <repo> <ref> <path> '<ジャンプ元のシンボルで始まるテキスト>'
```

`probe` は、指定テキストが最初に現れる位置から定義を問い合わせ、リビジョン、ファイル、位置、対象行を JSON で出力します。Gradle の取り込みを調べるには `KTDIF_LSP_TRACE=1` を設定します。

初版の定義表示は、選択したコミットに収録されたファイルが対象です。生成ソース・外部ライブラリ・`expect` からプラットフォーム別の `actual` を選ぶ操作は対象外です。

## 構成

- `src/application` はリポジトリと定義検索のインターフェースを定義し、差分座標とコミットの対応を管理します。
- `src/infrastructure` は Git、コミットごとの一時 worktree、Kotlin LSP の通信を実装します。
- `src/http` はローカル API とビルド済みフロントエンド（`dist/public`）の配信、`web` は React + TypeScript + Vite によるレビュー UI を担当します。
