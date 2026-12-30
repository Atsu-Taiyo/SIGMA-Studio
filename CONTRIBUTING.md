# 開発と検証

Node.js 24 と pnpm 11.1.2 を使います。依存はリポジトリのルートでインストールしてください。

```sh
pnpm install --frozen-lockfile
pnpm run dev
```

npmで使っていた作業ツリーを移行するときは、起動中の開発サーバーを止め、ルートと各workspaceの `node_modules` を作業ツリー外へ退避してからインストールします。npmで作った依存フォルダーが残ると、TikZが異なる版のHTMLパーサーを読み込むことがあります。

依存の実体はpnpmの共通storeへ保存し、`packageImportMethod: hardlink` で各worktreeから共有します。
macOSでは `pnpm store path` が `~/Library/pnpm/store/v11` を指すことを確認してください。
別の場所を指す場合は `pnpm config set --global store-dir ~/Library/pnpm/store` で指定します。
Electronの配布・ネイティブモジュール検査と既存の型参照を保つため、`nodeLinker: hoisted` を使います。
lint用のTypeScript APIは5.9.3を使い、各workspaceの型検査にはそれぞれの `package.json` で指定したTypeScript 7を使います。実際の解決バージョンは `pnpm-lock.yaml` を確認してください。
`.pnpmfile.cjs` はlintツールのpeerだけを5.9.3へ固定します。
容量を比較するときは `node scripts/measure-dependency-storage.mjs <node_modulesのパス...>` を使えます。
同じinodeは1回だけ数え、外部hardlink分を別に表示します。APFS cloneの物理共有量はstatからは分かりません。
pnpm 11の設定は `pnpm-workspace.yaml` に置き、`.npmrc` は追加しません。
Orcaの新規worktreeでは `orca.yaml` の `scripts.setup` がfrozen installを実行します。

## ワークスペースの依存更新

依存の更新後はルートで `pnpm run lockfile:refresh` を実行し、`pnpm install --frozen-lockfile` で再現性を確認します。
全ワークスペースを含めて更新し、個別のpnpm-lock.yamlは作りません。
`pnpm run lockfile:check` はインストール後に実行し、ワークスペース・リンク・必須依存の欠落を検出します。
CIではインストール前にElectronの固定バージョンを検査し、インストール後にロックファイル全体を検査します。

Dependabotの `exclude-paths` でルートのワークスペースのpackage.jsonを除外しないでください。
除外するとlockfileの再生成からもその依存グラフが失われます。
React 18検証用fixtureとReact 19の実アプリ・サンプルを共存させるため、Reactとその型の
メジャー更新のみ `ignore` で止め、マイナー・パッチ更新は許可しています。

## デスクトップ版をホットリロードで開発する

```sh
mise exec -- pnpm run electron:dev
```

Node.js 24を既に使っている環境では `pnpm run electron:dev` だけで起動できます。
専用のNext.js開発サーバーを空きポートの `127.0.0.1` に立ち上げ、Electronで開きます。
画面・CSSはFast Refreshで反映され、main / preload / MCPの依存ソースはesbuildで監視されます。
ビルド成功時だけ、アプリの通常の保存・終了処理を通して再起動します。
終了をキャンセルした場合は開発を継続し、次の変更時に再起動を再要求します。
ビルドエラー時は現在のアプリを残すので、エラーを直して保存してください。

