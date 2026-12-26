# テスト・検証戦略（3層テスト戦略）

SIGMA Studio は、開発の反復速度とリリース品質を両立するため、検証を次の 3 層に分離する。同じ仕様を複数の層で重複テストせず、各層が最も得意な検証だけを担う。

| 層 | 主な対象・役割 | 代表ツール・ワークフロー | 実行タイミング | 所要目安 |
| --- | --- | --- | --- | --- |
| **第1層：普段の作業・小さい PR** | 型・lint・デザイン基準・高速契約テスト・影響範囲単体テスト | `pnpm run typecheck` / `lint` / `design:check` / `test:changed` / `checks.yml`（通常 PR） / `ipad.yml`（`scope` + `unit`） | 手元作業・通常 `pull_request` | 約 5〜8 分（iPad は約 1 分） |
| **第2層：UI・見た目の変更** | 配置・余白・色・文字サイズ・アイコン統一・文字切れ | Figma 基準画面・部品集 / [`DESIGN.md`](../DESIGN.md) / `design-system/*` / `layout-audit` / `styles-sync` | UI・CSS・部品の変更時 | 数秒〜数分 |
| **第3層：配布直前の全体検証** | 全単体・ブラウザ E2E 全件・Electron 煙テスト・3 OS 挙動・実機／シミュレータ | `checks.yml`（フル実行）・`browser.yml`・`ipad.yml`（WebKit 全シャード）・`release.yml`（`full-ci-gate`） | `full-ci` ラベル・`integrate-*` / `release-*`・`push` to `main` / `Atsu-Taiyo/ipad`・`workflow_dispatch`・配布タグ | 一括 1 回（約 25〜40 分） |

---

## 1. 普段の作業・小さい PR（手元・CI とも約 5〜8 分）

### 手元での標準検証コマンド

普段の実装・修正では、無関係な全体 E2E やシミュレータを毎回回さず、次の高速組を実行する。

```sh
pnpm --filter @sigma-studio/desktop exec next typegen
pnpm run typecheck
pnpm run lint
pnpm run design:check
pnpm run test:changed
pnpm run test:scripts
```

