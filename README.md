# ktdif

ローカルの Git コミットを読み、差分の左右からそれぞれのリビジョンにある Kotlin の定義へ移動するレビューアプリです。

## 起動

Node.js 24 以上と Git が必要です。

```sh
npm run dev
```

[ローカルのレビュー画面](http://127.0.0.1:4173/) を開き、「リポジトリを選ぶ」からフォルダを辿って開きます。最近開いたリポジトリは5件まで表示されます。ブランチやタグをメニューで絞り込み、一覧からコミットを選べます。差分上の Kotlin の名前をクリックすると定義を開きます。マージコミットは最初の親と比較します。`KTDIF_PORT` でポートを変更できます。左サイドバーの右端と、コミット・変更ファイルの間の仕切りをドラッグすると、幅と上下の配分を調整できます。

Kotlin の定義ジャンプには [JetBrains のスタンドアロン Kotlin LSP](https://github.com/Kotlin/kotlin-lsp#install-kotlin-lsp-cli) が必要です。サーバーの実行ファイルを指定するには `KTDIF_KOTLIN_LSP` に絶対パスを設定します。未指定の場合は `.local/kotlin-lsp/bin/intellij-server`、次に PATH 上の `kotlin-lsp` を探します。

解析の初回には、対象コミットの一時クローンで Gradle を取り込みます。自分で信頼できるリポジトリで使用してください。Android プロジェクトでは `ANDROID_HOME` と、対象コミットの Gradle 構成が必要とする SDK・JDK が使用されます。解析が終わるまで Git の履歴と差分は閲覧できます。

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
- `src/http` はローカル API、`public` は差分と定義の表示を担当します。