開発用データの既定保存先はリポジトリ内の `tmp/desktop-dev-profile` です。
インストール済みアプリの教材とは分離され、再起動後も残ります。
別の保存先は `SIGMA_STUDIO_USER_DATA_DIR` で指定できます。
Next.jsの生成物は `.next-electron` に分け、通常のブラウザ開発サーバーと分離します。
Ctrl+Cまたはアプリの終了で、管理している開発サーバーと監視処理も終了します。
配布版以外の通常起動 (`electron:dev`・`electron:preview`) では、ウィンドウを表示しても
フォーカスは奪いません。操作するときはウィンドウをクリックしてください。
自動テスト・検証（`playwright.electron.config.ts`・`playwright.config.ts`・`layout:audit`・
`docs:shots`・`figma:record`・`verify-sigma-studio`）では、バックグラウンドモード
(`SIGMA_HEADLESS=1` / `SIGMA_BACKGROUND_TEST=1` / `SIGMA_STUDIO_LAUNCH_HIDDEN=1` / `--headless` /
`--background-test`。未パッケージ実行時は `PLAYWRIGHT=1` / `NODE_ENV=test` でも有効) で起動します。macOS では起動直後に
`app.setActivationPolicy("accessory")` と Dock 非表示を行い、すべてのウィンドウを `show: false`・
`paintWhenInitiallyHidden: true` のまま保つため、Dock アイコンもウィンドウも出ず作業中の
フォーカスを奪いません。Playwright 側の CDP `Emulation.setFocusEmulationEnabled` で DOM フォーカスを
維持するため、操作とスクリーンショットはそのまま通ります。配布版 `Sigma Studio.app` の直接検証でも
`open -a` は使わず `SIGMA_HEADLESS=1` または `--headless` を付けて実行してください。
画面を見ながらデバッグしたいときだけ `SIGMA_SHOW_WINDOW=1` または `SIGMA_STUDIO_LAUNCH_HIDDEN=0`
（`sv launch --show`）を指定します。

配布版と同じ静的ファイル読み込みを確認する場合は `pnpm run electron:preview` を使います。
このコマンドは通常のアプリ保存先を使うため、調査時は `SIGMA_STUDIO_USER_DATA_DIR` で
複製したデータの保存先を指定してください。配布用の `electron:dist:*` は従来どおりです。

文書の正本は SigmaDoc JSON です。編集DOM、Tiptap JSON、SVGは派生表現として扱います。
責務と依存方向は [Architecture](docs/architecture.md)、過去の不具合から得た制約は
[MISS.md](MISS.md) を参照してください。見た目・操作・保存形式の変更と、内部構造の整理は、
レビューでそれぞれの影響が分かるように説明します。
変更先の案内は [AGENTS.md](AGENTS.md) にあります。PDFを変更するときは
[PDFの描画・出力契約](docs/pdf-parity-architecture.md) を確認してください。

## 変更を検証する

まず変更した責務のテストを実行します。追加引数は対象workspaceへ直接渡します。

```sh
pnpm --filter @sigma-studio/desktop run test src/features/drawing/graph3d-vector.test.ts
```

全体の基本チェックは次の通りです。初回の型検査ではNext.jsの生成型も用意します。

```sh
pnpm --filter @sigma-studio/desktop exec next typegen
pnpm run typecheck
pnpm run lint
pnpm run test
pnpm run test:scripts
pnpm run version:check
pnpm run build
pnpm run electron:build
```

単体テストには純粋関数の入出力、実ストアの一時ディレクトリを使った永続化、DOMでのイベント配線、
依存境界の検査があります。テストのためだけに本番と別の処理や設定を複製せず、実際の境界へ入力します。
既存の振る舞いを整理するときは、変更前の失敗と変更による失敗を分けて確認してください。
依存境界の検査には `apps/desktop/tests/helpers/source-dependencies.ts` の共有AST解析を使います。
相対pathとaliasの解決、再export、動的importも検査対象です。新しい正規表現scannerを増やさず、
境界の変更は対応するarchitectureテストにも反映します。

ブラウザでしか分からない選択・フォーカス・貼り付け・ページ配置は該当するPlaywrightテストを実行します。
Playwright で選定された検査と実行結果の照合は [実行証跡の確認](docs/playwright-evidence.md) を参照してください。

Web版もデスクトップ版と同じフォントメニューを使います。PC版Chrome / Edge等のLocal Font Access対応環境では、
メニューの「このPCのフォントを使う」からブラウザのアクセス許可を与えると、OSにインストールされた書体を選べます。
HTTPSまたはlocalhostが必要です。起動・フォーカス復帰時には許可済みの場合だけ一覧を再取得し、勝手に許可を求めません。
一覧はメモリにだけ保持し、フォント本体は読み取り・アップロードしません。文書には既存の書体指定だけを保存します。
非対応・拒否・読み取り失敗時も既存のフォントメニューを維持し、アクセス状態をメニュー内に表示します。
共有相手に同じ書体が入っていなければ代替書体になるため、OSフォントへのアクセスだけで端末間の紙面一致は保証されません。
実OSフォントでの描画・IndexedDB保存・再読込と、権限取り消しは `tests/e2e/browser-local-fonts.spec.ts` で確認します。

