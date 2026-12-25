# Sigma CLI — AI エージェント向けクイックスタート

**Sigma CLI（`sigma.cjs`）** を使うと、macOS / Linux のターミナルや AI エージェント（Meta Muse / Claude Code / Codex / Cursor / Grok など）から、SIGMA Studio の教材（`.sigma` および共有教材）を直接作成・編集・自動検品・PDF 出力できます。

> **AI エージェントにこのページを渡すだけで自動導入できます**
>
> ```text
> https://github.com/Atsu-Taiyo/SIGMA-Studio/blob/main/CLI.md を読んで Sigma CLI を導入して
> ```

---

## 1. ワンライナー自動導入（SHA-256 自動照合つき）

要件: **Node.js 24 以上**（macOS / Linux x64・arm64）

```sh
curl -fsSL https://raw.githubusercontent.com/Atsu-Taiyo/SIGMA-Studio/main/apps/desktop/cli/install-sigma.sh | sh -s -- --latest ./sigma.cjs
```

- GitHub Releases から最新の `sigma.cjs`（`v*` と CLI 単独リリース `cli-v*` の両方を対象に最大バージョンを自動選択）を取得し、GitHub の SHA-256 ダイジェストと照合してから原子的に配置します。
- 起動できる Chromium が無ければ、PDF 書き出し用のヘッドレスシェルも自動で導入・確認します。

### 導入オプション（必要に応じて `--` の後ろに追加）

| オプション | 用途 |
| --- | --- |
| `--latest [./sigma.cjs]` | 最新の公開リリースから自動取得（保存先省略時は `./sigma.cjs`） |
| `--tag <tag> [./sigma.cjs]` | 特定の版を指定して導入（例: `--tag v0.2026.1267`、`--tag cli-v0.2026.941`） |
| `--skip-chromium` | Chromium 導入をスキップして `sigma.cjs` だけ配置（手元の JSON 編集・テンプレ参照のみ使う場合） |
| `--with-deps` | Linux 非 root 環境で `sudo` を使って OS の共有ライブラリも同時導入 |
| `--without-deps` | Linux root 環境（コンテナ等）で OS ライブラリ導入を省略 |

---

## 2. AI エージェント向けセットアップ確認

導入後、作業を始める前に次を順に実行します。

```sh
node --version
node ./sigma.cjs --version
node ./sigma.cjs doctor --verify-chromium
```

続いて、同梱の運用ガイドと公式スキルを読み込みます（オフライン実行可）。

```sh
# 1) CLI 用の運用ガイド・紙面デザイン指針を表示して作業指示として読む
node ./sigma.cjs skill print

# 2) 同梱の公式スキル一覧（問題・数式・表・グラフ・図解・画像再構成など）を確認
node ./sigma.cjs skill list
node ./sigma.cjs skill show sigma-problem-authoring

# 3) エージェントのスキルフォルダへ一括書き出し（任意）
node ./sigma.cjs skill export .agents/skills --all
```

---

## 3. デザインテンプレートの参照・適用・登録

ログイン不要・オフラインで、公式テンプレート 9 種・ユーザー登録テンプレート・CLI 組込 2 種を調べ、教材に適用したり新しいテンプレートとして登録したりできます。

### 調べて参考にする・教材を作る

```sh
# テンプレート一覧（公式 9 種・ユーザー登録・CLI 組込 2 種）
node ./sigma.cjs template list

# デザイン構造（用紙・余白・段組・柱・書体・色・枠・見本ブロック JSON・update_page_layout パッチ）を参照
node ./sigma.cjs template show guided_examples

# 紙面の見た目も PNG で確認（既定: 公式=teacher、ユーザー/CLI=student）
node ./sigma.cjs template show todai --png-dir ./tpl-preview

# テンプレートから手元教材を新規作成
node ./sigma.cjs local create exam.sigma --template todai --title "数学演習"
```

### 画像・PDF・既存教材からテンプレートを作って登録する

