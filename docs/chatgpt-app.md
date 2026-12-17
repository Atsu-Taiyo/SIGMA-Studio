# ChatGPT 用アプリの道具

ChatGPT 用の Sigma Studio アプリ（プラグイン）が公開する MCP の道具です。計画は `docs/reports/chatgpt-app-submission-plan.md`（graysby の作業ツリー）にあります。この文書は第1段階の道具だけを扱います。

## 置き場所と使い方

- 実装は `apps/desktop/src/features/chatgpt-app/` にあり、入口は `index.ts` の `registerSigmaChatGptTools` です。
- 動かすのは Internal のリモート MCP Worker（`apps/chatgpt-mcp`）です。Worker は、ほかの公開ソースと同じく `scripts/sync-public-worker-sources.mjs` でこのモジュールを写します（`apps/desktop/src` のうち import されるものだけが写ります）。
- Workers で動くように、Node の API（`node:*`、`Buffer`、`process`、ファイル、`AsyncLocalStorage`）は使いません。呼び出しの間で状態も持たないので、Worker は要求ごとに MCP サーバーを作れます。
- 外から使う SDK は `McpServer` の型だけです。

```ts
registerSigmaChatGptTools(server, {
  collaboration: (path, init) => fetch(...), // 共同編集 Worker のエージェント用 API。Authorization は Worker が付ける
  openUrl: (catalogNodeId) => "...",         // 「Sigma Studio で開く」のリンク（カタログのノード ID から）
  locale: "ja",                              // 結果の文の言語（ja / en）
});
```

- 使うルートは、CLI の共有教材の道具（#555、`apps/desktop/cli/agent-client.ts`）と同じものだけです。
  - `GET /agent/whoami`
  - `POST /catalog/delta`
  - `GET /documents/:id/snapshot`
  - `POST /documents`
  - `POST /documents/:id/initialize`
  - `POST /documents/:id/approve`
- 共有サーバーの契約（`apps/desktop/cli/server-contract.ts`）は変えていません。範囲・各分の上限・保護版・作成上限の検査は、サーバーがエージェント用トークンと同じ経路で行います。

## 道具

| 道具 | read / destructive / openWorld | 中身 |
|---|---|---|
| `list_materials` | true / false / false | 見える共有教材とフォルダの一覧（新しい順、最大100件） |
| `search_materials` | true / false / false | 題名はすべての教材を、本文・数式・問題は最近変更した30件を検索し、当たったブロックの番号を返す |
| `read_material` | true / false / false | 見出しと問題の目次と、指定した範囲のブロックの本文（Markdown、数式は `$…$` の TeX） |
| `create_material` | false / false / false | Markdown と問題から新しい教材を作り、「Sigma Studio で開く」リンクを返す |
| `add_to_material` | false / false / false | 既存の教材の末尾に Markdown と問題を足す。既存の本文は変えない |
| `get_profile` | true / false / false | つないでいるアカウントと、この接続でできること（メールアドレスは返さない） |

- 削除・移動・既存の本文の書き換えをする道具はありません。
- 結果には、利用者・トークン・ブロックの内部 ID を入れません。カタログのノード ID は「Sigma Studio で開く」のリンクの中にだけ現れます。教材は `materialId`（共有教材の ID）で、ブロックは本文の中の番号（1から）で指します。
- `create_material` は、同じ日に同じ題名・内容・置き場所で呼び直すと、操作 ID が同じになるので同じ教材を返します（ChatGPT の再試行で教材が二重にできないようにするため）。
- `add_to_material` は、AI 編集の承認（`approve`）として末尾のブロックの後ろに足します。末尾のブロックのハッシュを事前条件にするので、間に誰かが変えたら `PROPOSAL_CONFLICT` で止まります。サーバーは AI の最初の変更の前の版を保護して残し、「過去の版」から戻せます。
- 「Sigma Studio で開く」のリンクは、カタログのノード ID からホストが作ります（`openUrl`）。
  - アプリの共有リンク（`sigma-studio://share/document/<ノード ID>`）と同じ ID です。
  - ChatGPT からリンクを押しても利用者の認証は付きません。そのため Worker は `https://<MCP の origin>/open/document/<ノード ID>` を返し、そのページがアプリを開きます。
- 断るときは `isError` の結果に、利用者向けの文と大文字のコード（例: `[READ_ONLY]`）を入れます。文は `ai.chatgptApp` の辞書にあります。料金・プラン・アップグレードは書きません（OpenAI の審査基準で禁止されているため）。

## 確かめ方

- `pnpm --filter @sigma-studio/desktop exec vitest run src/features/chatgpt-app`
  - `tools.test.ts`
    - 6つの道具の結果と断る場合を確かめます。
    - メモリ上の共有サーバー（`tests/helpers/chatgpt-app-server.ts`）は、実際の Yjs の共有文書を持ちます。承認は Internal の `room.ts` と同じく、事前条件の検査と `createAiEditSessionDocumentDraft` で再生します。
  - `worker-runtime.test.ts`
    - Internal の Worker と同じ設定（`mathlive` を `mathlive/ssr` に置き換える、worker 向けの条件）で bundle します。
    - そのうえで、Web の標準 API だけがある V8 の文脈で道具を動かします。
  - `architecture.test.ts`
    - Node・デスクトップ版・CLI・ローカル MCP・UI を import していないことを確かめます。

## 残っていること

- `get_profile` の表示名: `whoami` が `displayName` を返せば表示し、無ければ `null` です（Internal 側で `whoami` に足す予定）。