### ブラウザの試験を動かす

画面をブラウザで動かす `tests/e2e` の流し方です。いつ全件が走り、手元で何を流すかは [テスト・検証戦略](docs/testing-strategy.md) にあります。

```sh
pnpm --filter @sigma-studio/desktop exec playwright install chromium
pnpm --filter @sigma-studio/desktop run test:e2e tests/e2e/body-block-paste.spec.ts
```

通常はテスト設定が開発サーバーを起動します。別のサーバーを検査する場合は
`SIGMA_STUDIO_E2E_BASE_URL` にURLを指定します。永続化や印刷を変えた場合は、
表示だけでなく保存されたSigmaDoc、再読込、印刷結果まで確認します。

CIの [Browser](.github/workflows/browser.yml) は、全件を4つに分けて実行します (1つ8〜13分)。枝を選んですぐ流すには
`gh workflow run browser.yml --ref <枝>` を使います。
手元で同じ条件にするには、`pnpm --filter @sigma-studio/desktop run perf:build` の後に
`pnpm --filter @sigma-studio/desktop run test:e2e:export --perf-build --workers=4` を実行します (ファイル名や `ファイル名:行番号` を足すと絞れます)。
計測つきのビルドを使うのは、描き直しや測り直しの回数を見るテストがあり、配布と同じビルドでは数が出ないからです。
一部のファイルは、配布と同じビルドでも実行します (一覧は [Checks](.github/workflows/checks.yml) の「Editable TeX compiled with LuaLaTeX」ジョブの最後)。
CIでは、落ちた試験を1回だけ流し直し、1回目に落ちたものの名前を「Browser tests」の要約に出します。扱い方と、落ちた回の画面の記録の見方、
流し直しをやめる条件は [まれに落ちる試験](apps/desktop/tests/e2e/unsteady.md) にあります。

## 共有教材専用のWeb版

`pnpm run web:build` は、Electron版と同じEditorShellとYjsの履歴を使う共有教材専用の静的画面を作ります。
`pnpm run web:preview` は `apps/web/worker.mjs` をローカルのCloudflare Workersで実行します。
`apps/web/.dev.vars.example` を `.dev.vars` へ複製し、Electron版と同じ共有API・Supabaseの接続先と公開キー、
サイト自身の `APP_ORIGIN`、32バイト以上のランダムな `SESSION_SECRET` を設定してください。
本番では `SESSION_SECRET` をWorker Secretに置きます。認証トークンは暗号化したHttpOnly Cookieで保持し、
フロントエンドのJavaScriptやlocalStorageへ渡しません。Web用Workerは既存の共有バックエンドへ本人の権限で中継します。

Supabaseの許可済みRedirect URLへ `${APP_ORIGIN}/auth/callback/web` を追加する必要があります。
ログインのstateを戻すため、同じパスの `${APP_ORIGIN}/auth/callback/web?state=*` も許可します。
既存のElectron用ループバックURLとSite URLは保持してください。
Web版の一覧には、ログイン中の本人が読み取れる共有済み教材だけが出ます。未共有のローカル教材は読み込まず、
新規作成・共有開始・共有管理・過去の版への復元はElectron版で行います。閲覧者は編集できません。
編集とUndoは既存の `RendererDocumentSession` へ接続し、JSON全体をクラウドへ上書きしません。
未送信編集のYjs journalは `sigma-studio-shared` IndexedDBにアカウント別に保持し、保存済みの文書全体とは分けます。
通信中に閉じた場合の再送に同じ操作IDを使い、復元で世代が変わった文書へ古い未送信編集を自動送信しません。
その未送信編集は、教材まるごとのコピーとして `sigma-studio-shared-copies` IndexedDBに残し、読み直せたことを確かめてから、journalを新しい世代で置き換えます。

