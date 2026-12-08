# 共有教材を Linux VM から操作する

`sigma.cjs` は Sigma Studio で共有した教材を共同編集サーバー経由で扱います。Mac の電源が切れていても、Linux VM から読み書きできます。編集はサーバーに反映され、利用者のアプリに同期されます。変更を戻すときはアプリの「過去の版」を使います。

## VM の準備

Linux x64 または arm64 と Node.js 24 が必要です。配布元が用意した `sigma.cjs` を VM に配置します。ソースから作る場合は、デスクトップと同じ `SIGMA_COLLABORATION_URL` と、組み合わせを検証したサーバーのデプロイ SHA を `SIGMA_COLLABORATION_REVISION` に設定して、リポジトリルートで `pnpm run sigma:build` を実行します。成果物は `apps/desktop/dist-cli/sigma.cjs` です。

VM の secret に、アプリで発行したエージェント用トークンを `SIGMA_AGENT_TOKEN` として設定します。端末で設定する場合は `node sigma.cjs login` の標準入力へトークンを渡す方法もあります。接続を確認してから `$XDG_CONFIG_HOME/sigma/agent-token`（未設定なら `~/.config/sigma/agent-token`）に所有者専用の権限で保存します。環境変数がある場合は環境変数が優先されます。

```sh
node sigma.cjs status
node sigma.cjs list
node sigma.cjs tools read_local_document
```

ビルド時の接続先と revision は、同名の環境変数で上書きできます。revision を上書きする開発環境では、CLI の下書きスキーマと一致することを確認したサーバーを指定します。`status` はサーバーが返す revision と一致しないと失敗します。エージェント用トークンに対応する前のサーバーにつなぐと、サーバーと通信するコマンドは `AGENT_TOKENS_UNSUPPORTED`（接続先がまだ対応していない）で終了し、教材やトークンの保存には進みません。接続先には HTTPS のオリジンを指定します。HTTP はローカルテスト用のループバックで使えます。

## コマンド

| `node sigma.cjs` に続ける引数 | 動作 |
| --- | --- |
| `login` | 標準入力からトークンを受け取り、接続を確認して保存する |
| `status` | 接続先、ラベル、権限、共有範囲、期限、サーバー revision を返す |
| `list [--workspace <id>]` | トークンの範囲にある共有教材とフォルダを一覧する |
| `search <query>` | 共有教材の本文を横断検索する |
| `read <fileId> [--full]` | 最新の文書 revision と教材の概要を読む。`--full` で SigmaDoc JSON を読む |
| `tools [name]` | 利用できるツールの一覧、または指定ツールの説明と `inputSchema` を返す |
| `call <tool> [--input <json> \| --input-file <path>] [--dry-run] [--yes]` | 公開ツールを呼ぶ。教材編集の成功時は操作 ID・変更対象・文書 revision を返す |
| `skill print` / `skill export <directory>` | エージェント用の `SKILL.md` を表示または書き出す |
| `mcp [--yes]` | 同じ共有教材ツールを stdio MCP で提供する |

編集に指定する `expectedRevision` は `read` の値を使います。`list` に含まれる `revision: 0` は文書のスナップショットをまだ読んでいないことを表します。`--dry-run` は既存の編集ツールで下書きを検証し、下書きと差分を返します。削除ツールを実行する場合は、利用者の指示に基づいて `--yes` を付けます。

書き込みはトークンと教材の組み合わせごとに UTC の各分30件までです。まとめられる変更は1回の編集ツール呼び出しにまとめてください。上限に達すると `AGENT_APPROVAL_LIMIT` と再試行できる時刻 `error.details.retryAt`（UTC）が返ります。CLI は次の UTC の分の開始時刻と `Retry-After` の指定のうち遅い方まで、同じ状態ディレクトリからの承認送信を見合わせます。時刻を過ぎた後に同じ引数で実行すると、保存済みの操作 ID で処理を再開します。

元に戻す場合は、利用者がアプリの「過去の版」を開きます。初回のエージェント編集や、人間の変更後の最初のエージェント編集の直前の版は、サーバーが保護版として残し、一覧でも保護版と分かるように表示されます（表示はアプリのトークン管理 #554 に含まれます）。エージェントが続けて編集した場合は同じ保護版が残ります。