E2E の試験ファイル（`apps/desktop/tests/e2e`・`apps/desktop/tests/electron`）を足した・変えたときは、そのファイルだけを手元で流す。通常 PR の CI は E2E を流さないので、手元で流さないと統合 PR まで誰も流さない。ブラウザの試験の流し方は [CONTRIBUTING.md](../CONTRIBUTING.md#ブラウザの試験を動かす) に置く。

### Mac 上のバックグラウンド実行（フォーカス非奪取）

手元の Mac で E2E テストや動作確認を実行する際は、作業中のアプリからフォーカスを奪わないようすべて非表示・バックグラウンドで実行する。

- **Playwright（Electron / ブラウザ）**：すべての Playwright 設定は既定でバックグラウンド実行（ブラウザは `headless: true`、Electron は `SIGMA_BACKGROUND_TEST=1` + `show: false` + `paintWhenInitiallyHidden: true` + macOS `accessory` ポリシー & Dock 非表示 + CDP `Emulation.setFocusEmulationEnabled`）になる。画面を目視したいときだけ `SIGMA_SHOW_WINDOW=1`（または `SIGMA_STUDIO_LAUNCH_HIDDEN=0`）を明示する。Linux と Windows では窓を隠さない。隠した窓の描画が何倍も遅く、CI の実アプリの試験が時間切れになる。
- **配布版 `Sigma Studio.app` の動作確認**：`open -a` で前面起動せず、バイナリへ `--headless`（または `SIGMA_HEADLESS=1`）と `--remote-debugging-port=<port>` を渡して起動する。
- **iPad シミュレータ実行**：`open -a Simulator` は使わず、`xcrun simctl boot <UDID>` でヘッドレス起動してから `xcodebuild test -destination "id=<UDID>"` または `xcrun simctl launch` を実行する。

- 特定のファイルを狙い撃ちしたいときは `pnpm --filter @sigma-studio/desktop run test <path>` を使う。
- 比較基準ブランチを変えたいときは `pnpm run test:changed --base origin/main` のように指定する（`--dry-run` で実行計画だけ確認できる）。
- 全単体テストを明示的に回すときは `pnpm run test` または `pnpm run test:changed --all` を使う。
- `--` のあとに書いたものは Vitest へそのまま渡る（例: `pnpm run test:changed --base origin/main -- --maxWorkers=3`）。`--base`・`--all`・`--dry-run` は `--` の前に書く。

### 影響範囲単体テスト（`scripts/run-affected-unit-tests.mjs`）

通常 PR の `Desktop build and checks`（`desktop` ジョブ）と手元の `pnpm run test:changed` は、次の単体テストを集めて 1 回で流す。

1. **リポジトリのファイルを自分で開くテスト（何を変えても、毎回すべて）**：
   - ソース・CSS・辞書・文書を読んで決まりを確かめるテストと、リポジトリの台本を動かすテスト。`vitest --changed` は `import` しかたどらないので、変更がこれらに響くかを知れない。
   - `scripts/repository-reading-tests.mjs` が、テストの書き方（ファイルを開く部品を使い、リポジトリの中の場所を名指ししている）から見つける。新しいテストを足しても、登録は要らない。アプリの側がファイルを開くテストだけは、同じファイルの `APP_OPENS_THE_FILE` に書く。
   - 約 150 ファイルで、CI では約 1 分 40 秒かかる。
2. **変えたファイルを `import` でたどるテスト**：`vitest list --changed` で探す。文書・workflow・テストのファイルだけの変更では探さない。
3. **変えた単体テストそのもの**。

紙面の CSS を変えたときは、写しを比べる `packages/viewer` の `styles-sync.test.ts` も流す（`fast-checks` でも毎回流す）。

共通の設定・依存・土台（`package.json`・`pnpm-lock.yaml`・`pnpm-workspace.yaml`・`.pnpmfile.cjs`・`patches/**`・`scripts/patch-*`・`scripts/test-concurrency.*`・上の 2 つの台本・`.github/workflows/checks.yml`・`apps/desktop/package.json`・`apps/desktop/vitest.config.*`・`apps/desktop/vitest.setup.*`・`apps/desktop/tsconfig*.json`・`apps/desktop/next.config.*`・`apps/desktop/tests/helpers/**`）を変えたときは、全単体テストを流す。

### CI のジョブ設計と連続マージ制御

- **`main` 向け通常 `pull_request`**（`full-ci` ラベルなし、かつ `head_ref` が `Atsu-Taiyo/integrate-*` / `Atsu-Taiyo/release-*` でない場合）：
  - 実行するのは **`ci-scope`・`fast-checks`（`electron:prepare` と bundle upload はスキップ）・`desktop`（影響範囲単体テスト）・`dependency-security`・対象パス変更時のみの契約／証明ジョブ（`selection-proof`・`shared-sync-model`・`public-packages`・`sigma-ai-package`）・`Required CI`**。
  - GitHub Ruleset（`main: required CI, no bypass`）の必須チェックは高速組（`Required CI`, `Desktop build and checks`, `Dependency security`）。
  - 重いクロスプラットフォーム・E2E ジョブ（`electron-smoke`・`electron-smoke-required`・`file-lock`・`file-lock-macos`・`pdf-parity`・`cli-pdf`・`windows-native`・`user-journeys`・`tex-export-lualatex`・`electron-tests-ran`）は通常 PR ではスキップする。
  - `browser.yml` は、ラベルを読む `Browser scope`（数秒）だけを実行し、ブラウザ E2E と集約 `Browser tests` をスキップする。スキップしただけでも Run は成功と表示されるので、ブラウザ E2E が通ったかは `Browser tests` の結果で見る。
- **フル実行モード（`full-ci` ラベル・`Atsu-Taiyo/integrate-*`・`Atsu-Taiyo/release-*`・`push` to `main`・`workflow_call`・`workflow_dispatch`）**：
  - 全ジョブを実行し、`desktop` も全単体テストを実行する。`Required CI` は全ジョブの成功を必須とする（1 つでも `skipped` があれば失敗）。
  - `browser.yml` はブラウザ E2E の全件を 4 組に分けて実行し、`Browser tests` に結果をまとめる。
- **実アプリの試験（`apps/desktop/tests/electron`）の組分け**：
  - 新しいファイルは、何も書かなくても Linux の `electron-smoke` で流れる。macOS や Windows で流すとき、CI では流さないときだけ、[`groups.ts`](../apps/desktop/tests/electron/groups.ts) に書く。流さないときは理由も書く。
  - 流れる組のどの OS でも飛ばされる試験は、`scripts/electron-test-groups.test.mjs`（`test:scripts`）が普段の PR で見つけて落ちる。
  - フル実行の最後の `Every real-app test ran` が、試験の一覧（`--list`）と各組の結果を 1 件ずつ照らし、どの試験も 1 回は本当に動いたことを確かめる。道具やビルドが無くて飛ばされただけの試験と、同じファイルのほかの試験だけが動いて記録に無い試験は、ここで落ちる。
- **まれに落ちる試験（1 回だけの流し直し）**：
  - `checks.yml` の Electron 煙テストと `browser.yml` のブラウザ E2E は、落ちた試験だけを同じ Run の中で 1 回だけ流し直し、1 回目に落ちた試験の名前と理由を要約へ毎回出す（`scripts/ci-summarize-playwright.mjs`）。
  - 流し直しで通っても赤にするのは、その PR で足した・変えた試験ファイルが 1 回目に落ちたときと、1 回目に 4 件以上落ちたとき。
  - どちらも、落ちた回の記録をその Run に 7 日残す。流し直しで通っても残り、1 回目で全部通れば何も残らない。Electron 煙テストの記録は `gh run download <Run の番号> --pattern 'electron-smoke-failure-*' --dir tmp/electron-smoke` で取り出す。試験ごとのフォルダに、落ちたときの画面（`test-failed-1.png`）、そのとき画面にあった部品と文字（`error-context.md`）、操作と時刻（`trace.zip`）がある。操作ごとの画面の状態・通信・コンソールは入らない。
  - ブラウザ E2E の一覧（まだ直していない試験・直した試験）、落ちた回の画面の記録の見方、流し直しをやめる条件は [`apps/desktop/tests/e2e/unsteady.md`](../apps/desktop/tests/e2e/unsteady.md) に置く。
- **連続 `push` の最新優先（`concurrency`）**：
  - `checks.yml`・`browser.yml`・`ipad.yml` は、`pull_request` に加えて `push` でも古い Run をキャンセルして最新の `push` Run だけ完走させる。
  - `workflow_call` および `workflow_dispatch` は別の `concurrency.group` と `cancel-in-progress: false` を使い、リリース検証や手動フル実行が途中で打ち切られないようにする。
- **`Atsu-Taiyo/ipad` 向け通常 `pull_request`**（`full-ci` ラベルなし、かつ統合・配信ブランチでない場合）：
  - `ipad.yml` は `scope` と `unit`（約 1 分）のみを実行し、`ipad-tests` は `scope`・`unit` 成功で緑を返す。
  - `checks.yml` 側も `ci-scope`・`fast-checks`・`desktop`（影響範囲単体テスト）・`Required CI` のみ実行する。
  - `full-ci` ラベル・統合／配信ブランチ・`push` to `Atsu-Taiyo/ipad`・`workflow_dispatch` では WebKit E2E 全 6 シャードを一括実行する。

---

## 2. UI・見た目の変更（Figma 照合とデザインシステム検査）

見た目の回帰は Playwright E2E spec の量産ではなく、デザイン正本と機械検査で防ぐ。

- **デザイン正本との照合**：配置・余白・色・文字サイズ・アイコン統一・文字切れは、Figma の基準画面・部品集および [`DESIGN.md`](../DESIGN.md)・[`docs/design-rules.md`](design-rules.md) と突き合わせる。
- **機械検査（`fast-checks` に組み込み済み）**：
  - `pnpm run lint`（`design-system/*` ESLint 規則 + `inline-config-guard.mjs`）
  - `pnpm run design:check`（`eslint-suppressions.json`・`document-values.json` の増加防止と新規違反検出）
  - `tests/layout-audit.test.ts`（`DESIGN.md` の数値契約）
  - `src/components/editor/editor-shell/chrome/chrome-i18n.test.ts`（クローム辞書の過不足）
  - `packages/viewer/src/styles-sync.test.ts`（共有紙面 CSS の同期）
- **実アプリ画面のレイアウトずれ自動検出**：
  - 画面の余白・高さ・揃い・はみ出し・重なり、ボックス・問題枠・改ページのずれは `pnpm run layout:audit`（`.agents/skills/audit-sigma-layout/`）で一括検出する。

---

## 3. 不具合修正・テスト追加の原則（重複排除）

- **下位層で固定する**：分岐・境界値・データ変換・レイアウト計算・永続化ロジックの不具合は、原則として単体テストまたは契約テストで再現・固定する。
- **E2E を増やさない**：単体テスト・契約テスト・Figma / `DESIGN.md` 照合で担保できる確認のために、新しい Playwright E2E spec ファイルを追加しない。
- **機能マップに絞る**：実アプリ操作・OS 固有挙動・保存から再起動／PDF 出力までの配線確認は、機能マップ（[`.agents/skills/verify-sigma-studio/features/`](../.agents/skills/verify-sigma-studio/features/README.md)・Issue #733）と `verify-sigma-studio` スキルの代表導線に集約する。

---

## 4. 配布時の機械保証（`release.yml`）

通常 PR の CI を高速化しても、全体検証を通過していないコミットが配布タグで素通りしないよう、`.github/workflows/release.yml` に機械ゲート `full-ci-gate`（`scripts/check-release-full-ci.mjs`）を設けている。

- `release.yml` の `prepare-release` と `release` は、共有サーバー互換検査（`sharing-server`）と **`full-ci-gate`** の両方が成功するまで開始しない。
- `full-ci-gate` は GitHub Actions API を照会し、タグ対象コミット（`GITHUB_SHA`）に対して次の両方の**フル実行**が完了し、ジョブが `success` であることを検証する。
  - `checks.yml`（`push`・`workflow_dispatch`・`workflow_call` のいずれか）の `Required CI` など
  - `browser.yml`（`push`・`workflow_dispatch` のいずれか）の `Browser tests`
- 未通過（実行中・失敗・取り消し・未実行・スキップ・PR の実行のみ・別のコミットの結果）の場合はビルド・ドラフト作成の前に即座に停止する。
- 続けてマージすると、前のコミットの `push` の Run は新しい `push` に取り消される。そのコミットを配布するときは、取り消された Run を `gh run rerun <Run の番号>` で流し直す。通ったら、止まった `full-ci-gate` を再実行する。
- タグを打つ前の手元確認は次のコマンドで行える（`gh auth` または `GH_TOKEN` を使用）：

```sh
pnpm run release:check-ci
# 特定コミットを確認する場合
node scripts/check-release-full-ci.mjs --sha <commit-sha>
```

---

## 配布直前の TODO チェックリスト

PC リリース統合（`Atsu-Taiyo/integrate-*` / `Atsu-Taiyo/release-*` / `full-ci` ラベル付与 PR / `main` push）および iPad TestFlight 配信の直前に、以下を一括 1 回で通す。出た差分は統合ブランチ上で微調整し、再検証してから配布する。

### PC デスクトップ・CLI・公開 npm パッケージ配布前

- [ ] **全件単体テスト**：`Checks` フル実行の `Desktop build and checks`（全単体テスト・`test:scripts`・`web:test`・`windows_store*_test.py`・`build`・`electron:build`）が緑
- [ ] **ブラウザ E2E 全件**：`Browser`（`.github/workflows/browser.yml`）の全シャードと集約 `Browser tests` が緑。1 回目に落ちた試験があれば、[`unsteady.md`](../apps/desktop/tests/e2e/unsteady.md) に沿って原因を調べる
- [ ] **Electron 煙テスト**：`Electron persistence and IPC smoke` の全シャードと集約ゲートが緑
- [ ] **実アプリの試験の漏れ**：`Every real-app test ran` が緑（どの試験も、どこかの組で 1 回は動いた）
- [ ] **3 OS ファイルロック**：`File locking`（`ubuntu-latest`・`windows-latest`・`macos-latest`）がすべて緑
- [ ] **B4 組版 PDF 整合**：`B4 three-column PDF`（`windows-latest`・`macos-latest`）が両方緑
- [ ] **Windows の書体・クリップボード・pocket tables・TeX**：`Windows fonts, clipboard, pocket tables and TeX` が緑
- [ ] **ユーザー操作導線**：`User journeys`（`macos-latest`・`windows-latest`）が両方緑（機能マップ [`.agents/skills/verify-sigma-studio/features/`](../.agents/skills/verify-sigma-studio/features/README.md) の代表導線を含む）
- [ ] **SIGMA AI 同梱ランタイム**：`SIGMA AI packaged runtime`（macOS arm64 / x64・Windows x64）がすべて緑
- [ ] **CLI PDF 書き出し**：`Sigma CLI PDF`（`ubuntu-latest` x64・`ubuntu-24.04-arm`）が両方緑
- [ ] **LuaLaTeX コンパイル**：`Editable TeX compiled with LuaLaTeX` が緑
- [ ] **公開 npm パッケージ（React 18 / 19）**：`Public package build and contracts`（React 19 / React 18 ブラウザ検証・tarball 監査・Next.js consumer チェック）が緑
- [ ] **形式検証（Lean 4）**：`Figure selection proof`・`Shared sync model` が緑
- [ ] **依存セキュリティ**：`Dependency security` が緑
- [ ] **配布前機械ゲート確認**：`pnpm run release:check-ci` で対象コミットのフル CI（`Checks`・`Browser`）通過を確認し、共有サーバー同期（[`docs/distribution.md`](distribution.md)）とバージョン整合（`pnpm run version:verify`）を確認
- [ ] **統合ブランチでの微調整**：上記で検出された差分・フレークを統合ブランチ上で修正し、再実行で全緑を確認してから `v*` タグを作成

### iPad（Σigma Note）TestFlight 配信前

- [ ] **iPad 単体テスト・型検査**：`iPad`（`.github/workflows/ipad.yml`）の `iPad unit tests` が緑
- [ ] **iPad WebKit E2E 全件**：`full-ci` ラベル・`Atsu-Taiyo/ipad` への `push`・または `workflow_dispatch` で `iPad WebKit` 全 6 シャードを実行し、`iPad tests`（フレーク集計 `falls.mjs` 含む）が緑
- [ ] **iPad シミュレータ／実機確認**：`apps/ipad/README.md` の起動時確認・操作再現手順、および `release-handoff.ja.md` の引き継ぎ項目（実機での筆圧・遅延・パームリジェクション・iCloud / 共有同期・更新インストール挙動）を確認
- [ ] **統合ブランチでの微調整**：シミュレータ／実機・WebKit E2E で出た差分を統合ブランチ上で修正し、再確認してから TestFlight へ配信

---

## 配布後のクリーンアップ（毎回必須）

ローカルでのリリースビルド・配布物検証・iPad TestFlight ビルドは、展開済み `.app`・一時プロファイル・Next.js キャッシュ（`.next`）・Xcode `DerivedData` 等で 1 回あたり 1〜3 GB の一時出力を残す。実行ごとに専用の一時ディレクトリ（PC は `tmp/release-build-<version>`、iPad は `tmp/ipad-build-<build>`）を使い、**配信先（GitHub Releases / TestFlight 等）での成功確認と後続処理がすべて完了し、再利用の予定がないことを確認した最終ステップ**で、毎回クリーンアップを実行する。

- [ ] **ビルド前の確認**：実行前にディスク空き容量（`df -h`）と既存出力先を確認し、進行中ジョブと出力先を分ける
- [ ] **削除対象の下見（`--dry-run`）**：配信成功確認後に次を実行し、削除対象・保護対象・保留対象を確認する
  ```sh
  # PC リリース検証後（例: 0.2026.1238）
  pnpm run release:clean-scratch --version 0.2026.1238 --scope pc --dry-run
  # iPad TestFlight 配信後（例: ビルド 18）
  pnpm run release:clean-scratch --version 18 --scope ipad --dry-run
  ```
- [ ] **再生成可能な一時ビルドの削除と報告**：`--dry-run` を外して実行し、出力された削除対象と概算容量・前後のディスク空き容量・保護／保留対象と理由を完了報告に記載する
  ```sh
  pnpm run release:clean-scratch --version 0.2026.1238 --scope pc
  ```
- **自動保護・保留ルール（`scripts/clean-release-scratch.mjs` が強制）**：
  - ワークツリー外・シンボリックリンク・共有キャッシュ（`pnpm/store`・`node_modules`・`.git` 等）は辿らず削除しない。
  - `*.xcarchive`・`*.dSYM`・署名済み配布物（`*.dmg` / `*.ipa` / `*.exe` / `*.appx` / `export-*` / `Sigma-Studio-*.zip`）・検証レポート（`*.md`）および証跡画像（`shots/`・`*.png` 等）・`*.xcresult`・Git 追跡ファイル・`.release-keep` 配下は既定で保護する。
  - `lsof` / `ps` でプロセス使用中のディレクトリ、または所有不明のファイルは削除せず保留する（失敗・中断・確認待ちの回は実行しない）。
  - 過去の署名済みアーカイブ／書き出し控えが多数蓄積した場合は、既定では保護したまま世代一覧を報告する。オーナー確認の上で古い世代を整理するときだけ明示オプション `--prune-old-archives --keep-generations 2`（最新＋切り戻し 1 世代の最低 2 世代を強制保持）を使う。