1. 画像はそのまま視覚確認し、PDF を直接読めない環境では `pdftoppm -png -r 150 input.pdf page` 等でページ画像化します。
2. `node ./sigma.cjs skill show official-image-material` の分解ルール（本文・数式・問題・表・グラフ・SVG の切り分け）と、近い公式テンプレートの `node ./sigma.cjs template show <template>` 結果を参考に `draft-template.sigma` を組み立てます。
3. `node ./sigma.cjs local check draft-template.sigma --paper` と `node ./sigma.cjs local preview draft-template.sigma --review ./review` で元画像と見比べて調整し、再利用しやすい汎用プレースホルダに整えます。
4. 検証してからテンプレートとして登録します（デスクトップ版導入済み端末ではアプリのテンプレートギャラリーと自動共有、Linux VM 等では `~/.config/sigma/data/templates.json` に保存）。

```sh
node ./sigma.cjs template save draft-template.sigma --name "週テストB5" --dry-run
node ./sigma.cjs template save draft-template.sigma --name "週テストB5"
# 既存ユーザーテンプレの更新・改名・削除
node ./sigma.cjs template save revised.sigma --update <templateId>
node ./sigma.cjs template rename <templateId> --name "週テストB5改訂版"
node ./sigma.cjs template delete <templateId> --yes
```

---

## 4. 手元教材（`.sigma`）の作成・自動検品・PDF 出力

ログイン・トークン不要で完結します。

```sh
# 1) 作成と構造確認
node ./sigma.cjs local create lesson.sigma --title "二次関数" --paper-size B5
node ./sigma.cjs local read lesson.sigma --full

# 2) 本文・問題・表・グラフ・SVG の編集（local tools <name> で引数確認）
node ./sigma.cjs local call lesson.sigma edit_problem --input-file problem.json --dry-run
node ./sigma.cjs local call lesson.sigma edit_problem --input-file problem.json

# 3) 書体整形・図表配置合わせ・検査
node ./sigma.cjs local typography lesson.sigma textbook --revision <rev>
node ./sigma.cjs local fit lesson.sigma --revision <rev>
node ./sigma.cjs local check lesson.sigma --paper
node ./sigma.cjs local lint lesson.sigma

# 4) 紙面の目視レビュー（一覧シート・原寸 PNG・前後差分）と PDF 書き出し
node ./sigma.cjs local preview lesson.sigma --review ./review
node ./sigma.cjs local pdf lesson.sigma lesson.pdf
```

---

## 5. 共有ワークスペース連携 ＆ MCP サーバー

SIGMA Studio アプリで共有中の教材を扱う場合は、アプリ側で発行したエージェント用トークン（`sga_...`）を使います。

```sh
# 1) トークン不要で本番サーバーとの契約互換を確認
node ./sigma.cjs check-server

# 2) トークン設定（環境変数または標準入力から安全に保存。コマンド引数やチャットに直書きしない）
# export SIGMA_AGENT_TOKEN="sga_..."   または   printf '%s' "$TOKEN" | node ./sigma.cjs login
node ./sigma.cjs status

# 3) 共有教材の一覧・検索・アップロード・編集・PDF 出力
node ./sigma.cjs list
node ./sigma.cjs search "二次関数" --scope problems
node ./sigma.cjs create "二次関数演習" --parent <folderId> --from lesson.sigma
node ./sigma.cjs pdf <fileId> ./shared-lesson.pdf
```

### Meta Muse で使う場合
- `node ./sigma.cjs skill print` で出力した `SKILL.md` を Muse に渡し、「sigma CLI をカスタムコネクタとして使う」と伝えます。
- エージェント用トークンはチャットに貼らず、**Secure Credentials Store** に登録して `SIGMA_AGENT_TOKEN` としてコネクタへ渡します。
- Sentinel が共有サーバーのドメインへの通信を確認したら、継続利用する場合は「常に許可」を選択します（導入時の GitHub ダウンロード先とは別に扱われます）。

### stdio MCP サーバーとして使う場合

```sh
node ./sigma.cjs mcp
```

---

## 詳細ドキュメント

- 全コマンド・オプション・エラーコード・サーバー互換・配布仕様: [`docs/sigma-cli.md`](docs/sigma-cli.md)
- 利用者向け Web ガイド: [CLI の使い方とコマンド一覧](https://sigma.chocoschools.com/docs/cli/)
