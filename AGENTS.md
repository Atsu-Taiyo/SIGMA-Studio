# Repository guidance

- Use pnpm from the repository root. Desktop source paths are under `apps/desktop/`.
- Preserve unrelated changes and keep work scoped to the request.
- Read `MISS.md` before changing save, merge, or proposal approval behavior.
- SigmaDoc JSON is canonical. Tiptap, canvas editing state, and output DOM are derived views.
- Keep document and rendering core independent of React, editor components, and AI. Keep drawing and text-editing models framework-neutral.
- Keep AI implementations behind generic editor contracts. Canonical feature modules must not import legacy compatibility facades.
- Follow `docs/architecture.md` for ownership and dependency boundaries; use `tests/helpers/source-dependencies.ts` for dependency inspection.
- Follow `docs/pdf-parity-architecture.md` for PDF. Use the settled PageCanvas output session; never create a second pagination engine.
- Follow `DESIGN.md` for UI (tokens, shared components) and `docs/design-rules.md` for per-screen and editing rules. Use in-app dialogs; only OS file pickers are exempt.
- UI changes must pass the `design-system/*` lint rules (`DESIGN.md` > Checks): use tokens and `components/ui/` instead of raw values or hand-built dialogs, menus and buttons. Never add entries to `apps/desktop/eslint-suppressions.json`; after fixing recorded violations run `pnpm design:prune`. Exceptions are one line each, with a reason after `--`.
- Preserve Japanese product copy and existing localization conventions.
- Run focused tests first, typecheck for shared contracts, and lint for substantial changes. Verify saved/reloaded outcomes and cleanup, not only immediate UI.
- Follow the "テスト・検証の索引（3層テスト戦略）" section below and `docs/testing-strategy.md` for affected unit tests, Figma/design-system verification, and pre-release full E2E aggregation.
- Public packages require actual build settings, generated declarations, Bundler/NodeNext consumers, and React 18 browser checks. See `CONTRIBUTING.md`.
- Do not publish packages, installers, or changes to release assets as a side effect of local verification.
- Follow the "AIスキルと図・イラストの方針" section below when changing official skills, AI prompts, or MCP tool descriptions.
- To prove a change in the running app (launch, drive like a user, keep evidence), use the `verify-sigma-studio` skill in `.agents/skills/verify-sigma-studio/` (`.claude/skills/` links to it); its `features/` map lists the user journeys to check.

## テスト・検証の索引（3層テスト戦略）

詳細手順・配布直前 TODO チェックリストは [`docs/testing-strategy.md`](docs/testing-strategy.md) に集約する。

1. **普段の作業・小さい PR（手元・CI とも約 5〜8 分）**:
   - 型検査（`pnpm run typecheck`）・lint（`pnpm run lint`）・`design-baseline`（`pnpm run design:check`）・高速契約テスト（`layout-audit`・`chrome-i18n`・`styles-sync`）と、**変更箇所から影響を受ける単体テスト（`pnpm run test:changed`）** のみを回す。無関係な全体 E2E・シミュレータは手元でも CI でも回さない。
   - `pnpm run test:changed`（`scripts/run-affected-unit-tests.mjs`）は、変えたファイルを `import` でたどるテストに加え、リポジトリのファイルを自分で開くテスト（CSS・辞書・`DESIGN.md`・公式スキル・依存の境界・CLI など）を毎回すべて流す。共通の設定や依存を変えたときは全件を流す。
   - `main` の Ruleset 必須チェックは高速組（`Required CI`, `Desktop build and checks`, `Dependency security`）。通常 PR では重い E2E・クロスプラットフォーム組をスキップし、`selection-proof`・`shared-sync-model`・`public-packages`・`sigma-ai-package` 等の対象パス変更時のみ該当契約ジョブを走らせる。
2. **UI・見た目の変更（Figma 照合）**:
   - 配置・余白・色・文字サイズ・アイコン統一・文字切れの確認は、重い Playwright E2E spec を増やすのではなく、Figma 基準画面・部品集および [`DESIGN.md`](DESIGN.md) / `design-system/*` / `layout-audit`（`pnpm run layout:audit`） / `styles-sync` で検証する。