`pnpm run web:test` は認証と中継の境界を確認します。`pnpm run electron:build` と `pnpm run web:build` の後、
`pnpm run test:e2e:web` で実Workerランタイム・ブラウザ・Electronを同じローカル検証用サーバーへ接続し、
相互編集・再読み込み・閲覧者の権限を確認します。この検証は本番のGoogleログインや本番教材での相互編集を証明しません。

Cloudflareの試用先は `https://sigma-studio-web.sigma-studio-experiment.workers.dev` です。
`apps/web/wrangler.jsonc` が公開先と既存バックエンドの接続先を持ち、
`SESSION_SECRET` と `SIGMA_SUPABASE_ANON_KEY` はWorker Secretで設定します。
同じworkers.devゾーンの共有Workerへは `COLLABORATION` Service Bindingで接続します。
`pnpm run web:deploy` はWeb画面をビルドし、設定済みのSecretを保持して配備します。
既存の共有バックエンド自体のデプロイは行いません。

## 公開パッケージを検証する

EditorはViewerの生成型を使うため、先に両パッケージをビルドします。

```sh
pnpm run editor:build
pnpm run viewer:typecheck
pnpm run editor:typecheck
pnpm run viewer:test
pnpm --filter @sigma-studio/editor run test
pnpm --filter @sigma-studio/editor-react19-example run build
pnpm --filter @sigma-studio/editor-react18-fixture run build
pnpm --filter @sigma-studio/desktop exec playwright install chromium
pnpm run test:public-browser
pnpm run test:public-browser:react18
pnpm --filter @sigma-studio/viewer --filter @sigma-studio/editor -r pack --dry-run --config.ignore-scripts=true
```

各パッケージの `scripts/build-options.mjs` が本番バンドルの設定を所有します。
`package-boundary.test.ts` は同じ設定でメモリ上にビルドし、内部実装の混入と公開型の独立性を検査します。
`public-types.test.ts` は生成された宣言と実際のpackage exportsを使い、BundlerとNodeNextの利用側を型検査します。
CSS・フォント・画像の扱いも本番設定を通します。`dist` は生成物なので直接編集しません。

`test:public-browser` はビルド済みのReact 19 exampleを起動し、Viewerの表示切替、本文編集、
ホストによる保存、再読込を確認します。外部サービスや公開サイトには書き込みません。
`test:scripts` は実際のversion CLIを一時ディレクトリで実行し、manifest同期とcheckの読取専用性を検査します。

Pull Requestとmainへのpushでは [Checks](.github/workflows/checks.yml) が基本チェックと公開パッケージの
ビルド・契約テストを実行します。`Required CI` は、そのPRで走るはずのjobすべての成功を確認し、失敗・キャンセル・結果の欠落や、走るはずのjobのskipでは失敗します。
mainのマージ条件には、この集約checkと個別の必須checkを指定します。最新mainを含む変更でCIを通し、管理者・Botの迂回は許可しません。
どの検査をいつ走らせるかは [テスト・検証戦略](docs/testing-strategy.md) にまとめています。通常のPRでは、型検査・lint・デザイン基準・
影響を受ける単体テスト・依存の検査と、変えた場所の契約の検査だけを実行します。macOS・Windowsのjobや実アプリの試験を含む全部の検査は、
mainへのpush、統合・配布のPR (headブランチが `Atsu-Taiyo/integrate-`・`Atsu-Taiyo/release-` で始まるもの)、ラベル `full-ci` を付けたPR、
リリースや手動実行 (`workflow_call`・`workflow_dispatch`) で走ります。
開いているPRに後からラベルを付けたときは、次のpushか「Re-run all jobs」で全部の検査に切り替わります。
保存ロックはmacOS・Windows・Linuxの別jobで実プロセスの競合・終了を検査し、
配布に使うElectronでもネイティブ依存を読み込みます。手元では
`pnpm --filter @sigma-studio/desktop run test file-lock`で対象テストを実行できます。
ブラウザの確認範囲と結果はPRに記載してください。
CI定義の検査、GitHub上の実行、同梱Electronでのネイティブ機能確認、公開版・インストール済みアプリの確認は
それぞれ分けて報告します。保存ロックを変更した場合の配布物検査と対応OSの確認も下記の配布手順に従います。
リリース手順は [配布手順](docs/distribution.md) にあります。

