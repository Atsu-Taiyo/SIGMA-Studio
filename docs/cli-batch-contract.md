# CLI バッチ操作のサーバー契約（提案）

対象は Issue #692 / #693 の CLI バッチ適用です。クライアント実装は
`apps/desktop/cli/batch-apply.ts` にあり、本書はそのクライアントが前提にする
**サーバー側の提案契約**です。実現にはサーバーの追加実装とデプロイが必要です。

## 入力と前提

- 入力は `apps/desktop/cli/batch-plan.ts` が作る `sigma-cli-batch-plan/v1` の manifest のみ。
  読み込むのは引数の `manifestFile` だけで、manifest 内の `draftFile` や `outputDir` は
  パスとして一切読まない（パストラバーサル防止）。
- manifest は Zod で検証する。`planId` / `operationId` / `fileId` は UUID、`documents[].fileId` と
  `operationId` は重複不可。`draft` は `CliDraftFileSchema` で検証し、`draft.fileId` と
  `draft.baseRevision` が manifest と一致しなければ拒否する。
- 書込前に共有カタログの実ファイルへ束縛し、`kind=document`、`sharedDocumentId=fileId`、
  `state=active` を確認する。さらに `identity.nodeIds` のスコープ、`access=write`、
  `capabilities.editDocument`、`snapshot.role != viewer` を操作ごとに確認する。
- 書込前に現在の snapshot で `epoch`、`revision`、`beforeHash` を確認し、下書きを適用した
  projected document の `afterHash` を確認する。undo は適用直後の revision / hash が現在と
  完全一致することだけを許可する。
- 書込直前に `whoami` を再確認し、`userId` / `tokenId` が変わっていないこと、書込権限と
  スコープがあることを確認する。サーバーも各要求で認証・whoami・スコープ・権限を再確認し、
  クライアントの申告を信頼しない。
- `apply` / `resume` / `undo` は `--yes` 必須。`status` は読み取り専用で `--yes` 不要。
- 404 / 405 は未対応サーバーとして fail closed し、旧 API へフォールバックしない。
- リクエスト／レスポンス本文、下書き、教材内容はログにもエラーにも含めない。
- 自動リトライはしない。送信後や状態取得で結果を確定できない場合は `unknown` とし、
  `status` で確認させる。`pending` / `conflict` / `unknown` の操作は絶対に送信しない。

## POST /agent/batch/status

操作 UUID ごとの冪等な受領記録を返す。書き込みは行わない。

Request:

```json
{ "planId": "uuid", "operationId": "uuid", "fileId": "uuid", "nodeId": "catalog-node-id" }
```

Response:

```json
{
  "operationId": "uuid",
  "fileId": "uuid",
  "state": "pending | applied | not_applied | conflict | unknown",
  "revision": 12,
  "epoch": 1,
  "hash": "before-or-after-fingerprint",
  "undo": {
    "operationId": "undo-uuid",
    "state": "pending | applied | not_applied | conflict | unknown",
    "revision": 11,
    "epoch": 1,
    "hash": "fingerprint"
  }
}
```

`applied` のときは `revision` / `epoch` / `hash` が必須で、`hash` は計画の `afterHash`、
`epoch` は計画の `epoch` と一致しなければ有効とみなさない。`undo` は省略可能で、
undo が実行済みなら `state="applied"`、`hash` は計画の `beforeHash` と一致する。

| state | 意味 | クライアントの扱い |
| --- | --- | --- |
| `pending` | 受付済み・処理中・結果未確定 | 送信しない |
| `applied` | 適用済み。同じ receipt を冪等に返す | 再適用しない |
| `not_applied` | 未適用が確定 | この場合だけ apply を送信できる |
| `conflict` | epoch / revision / hash / スコープ / 権限 / 既存記録の競合 | 送信しない |
| `unknown` | 判定不能（障害・応答不正など） | 送信しない |

## POST /agent/batch/apply

1 教材・1 操作を原子的に適用する。サーバーは認証と whoami、スコープ、権限を再確認し、
`draft` を検証したうえで、`epoch` / `expectedRevision` / `expectedBeforeHash` /
`expectedAfterHash` を compare-and-swap する。不一致は書き込まず `conflict`（HTTP 409 可）を返す。

Request:

```json
{
  "planId": "uuid",
  "operationId": "uuid",
  "fileId": "uuid",
  "nodeId": "catalog-node-id",
  "epoch": 1,
  "expectedRevision": 11,
  "expectedBeforeHash": "before-fingerprint",
  "expectedAfterHash": "after-fingerprint",
  "draft": { "...": "CliDraftFile.draft（AiEditSessionDraft）" }
}
```

`operationId` の既存 receipt があれば同じ結果を返す（冪等）。未適用が確定している記録がない限り
書き込まない。成功時は適用後の revision / hash を保存し、undo 用に元の before 状態、
draft、after revision / hash を保持する。

Response:

```json
{ "operationId": "uuid", "fileId": "uuid", "state": "applied", "revision": 12, "epoch": 1, "hash": "after-fingerprint" }
```

`hash` は `expectedAfterHash` と一致必須。応答が検証できない場合、クライアントは再送せず
`unknown` として扱う。

## POST /agent/batch/undo

元の操作 UUID に紐づく undo を原子的に実行する。`applied` であり、現在の revision / hash が
適用直後の状態と完全一致し、後続の変更がないことをサーバーが確認する。既に undo 済みなら
同じ receipt を返し、`pending` / `conflict` / `unknown` の undo は再送しない。

Request:

```json
{
  "planId": "uuid",
  "operationId": "original-uuid",
  "fileId": "uuid",
  "nodeId": "catalog-node-id",
  "epoch": 1,
  "expectedRevision": 12,
  "expectedHash": "after-fingerprint",
  "expectedBeforeHash": "before-fingerprint"
}
```

サーバーは undo を新しい受領記録（`undoOperationId`）として保存し、元の `operationId` に紐づける。
元の before 状態へ戻すか、保存済みの逆操作を適用する。応答:

```json
{
  "operationId": "original-uuid",
  "undoOperationId": "undo-uuid",
  "fileId": "uuid",
  "state": "applied",
  "revision": 11,
  "epoch": 1,
  "hash": "before-fingerprint"
}
```

`hash` は `expectedBeforeHash` と一致必須。応答検証不能時は再送せず `unknown` とする。

## クライアントの結果と制約

`runBatchAction` は文書ごとの結果を返す。

```ts
{ action, planId, manifestFile, ok, results: [{ operationId, fileId, ok, state, revision?, undo?, error? }] }
```

- `status` は読み取り専用。`apply` / `resume` は必ず status を確認し、`not_applied` のときだけ
  `/agent/batch/apply` を送る。`resume` は中断後の継続用で、`applied` の操作を飛ばして残りを進める。
- `undo` は status の `applied` と適用直後の revision / hash を確認してから `/agent/batch/undo` を送る。
- 送信は各操作につき最大 1 回。ネットワーク失敗、5xx、応答不正で結果が確定しない場合は再送せず
  `unknown` を返す。エラーに本文・下書き・教材内容を含めない。