すでに送った操作の応答を受け取れなかったときは、同じ引数で再実行すると保存済みの操作を再試行します。そのための状態は `$XDG_STATE_HOME/sigma`（未設定なら `~/.local/state/sigma`）にサーバーとトークンごとに分けて保持します。`--profile <directory>` でその親ディレクトリを指定できます。通常の出力は JSON で、失敗時は終了コード 1 です。共同編集サーバーが要求を断ったときは、どの要求（認証の確認、一覧、読み取り、画像、承認）でも、サーバーの理由をそのまま `error.code` に入れ、HTTP の状態を `error.details.status` に添えます。`error.message` と `error.nextAction` は、理由ごとの意味と次にすることです（`apps/desktop/cli/server-failure.ts` の表。同じ理由でも、読み取り・画像・承認のどれを断ったかで意味が変わるものは分けています）。`error.retryable` が true なら、エージェントが待つか読み直すか編集を作り直せば通ります。false なら、利用者かサーバーの側で何かが変わるまで通りません。たとえば承認の時点でトークンが失効していれば `AGENT_TOKEN_INVALID`、書き込みが許されていなければ `AGENT_TOKEN_FORBIDDEN` で、トークンや権限を確かめるよう案内します。共有したアプリが最初の内容をまだ送っていない教材を読めば `NOT_INITIALIZED` で、そのアプリでの同期を待つよう案内します。この CLI の知らない理由のときだけ、HTTP の状態から案内を決めます。`mcp` はプロトコル、`skill print` は Markdown を出力します。

## ボットで使う

- **Grok Bot** はクラウドの computer に `sigma.cjs` を配置し、`node --version` と `node sigma.cjs status` を実行します。Grok Bot のクラウド computer とコマンドラインの資格情報はアカウント内の Bot 間で共有されるため、トークンをその computer 上の Bot が利用できる前提でスコープを設定します。 [Grok Bot のクラウド computer](https://docs.grok.com/grok-bot/computer-and-apps)
- **OpenAI dots** のクラウド computer で任意の CLI を常用できるかは未確認です。クラウドの Codex タスクを使える環境では、そのタスク内で Node.js の版、成果物へのアクセス、共同編集サーバーへの HTTPS 接続を `node sigma.cjs status` で確認します。 [dot の computers](https://learn.chatgpt.com/docs/dots/computers-and-apps) ・ [Codex Cloud](https://learn.chatgpt.com/docs/cloud)
- **Claude Duet** の VM での任意コマンド実行と HTTPS の外部接続は未確認です。VM 上でファイルを配置でき、端末を使える場合は `node --version` と `node sigma.cjs status` を順に実行します。

### Meta Muse

- Muse に `sigma.cjs` を配置し、書き出した `SKILL.md` をそのまま渡して「sigma CLI をカスタムコネクタとして使う」と頼みます。VM に Node.js 24 がなければ導入し、`node sigma.cjs status` で接続を確認します。 [Muse のカスタムコネクタと実行環境](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse)
- エージェント用トークンはチャットに貼らず、Muse の安全な入力（Secure Credentials Store）からコネクタに `SIGMA_AGENT_TOKEN` として渡します。CLI は受け取った代替の値を `Authorization: Bearer` に載せます。Muse の設計では Sentinel が許可した通信で、出口で実際の資格情報に差し替えます。 [Muse の資格情報とネットワーク通信](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse)
- Sentinel が `SIGMA_COLLABORATION_URL` のドメインへの通信を確認したら、同じ用途で繰り返し使う場合に「常に許可」が表示されれば選びます。CLI 実行時の通信先はそのドメインだけです。CLI や Node.js を導入する際のダウンロード先は別に許可します。 [Muse の安全性とプライバシー](https://muse.ai/security-and-privacy)

Muse の実 VM での Node.js の標準搭載、カスタムコネクタへの資格情報の受け渡しと差し替え、CLI の実行、リモート MCP の利用は未確認です。

## 配布方法

配布先を決めたら、成果物の HTTPS URL と SHA-256 を添えて案内します。リポジトリの `apps/desktop/cli/install-sigma.sh` は、利用者が指定したディレクトリに検証済みのファイルを配置する例です。

```sh
sh install-sigma.sh "$SIGMA_CLI_ASSET_URL" "$SIGMA_CLI_SHA256" ./sigma.cjs
```

単体ファイルには台帳の排他に使う `fs-native-extensions` の Linux バイナリが含まれます。実行時は `TMPDIR` 配下で一時展開するため、ネイティブモジュールをロードできる書き込み可能なディレクトリが必要です。Node.js のない VM 向けには SEA が候補です。Node 24 の SEA ではネイティブモジュールを一時ファイルに展開して読み込めます。公式文書には Linux arm64 の Docker コンテナ上で postject した ELF の制約があるため、配布する場合はアーキテクチャ別に実行まで検証します。 [Node.js 24 の SEA](https://nodejs.org/download/release/v24.22.1/docs/api/single-executable-applications.html)
