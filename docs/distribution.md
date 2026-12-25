# 配布とパッケージ

ソースとデスクトップ配布物の公開先は `Atsu-Taiyo/SIGMA-Studio` です。

## ローカル検証

`CONTRIBUTING.md` のWeb・Electron・公開パッケージ検証を先に実行します。
インストーラの作成には対象OSのツールと署名環境が必要です。署名素材や資格情報をソースに含めないでください。

- Electronの準備: `ppnpm run electron:build`
- 公開パッケージ: `pnpm run editor:build`
- 配布内容の確認: `pnpm --filter @sigma-studio/viewer --filter @sigma-studio/editor -r pack --dry-run --config.ignore-scripts=true`

これらのコマンドは配布物を公開しません。

## ファイルロック

保存処理はOSのネイティブロックを使います。永続的なmutexファイルを削除しないでください。
実プロセスの競合・異常終了・復旧をテストし、配布に用いるElectronでネイティブ依存が読み込めることを確認します。

```sh
pnpm --filter @sigma-studio/desktop run test file-lock
pnpm --filter @sigma-studio/desktop exec cross-env ELECTRON_RUN_AS_NODE=1 electron scripts/check-native-lock.cjs
```

OSごとの検証、ビルド成功、署名・インストール後の動作確認は別々に記録してください。

## 配布物に入れる依存

`electron-builder` は `apps/desktop/package.json` の `dependencies` を、使っているかどうかに関係なく配布物の `node_modules` へ入れます。画面 (Next の静的出力 `out/`) にだけ束ねられるパッケージは `devDependencies` に置きます (`next`・フォント・PowerPoint 取込・エディタ・3D など)。`dependencies` に置くのは、main・preload・ローカル MCP サーバーが実行時に `require` するものと、`build-electron.mjs` が main へ束ねるもの (mathlive・i18next・yjs など) だけです。

- 取り違えは `pnpm run electron:build` が止めます: 束ねずに残した import が `dependencies` に無ければビルドが失敗します (`findUnpackagedExternals`)。
- 画面専用のパッケージを `dependencies` へ戻すと `scripts/desktop-packaged-externals.test.mjs` が落ちます。
- この整理で macOS arm64 の `.app` は 937MB から 462MB (zip で 400MB から 185MB) になりました (v0.539.0 時点の実測、未署名)。

SIGMA AIはDSHと単体のNodeを `resources/dsh-runtime` に同梱します。
Electronとは別に、DSH専用の依存監査とmacOS・Windowsでの実行テストが通ることを確認します。
配布版は稼働中の認証付き中継を必要とします。中継の準備は [SIGMA AI](sigma-ai.md) を参照してください。

## リリース運用

`v*` タグでReleaseワークフローが起動し、macOS/Windowsの配布物を下書きReleaseへアップロードします。手動実行も対象タグを選択してください。

### 版を決める

版は `0.<西暦>.<PR番号>` です（例: `0.2026.925`）。PR番号は、配布する時点の SIGMA-Studio の最も新しい PR の番号（閉じた・マージ済みも含む。Issue は数えない）、西暦は日本時間の今年です。0.557.0 までの `0.<通し番号>.0` から切り替えました。版は数として比べるので、`0.2026.925` は `0.557.0` より新しく、次の年の `0.2027.1` は `0.2026.<何番でも>` より新しくなります。

1. main から版のブランチを作り、PR を出します（中身は後で入れます）。
2. そのブランチで `pnpm run version:set pr` を実行します。gh で最も新しい PR の番号を読むので、手順1の PR が最新ならその番号になります。手で決めるときは `pnpm run version:set pr --pr <番号>`、または `pnpm run version:set 0.2026.<番号>` です。
3. `package.json`・`apps/desktop/package.json`・公開 package（viewer・editor）と依存・example・`pnpm-lock.yaml` の3行がそろって変わります。commit して push し、CI が通ったら main へマージします。
4. マージしたコミットに `git tag v<版>` を打って push します。Releaseワークフローは `pnpm run version:verify` で版の形を確かめてからビルドします。

