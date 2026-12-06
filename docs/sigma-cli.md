# Sigma Studio CLI

`sigma` は Mac 上の Sigma Studio が管理する教材を、ターミナルや外部 AI エージェントから扱うコマンドです。配布版には Electron と CLI が同梱されます。

## インストール

```sh
"/Applications/Sigma Studio.app/Contents/Resources/bin/sigma" install --dry-run
"/Applications/Sigma Studio.app/Contents/Resources/bin/sigma" install
sigma status
```

導入先は `~/.local/bin/sigma` と `~/.agents/skills/sigma/SKILL.md` です。Claude Code と Grok Build 向けに、`~/.claude/skills/sigma` と `~/.grok/skills/sigma` から共通スキルへの相対リンクを作ります。既存のリンクが別の場所を指す場合やスキル本文が異なる場合は、既存の内容を保護してエラーを返します。PATH に `~/.local/bin` が入っていない場合は、上記の絶対パスで実行できます。

## コマンド

| コマンド | 動作 |
| --- | --- |
| `sigma status` | CLI の版、保存先、同じ保存先のアプリの起動状況、承認待ちの提案グループ数を返す |
| `sigma list [--workspace <id>]` | ワークスペース、フォルダ、教材の一覧を返す |
| `sigma search <query>` | 保存済みの教材を横断検索する |
| `sigma active` | 最後に保存されたアクティブな教材の `fileId` を返す |
| `sigma read <fileId> [--full]` | 教材の概要と revision を取得する。全文の SigmaDoc JSON は `--full` で取得する |
| `sigma tools [name]` | 公開ツールの一覧、または指定ツールの説明と `inputSchema` を返す |
| `sigma call <tool> [--input <json> \| --input-file <path>]` | 任意の公開ツールを呼ぶ。引数の既定値は `{}` |
| `sigma proposals list [--file <fileId>]` | 承認待ちの提案グループと `proposalId` を返す |
| `sigma proposals wait <proposalId> [--timeout <seconds>]` | 提案の判断を待つ。既定は 300 秒。却下も判断済みとして返す |
| `sigma open <fileId>` | 指定した教材をアプリで開くよう要求する。起動中は同じ保存先のウィンドウへ転送し、停止中はアプリを起動する |
| `sigma install [--dry-run]` | コマンドへのリンクとエージェント用スキルを導入する |
| `sigma skill print` / `sigma skill export <directory>` / `sigma skill install [--dry-run]` | スキル本文を表示、指定フォルダへ書き出し、またはローカルに導入する |
| `sigma skill official [id]` | アプリ同梱の公式スキルを一覧表示するか、指定した本文を表示する |
| `sigma mcp` | 同じ公開ツールを stdio MCP で提供する |

出力は JSON です。スキル本文の表示は Markdown、`mcp` は MCP プロトコルを出力します。コマンドやツールの失敗、提案待ちのタイムアウトは終了コード 1 を返します。`open` の `submitted:true` はアプリへの起動要求を送ったことを表します。開いた結果は `sigma active` で確認できます。

保存先は既定で `~/Library/Application Support/Sigma Studio` です。`--profile <path>` または `SIGMA_STUDIO_USER_DATA_DIR` は `data` の親ディレクトリを指定します。CLI とアプリで同じ保存先を使います。アプリを閉じていてもローカル教材を読み、提案を保存できます。ページ描画やログインが必要なツールは同じ保存先のアプリを起動して使います。

```sh
sigma tools read_local_document
sigma call read_local_document --input '{"fileId":"file_example"}'
sigma --agent "Grok Bot" call insert_content --input-file edit.json
sigma proposals list
```

編集ツールは承認待ちの提案を作成します。アプリの AI 提案画面では「外部AI」と表示され、`--agent` を渡すとエージェント名も表示されます。アプリで自動承認を有効にしていても、この経路の提案には利用者の判断が必要です。教材・フォルダ・設定などの直接更新は各 MCP ツールの契約に従います。削除としてマークされたツールは、利用者が実行を指示したときに `sigma call <tool> --input-file <path> --yes` で実行します。stdio MCP の削除を許可するには、利用者がサーバー起動時に `sigma mcp --yes` を指定します。

## エージェントから使う

- **Grok Bot** は Mac アプリの **Settings → Computer → Your computer → Execution on this computer** を許可します。`sigma skill export ./sigma` で書き出したスキルを Bot 側のスキルライブラリに登録し、コマンドをユーザーの Mac で実行するよう頼みます。Grok Bot のカスタム stdio MCP はクラウド側で実行されます。 [Grok Bot のコンピューター設定](https://docs.grok.com/grok-bot/computer-and-apps) ・ [Grok Bot の MCP](https://docs.grok.com/grok-bot/mcp)
- **OpenAI dots** は ChatGPT デスクトップアプリで **Your computer** を許可し、Mac 上に `sigma install` でスキルを導入します。dot に依頼すると、Mac 上の Work / Codex タスクが `sigma` を実行する構成です。 [Getting started with your dot](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot) ・ [Computers and apps](https://learn.chatgpt.com/codex/dots/computers-and-apps)
- **Claude Code、Codex、Grok Build** は Mac 上で `sigma install` してから「sigma で教材を探して」のように頼みます。MCP クライアントとして接続する場合は、コマンドに `sigma` の絶対パス、起動引数に `mcp` を設定します。

### Codex のサンドボックス

macOS の `codex exec` の既定サンドボックスで、作業ディレクトリ外に置いた一時保存先に対して `sigma status` と `sigma read` は成功し、提案ファイルへの書き込みは `EPERM` で拒否されました。同じ保存先に `--sandbox workspace-write --add-dir` で書き込みを許可すると、提案を保存できました。

```sh
codex exec --sandbox workspace-write \
  --add-dir "$HOME/Library/Application Support/Sigma Studio" \
  'sigma で指定した教材の編集提案を作って'
```

別の保存先を使う場合は、そのプロファイルのパスを許可します。ホストが追加ディレクトリを設定できないときは、対象の `sigma` コマンドに対するホストの個別実行承認を利用します。dots のホストで同じ許可を設定する操作は未確認です。

## 開発中の実行

リポジトリルートで `pnpm run sigma -- --profile tmp/desktop-dev-profile status` を実行します。CLI のソースを変更した後は `pnpm run electron:build` で再バンドルします。`open` を開発版で試すときは、同じプロファイルを指定して `pnpm run electron:preview` の静的出力を用意してください。