3. **不具合修正・テスト追加の原則（重複排除）**:
   - 分岐・境界値・データ変換・永続化は単体・契約テストで再現・固定する。下位層や Figma / `DESIGN.md` 照合で担保できる確認のために新しい Playwright E2E spec ファイルを増やさない。
   - E2E・実アプリ検証は機能マップ（[`.agents/skills/verify-sigma-studio/features/`](.agents/skills/verify-sigma-studio/features/README.md)・Issue #733）の代表導線に絞る。
4. **配布直前の全体検証（TODO チェックリスト＆機械保証）**:
   - PC リリース統合（`Atsu-Taiyo/integrate-*`・`Atsu-Taiyo/release-*`・`full-ci` ラベル・`push` to `main`・`workflow_dispatch`）と iPad TestFlight 配信直前の全体回帰 E2E・実機／シミュレータ確認は [`docs/testing-strategy.md`](docs/testing-strategy.md#配布直前の-todo-チェックリスト) に集約して一括 1 回で通し、出た差分は統合ブランチ上で微調整する。
   - 配布タグ作成時は `release.yml` の `full-ci-gate`（`scripts/check-release-full-ci.mjs`・手元確認は `pnpm run release:check-ci`）が対象コミットのフル CI（`Required CI`・`Browser tests`）通過を機械検証する。
   - **配布後の一時ビルド削除（毎回実行）**：配信先（GitHub Releases / TestFlight 等）での公開・配信成功確認と後続検証がすべて完了した後、最終ステップとして `pnpm run release:clean-scratch --version <版またはビルド番号> --dry-run` で対象を確認し、問題なければ `--dry-run` を外して今回作った再生成可能な一時ビルド（`tmp/release-build-<版>` / `tmp/ipad-build-<番号>` 内の展開済み `.app`・`profiles`・`cli`・`DerivedData`・`.next` 等）を削除する。アーカイブ（`*.xcarchive`）・`*.dSYM`・署名済み配布物・検証レポート／証跡画像・Git 追跡ファイル・使用中ディレクトリは自動保護される。実行結果の削除対象・概算容量・前後空き容量・保留理由を報告する（詳細は [`docs/testing-strategy.md`](docs/testing-strategy.md#配布後のクリーンアップ毎回必須)）。

## AIスキルと図・イラストの方針

- 公式スキルの定義は `apps/desktop/electron/official-skill-definitions.ts`、本文は `apps/desktop/electron/official-skills/<name>/SKILL.md`。一覧・追加の手順は `docs/mcp-local-app.md` の「公式スキル」を参照する。本文は `SKILL_CONTENT_MAX_LENGTH` (12,000字) 以内にし、frontmatterの `description` は定義と同じ文にする。
- スキル本文はローカルMCPが公開するツール名で書く。本文編集は `insert_content` / `edit_text` / `edit_problem` / `organize_blocks`。その内部実装の名前 (`insert_body_content` など) は公開されないので書かない。現在の `inputSchema` を優先し、例は実際のツールが受理するものだけを載せる (`electron/official-skills.test.ts` と `mcp/sigma-doc-mcp-official-skill-examples.test.ts` が守る)。
- AIへの指示は規則ごとに1か所へ置く。毎ターンの規則は `dictionaries/{ja,en}/prompt.ts` の厳守事項 (`editTurnHardRules`)、ツールをまたぐ方針は同じファイルのMCP編集方針の節、ツール固有の使い方は `mcp/sigma-doc-mcp-server-core.ts` のそのツールの説明とinputSchema。server instructions はサーバーの素性だけにする (Codexでは各ツール説明の前に毎回付き、Claudeでは約4,000字で切られる)。一覧は `docs/mcp-local-app.md` の「AIへの指示の置き場所」。
- 図・図解・模式図・イラスト・挿絵は `insert_svg_image` (静的SVG1枚) を既定にする。関数グラフは `insert_graph`、立体は `insert_graph3d`、表は `insert_table`、図に重ねる文字注記・強調・吹き出しだけ `insert_shape`。部品ごとに編集したい図もSVGで描き、`convert_svg_image` (画面の「図形に変換」と同じ変換器。提案は `replaceOverlayShape`、AIの変換だけ極細を細に切り上げる) で分解する (`insert_shape` で作り直さない)。分解されやすい書き方は公式スキル `official-svg-figure` (`sigma-svg-figure/SKILL.md`) が持ち、変換器 (`lib/svg-to-sigma.ts`・`features/drawing/svg-*.ts`) の対応範囲と合わせる。この方針を変えるときは、厳守事項と `svgImageGuidance` (ja/en)、`insert_svg_image`・`insert_shape` の説明、公式スキル `official-svg-figure`、`docs/mcp-local-app.md` を揃え、文言を固定しているテストも更新する。
- SVGの制約 (xmlns・viewBox必須、style・use・foreignObject不可、TeXは解釈されない) は `lib/ai/svg-image.ts` が正本。SVGは本文と独立した画像レイヤーで、本文は回り込まない。
- 提案を作る新しい書き込みツールは `electron/ai-edit-shared.ts` の `WRITE_CAPABLE_MCP_TOOL_NAMES` にも足す。足さないと、その実行が編集案ではなく「回答」として扱われる。
- 英語UIの文言は、SSR (`renderToStaticMarkup`) では常に日本語で描かれる。テストは `createTranslator("en", ...)` で辞書を直接引く。

## デスクトップ版の開発・動作確認

- Sigma Studioの開発・動作確認は、Electronのデスクトップアプリを基本とする。ブラウザ表示の確認だけでは、デスクトップ版の動作確認完了としない。
- 通常の画面開発では、Electronのウィンドウ内でローカルのNext.js開発サーバーを読み込み、React/CSSの変更をFast Refresh / HMRで反映する構成を使う。ファイル保存・AI・ローカルMCPはElectronの実際のbridgeを通す。
- Electronのmain / preloadを変更した場合は、再ビルドとアプリの再起動で反映する。画面のホットリロードとプロセスの再起動を区別し、未保存の教材を失わないようにする。
- 開発サーバーへの接続とファイル監視は開発時に限定し、配布版の静的ファイル読み込み・ビルド処理・セキュリティ境界を維持する。
- ホットリロード環境が未整備なら、デスクトップ開発環境を整える際に起動スクリプトと読み込み先の切り替えを実装する。既存サーバーのポートと対象リポジトリを確認し、起動したElectronがこのチェックアウトの画面を読み込んでいることを検証する。
- 動作確認では、実際にソース変更がElectronの画面へ反映されることを確認する。main / preloadの監視を実装した場合は自動再ビルド・再起動も確認する。保存・AI・MCP等は変更に関係する機能を実アプリで検証し、未確認の項目を区別して報告する。

- Mac 上の自動テスト・動作確認（Playwright Electron / ブラウザ E2E・`verify-sigma-studio`・`layout:audit`・配布版 `Sigma Studio.app`・iPad シミュレータ）は、実画面の GUI 操作自体が目的の場合を除き、すべてバックグラウンド非表示で実行し作業中のフォーカスを奪わない。配布版 `.app` の検証でも `open -a` は使わず `SIGMA_HEADLESS=1` / `--headless` で起動する（詳細: `docs/testing-strategy.md`・`CONTRIBUTING.md`）。

`mise exec -- pnpm run electron:dev` でホットリロード対応のデスクトップ版を起動する。開発データは既定で `tmp/desktop-dev-profile` に分離する。静的ビルドの再現確認には `pnpm run electron:preview` と複製した `SIGMA_STUDIO_USER_DATA_DIR` を使う。手順と終了・再起動の扱いは `CONTRIBUTING.md` を参照し、作業開始時に現在の起動処理も確認する。

共同編集の接続先は、要るコマンドにだけ環境変数で渡す。メインのチェックアウトにある参照ファイル (`.env*.op`) から目的の1つを選び、`envrun -f <参照ファイル> -- <コマンド>` (`op run --env-file` と同じ) で起動する。引数なしの `envrun` は参照ファイルをすべて読み、ローカルバックエンド用の値がクラウド用を上書きする。テスト・lint・型検査には渡さない。手順は `CONTRIBUTING.md` の「共同編集を有効にした開発起動」。