`version:set` は、今の版より大きくない版、形の違う版、各項が 65535 を超える版を書き込まずに止めます。同じ版は各配布先で次のように使われ、どれも数として比べます。

| 配布先 | 使う版 | 古い版・同じ版 |
| --- | --- | --- |
| アプリ内の自動更新（macOS・NSIS 版） | `latest*.yml` の `0.2026.925`（electron-updater の semver 比較） | 更新として出さない |
| Microsoft Store（AppX） | manifest の `0.2026.925.0`（4つの16-bit整数、第4項は0） | 提出を止める（[Microsoft Storeへの提出と審査](windows-store-deployment.md)） |
| npm（`@sigma-studio/viewer`・`@sigma-studio/editor`） | `0.2026.925` | 公開済みの版は飛ばす |
| Sigma CLI（`sigma.cjs`） | `--version` の表示だけ。共有サーバーとの互換はファイルの内容で比べる（[サーバーとの互換](sigma-cli.md#サーバーとの互換)） | — |
| 拡張機能の対応版（`minAppVersion`） | アプリの版と数で比べる | 古い版向けの拡張機能はそのまま使える |

共有サーバーの写しの同期（非公開リポ）が読む公開タグも、Git の版の並び（`--sort=-v:refname`）で `v0.2026.925` を `v0.557.0` より新しいとみなします。
リリース運用を有効にする際は、署名、npmの公開元設定、バージョン、タグ、既存配布処理との重複を確認します。

ビルドの前に、共有サーバーが実行しているアプリのファイルと配布するコミットを比べます (`scripts/check-collaboration-server.mjs`)。
違う場合はビルドを始めません。非公開リポで写しを同期して本番へ反映してから、失敗したジョブを再実行してください。
Sigma CLI (`sigma.cjs`) を作って配るときの手順と、本番との互換の確かめ方は [sigma-cli.md の「配布方法」](sigma-cli.md#配布方法) にあります。

インストーラと自動更新メタデータは同じバージョンのビルドから作成します。
公開前に対象コミット・検証結果・配布ファイルを確認し、公開後はインストールと更新を検証してください。
公開・配信確認と後続検証がすべて完了したら、ローカルに残った今回分の再生成可能な一時ビルドを `pnpm run release:clean-scratch --version <版> --scope pc`（事前に `--dry-run` で確認）で削除し、前後空き容量と保護・保留内容を報告してください（詳細は [testing-strategy.md](testing-strategy.md#配布後のクリーンアップ毎回必須)）。
既存のタグや配布物を、ソースの移行に伴って自動的に変更・削除しないでください。

WindowsのStore版（AppX）はMicrosoft Storeが更新を管理します。アプリ側ではGitHub経由の
自動更新やその定期チェックを行いません。設定画面にはStoreによる更新の案内と、GitHub Releasesを
開く「手動で開く」を表示します。メニューの更新確認もこの案内を表示し、エラーにはしません。
旧NSISインストーラー版とmacOS版は、引き続きアプリ内の更新確認・ダウンロード・適用を利用できます。

## GitHub Actionsの設定

Microsoft Storeへのアップロード・審査提出・状態確認は、ビルドとは独立した
[Microsoft Storeへの提出と審査](windows-store-deployment.md) を参照してください。

正式Releaseを公開すると、**Microsoft Store continuous delivery** がAppXを作って審査に出します（毎時41分にも確認します）。
commitがエラーコード `InvalidState` だけの `CommitFailed` になったときは、このCDが作った同じ版の下書きに限り、
版ごとに1回だけ自動で下書きを消し、2時間あけて次の毎時の確認で出し直します。2回目も失敗したら下書きを残してActionsを失敗にするので、
Partner Centerで原因を確かめて手動で復旧します。条件・数え方・待つ時間の理由・ログに出す内容は
[CommitFailedからの自動の出し直し](windows-store-deployment.md#commitfailedからの自動の出し直し) にあります。

署名用の `MAC_CSC_LINK`・`MAC_CSC_KEY_PASSWORD`、公証用の `APPLE_ID`・`APPLE_APP_SPECIFIC_PASSWORD`・`APPLE_TEAM_ID` をリポジトリSecretsに設定します。
配布物の混入検査には `RELEASE_CONTENT_RULES` を設定します。値は正規表現文字列のJSON配列で、ソースへ含めません。Releaseビルドでは設定がない場合も検査に失敗します。
同じリポジトリの下書きReleaseへのアップロードには、workflowの `contents: write` と `GITHUB_TOKEN` を使います。
署名と混入検査はインストーラのアップロード前に実行されます。全OSのビルドと配布物を確認した後、下書きを公開します。

## エラーの記録 (Sentry)

デスクトップ版は、落ちたとき (main・画面・GPUなど子プロセスのネイティブのクラッシュ) と捕まえていない例外を Sentry へ送ります。実装は `apps/desktop/electron/crash-reporting*.ts`、送る前に消す処理は `src/lib/diagnostics/report-scrub.ts` です。

- DSN はビルド時の `SIGMA_SENTRY_DSN` だけから main bundle に埋め込みます (`build-electron.mjs`)。無ければ何も送りません。開発版 (パッケージしていない起動) とテストは DSN があっても送りません。
- エラーの文・発生箇所・直前の操作の記録からは、送る前に、教材の本文・AIへの指示と返事 (引用された文字列・console の breadcrumb・局所変数)、パスのユーザー名、メールアドレス、トークン類、IPアドレス、PC名を消します。決まった形 (引用符で囲まれた文字列など) を探して消すので、引用符の無い教材の文などは残ることがあります。設定「エラーの記録を送る」(既定はオン) を切ると、その場から新しい記録を送りません。
- エラーがなくても、Sentry の既定の連携 (MainProcessSession) が起動ごとの記録を送ります。中身は起動の日時、使っていた時間、終わり方、エラーの件数、版です。
- アプリ全体・画面・GPUなどの子プロセスがネイティブに落ちたときは、その瞬間のメモリの一部 (minidump) も添付して送ります。main が落ちた分は次の起動で送ります。minidump には上の消す処理が効かないので、開いていた教材・入力中の文・AIとのやりとりなどの断片が混ざることがあります。最初の起動のお知らせ (`chrome.diagnostics`) と設定の説明 (`settings.app.diagnostics`) でもそう伝えているので、送る中身を変えたら文も合わせます。
- Sentry のコードは別の束 `dist-electron/crash-reporting-sentry.cjs` にあり、送る起動のときだけ読みます。送る起動で増える時間は、main の最初の約0.1秒 (多くは crashReporter の起動) です。
- 手元のログは `userData/logs/sigma-studio-YYYY-MM-DD.log` (1ファイル1MB、7日、合計16MBまで)。「ヘルプ > Export Logs…」か設定の「ログを出力する」で、版の情報と一緒に ZIP にします。
- 送らない起動 (DSN なし・開発版・設定で切ったとき) では、minidump を手元の `userData/CrashpadLocal` にだけ残します。Sentry は始まるときに既定の `userData/Crashpad` の minidump をすべて送って消すので、場所を分けています。`crashReporter.start` は、送る起動では Sentry、送らない起動では `crash-reporting.ts` が1度だけ呼びます。
- 送る起動の途中で設定を切った後に落ちた分も、後で設定を戻しても送りません。minidump は `userData/CrashpadLocal/opted-out` (新しい20件まで) に移し、終わらなかった起動の記録は消します (`crash-dump-files.ts`)。
- 実アプリでの確認は `tests/electron/local-crash-records.spec.ts` (送らない起動) と `tests/electron/crash-reporting.spec.ts`・`tests/electron/crash-reporting-opt-out.spec.ts` (送る起動と、途中で切った起動)。後の2つは、`SIGMA_STUDIO_CRASH_REPORTING=force` と仮の `SIGMA_SENTRY_DSN` で開発版を送らせ、手元の受け口で中身を確かめます。

リリースの設定:

| 置き場所 | 名前 | 用途 |
| --- | --- | --- |
| Secrets | `SIGMA_SENTRY_DSN` | 送り先。無ければ送らない配布物になる |
| Secrets | `SENTRY_AUTH_TOKEN` | ソースマップと Windows のデバッグ情報を送る。無ければ飛ばす |
| Variables | `SENTRY_ORG`・`SENTRY_PROJECT` | 送り先の組織とプロジェクトの slug |

トークンがあると、Release は `SIGMA_STUDIO_ELECTRON_SOURCEMAP`・`SIGMA_STUDIO_RENDERER_SOURCEMAP` でソースマップを作り、`scripts/sentry-release-artifacts.mjs sourcemaps` で送ってから消します (配布物には入れません)。Windows の実行ファイルと DLL のデバッグ情報は afterPack (`finalize-desktop-package.cjs`) で送ります。Electron 本体の記号は、Sentry のプロジェクト設定で Electron の記号サーバーを有効にして引きます。

## npmパッケージの公開準備

`publish-npm.yml` はEditorとViewerのビルド、型契約、packageテスト、React 19とReact 18のブラウザ検証後、
実際のtgzを作成して検査します。`RELEASE_CONTENT_RULES` は既存の配布物検査と同じSecretで、
設定なし・不正な設定では停止します。ファイル名と内容の検査に加え、代表的な資格情報形式、
配布対象外ファイル、source map、symlink、バージョン不整合、ライセンス通知の欠落を検出します。
検査に一致した内容や検査語はログに表示しません。資格情報の検査は全Secret実値との照合ではありません。

ローカルでは上記の公開パッケージ検証後、次のコマンドで実物を検査できます。
`RELEASE_CONTENT_RULES` は手元の環境に設定し、値をソースやコマンド履歴に記録しないでください。

```sh
mkdir -p tmp/npm-packages
pnpm --filter @sigma-studio/viewer --filter @sigma-studio/editor -r pack --config.ignore-scripts=true --pack-destination tmp/npm-packages --json > tmp/npm-pack-result.json
node scripts/audit-npm-tarballs.mjs tmp/npm-packages
```

初回公開予定は0.469.0です。手動実行はmainを選択し、既定の `publish: false` では検証だけを行います。
後続の公開準備が整ってから `publish: true` を指定します。`v*` タグでは検証後に公開まで進むため、
運用開始前に両packageのnpm Trusted Publisherを `Atsu-Taiyo` / `SIGMA-Studio` / `publish-npm.yml` に
設定し、旧公開元のworkflowを停止してください。npm側の設定変更はGitHub Secretsの登録とは別です。
詳しくは [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) を参照してください。

公開時はOIDC対応のnpm CLIを確認し、Viewer、Editorの順に検証済みtgzを直接公開します。
workspaceのprepackによる再ビルドは行いません。既存版はスキップしますが、registryの通信障害を
「未公開」と扱わず停止します。初回手動公開のためにアプリ配布用タグを打ち直す必要はありません。

## 配布アプリの共同編集設定

ReleaseワークフローはGitHub Secretsの `SIGMA_COLLABORATION_URL`、`SIGMA_SUPABASE_URL`、
`SIGMA_SUPABASE_ANON_KEY` をElectronビルドへ渡し、main bundleにクライアント用の既定値として同梱します。
配布後の通常起動で環境変数を指定する必要はありません。実行時に同名の環境変数があれば優先します。
URLは公開HTTPS origin、キーはSupabase publishable/anonキーに限定します。
この3項目は配布物から読める公開設定であり、service-roleキー・Google client secret・個人の認証トークンを同梱してはいけません。
`SIGMA_STUDIO_REQUIRE_COLLABORATION_CONFIG=true` のReleaseビルドは設定が欠落・不正なら停止します。
通常のChecksワークフローには変更を加えず、設定の埋め込みはReleaseビルドのみで行います。
