# Sigma Studio CLI

`sigma.cjs` は Linux VM 上の教材を既存の Sigma Studio MCP ツールで扱います。Node.js 24 と、Linux x64 または arm64 の環境で実行します。

## ビルドと実行

リポジトリのルートで `pnpm run sigma:build` を実行すると、`apps/desktop/dist-cli/sigma.cjs` ができます。このファイルを VM に配置します。教材の保存先は `data` の親ディレクトリを `--profile` または `SIGMA_STUDIO_USER_DATA_DIR` で指定します。

```sh
export SIGMA_STUDIO_USER_DATA_DIR="$PWD/sigma-profile"
node sigma.cjs status
node sigma.cjs list
node sigma.cjs tools read_local_document
node sigma.cjs --agent "Grok Bot" call insert_content --input-file edit.json
node sigma.cjs proposals list
```

リポジトリで試す場合は `pnpm run sigma -- --profile tmp/sigma-profile status` を実行できます。ソースを編集したら `pnpm run sigma:build` で更新します。

## コマンド

| `node sigma.cjs` に続ける引数 | 動作 |
| --- | --- |
| `status` | CLI の版、保存先、承認待ちの提案グループ数を返す |
| `list [--workspace <id>]` | ワークスペース、フォルダ、教材の一覧を返す |
| `search <query>` | 保存済みの教材を横断検索する |
| `active` | プロファイルに記録されたアクティブな教材の `fileId` を返す |
| `read <fileId> [--full]` | 教材の概要と revision を取得する。全文の SigmaDoc JSON は `--full` で取得する |
| `tools [name]` | 公開ツールの一覧、または指定ツールの説明と `inputSchema` を返す |
| `call <tool> [--input <json> \| --input-file <path>]` | 公開ツールを呼ぶ。引数の既定値は `{}` |
| `proposals list [--file <fileId>]` | 承認待ちの提案グループと `proposalId` を返す |
| `proposals wait <proposalId> [--timeout <seconds>]` | プロファイル上の提案の判断を待つ。既定は 300 秒 |
| `skill print` / `skill export <directory>` | エージェント用の `SKILL.md` を表示または書き出す |
| `mcp` | 同じツールを stdio MCP で提供する |

通常は JSON を出力し、失敗時は終了コード 1 を返します。`skill print` は Markdown、`mcp` は MCP プロトコルを出力します。ライブラリを直接削除するツールなど、破壊的操作として注釈されたツールには `--yes` が必要です。

## 提案と実行環境

教材を編集するツールは VM の `data/proposals` に承認待ちの提案を保存します。作成元は `external` で、`--agent <name>` を渡すと表示名が記録されます。デスクトップに届いた提案の反映にはアプリでの手動承認が必要です。VM とユーザーのアプリの間で教材や提案を受け渡す方式は検討中です。

教材台帳の排他にはデスクトップと同じ `fs-native-extensions` の N-API バイナリを使います。バイナリは CLI に同梱され、Node が読み込む間だけ一時ディレクトリに展開されます。`TMPDIR` は書き込みとネイティブモジュールのロードが可能な場所を指定してください。PDF 添付のレンダリングと Codex の生成画像はデスクトップのランに依存します。ページの描画やログインが必要なツールにはデスクトップのブリッジが必要です。