共有教材の同期は [`formal/shared-sync`](formal/shared-sync/README.md) に Lean 4 の模型と証明があり、
必須jobの `Shared sync model` が証明をビルドし、2台の実際のセッションの動きを同じ模型でなぞります。
同期の行動 (送る・受け付ける・送信待ちから外す・流す・取り寄せる) を足す・変えるときは、模型と
`src/features/collaboration/model/sync-protocol.ts` を揃えてください (`sync-protocol.test.ts` が突き合わせます)。
手元では `cd formal/shared-sync && mise exec -- lake build` で証明を確かめられます。

### 共同編集を有効にした開発起動

`pnpm run electron:dev` はリポジトリ直下の `.env.collaboration-desktop.local` から
`SIGMA_COLLABORATION_URL`・`SIGMA_SUPABASE_URL`・`SIGMA_SUPABASE_ANON_KEY` の3項目だけを読み込みます。
既に指定された環境変数を優先し、保存先は従来の `tmp/desktop-dev-profile` を維持します。
ファイルも環境変数も無ければ、共同編集なしで起動します。
ローカルバックエンド用の `.env.collaboration.local` は自動では読みません。
それを使う場合はバックエンドを起動した上で
`SIGMA_STUDIO_COLLABORATION_ENV_FILE=.env.collaboration.local pnpm run electron:dev` と指定してください。
`pnpm run collaboration:desktop` も `.env.collaboration.local` が無ければ環境変数だけを使います。

接続先は平文のファイルに置かず、1Passwordから環境変数で渡すこともできます。
値の代わりに `NAME=op://<保管庫>/<項目>/<フィールド>` の参照だけを書いたファイル（例: `.env.collaboration-desktop.local.op`。gitの対象外）を
[`op run`](https://developer.1password.com/docs/cli/reference/commands/run/) の `--env-file` に渡すと、
値はディスクに書かれず、起動したコマンドの環境変数にだけ入ります。
`--env-file` を複数指定すると同じ名前は後のファイルの値になり、クラウド用とローカルバックエンド用の参照ファイルは同じ名前を持ちます。
1回の起動には目的の参照ファイルを1つだけ渡してください。
参照ファイルに `SIGMA_STUDIO_USER_DATA_DIR` があれば、それも渡り、`tmp/desktop-dev-profile` ではなくその保存先で起動します。
参照ファイルはメインのチェックアウトに置き、worktreeからは次のように指定します。

```sh
main="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
op run --env-file="$main/.env.collaboration-desktop.local.op" -- pnpm run electron:dev
op run --env-file="$main/.env.collaboration.local.op" -- pnpm run collaboration:desktop a
```

テスト・lint・型検査・通常のビルドは接続先を使いません。実際の共有サーバーへつながないよう、接続先を渡さずに実行します。

### TypeScript 7 と React 18/19 の互換性

型検査と公開宣言の生成は各workspaceのTypeScript 7を使います。構文木を調べるテストと
Viewerの型生成は、TypeScript 5系のJavaScript Compiler API（TypeScript 7.1で追加されたAPIとは異なる）を前提にしているため、
ルートの `typescript-compiler-api`（TypeScript 5.9.3のnpm alias）を明示的にimportします。
Next.jsもCLI経由で型検査を行い、型検査の省略はしません。

`examples/editor-react19` が組み込み例の本体です。`editor:example` と `viewer:example` もReact 19で起動します。
React 18の互換性検証用ホストは `tests/fixtures/editor-react18` に置き、同じ画面ソースを使います。
React 19は `pnpm run test:public-browser`、React 18はfixtureのビルド後に
`pnpm run test:public-browser:react18` で検証します。従来の `test:public-browser:react19` は通常の検証へのaliasです。
両テストは実際のReact版と
編集・保存・再読込を確認し、CIとnpm公開前にも両方を実行します。
