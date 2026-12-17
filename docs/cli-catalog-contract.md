# CLI 共有カタログ操作のサーバー契約（提案）

`sigma` CLI から共有カタログの整理とワークスペース作成を行うための、新しいサーバー契約の提案です。現行サーバーにはまだ実装されていない前提で、CLI は互換用の旧経路へフォールバックしません。接続先が未対応なら、書き込み前に止まります。

## CLI の操作

- `organize <rename|move|copy|delete> <nodeId> [--parent <folderId-or-workspaceId>] [--name <name>]`
  - `rename`: 対象の名前を変える。`--name` が必要。
  - `move`: 対象を別のフォルダまたはワークスペースへ移す。`--parent` が必要。
  - `copy`: 対象を複製する。`--parent` と `--name` の少なくとも一方が必要。
  - `delete`: 対象を削除する。計画された API にゴミ箱（trash）用のエンドポイントはなく、恒久的な削除を扱う。プレビューの `restorable: false` は復元できない削除であることを示す。
- `create-workspace <name> [--organization <organizationId>]`
  - 共有ワークスペースを作る。組織を省いた場合は個人用ワークスペースとして計画する。

CLI は最初にトークンが書き込み可能（`identity.access === "write"`）であることを確かめます。読み取り専用トークンでは計画も実行もしません。

### プレビューと確定

1. 既定の実行はプレビューです。`--yes` が無い場合、または `--dry-run` がある場合は、`POST /agent/catalog/plan` だけを呼び、共有カタログを変更しません。`--dry-run` は `--yes` と併用しても常に適用しません。
2. プレビュー結果を利用者が確認します。CLI は応答を検証し、操作の種類、対象 ID、名前、移動先、組織が要求と完全に一致し、`allowed` が明示的に `true`、`collisions` が空、`scopeChanged` が `false`、削除なら `restorable` が明示的な boolean であることを確認します。`restorable: false` は復元できない恒久的な削除を意味しますが、CLI はプレビューを拒否せず、対象、影響件数（`counts`）、削除の復元可否（`restorable`）、組織を表示します。1つでも満たさなければ停止します。
3. `--yes` は、利用者がプレビューを確認して明示的に同意した後にだけ指定します。CLI や自動処理が同意を省略したり、恒久的な削除（`restorable: false`）を確認なしに確定したりしてはいけません。`--yes` は同意済みの計画を実行する指定であり、同意の省略を許すものではありません。
4. 確定時は、同じ操作引数に `--yes --plan <planId> --operation-id <uuid>` を付けて実行します。CLI は `whoami` で書き込み権限を再確認してから `POST /agent/catalog/commit` を呼びます。確定する計画は `planId` で指定し、CLI が別の計画を自動選択することはありません。
5. コミット応答を検証し、`operationId` と `planId` が必須で要求した値と完全に一致し、ID が要求と計画に一致しない場合は成功として扱いません。移動・名前変更・削除では対象 ID を保ち、複製では新しい ID を返します。ワークスペース作成は、そのまま親に使える `workspaceId` を返します。

## `POST /agent/catalog/plan`

候補の操作を検証し、実行可能かを返します。この呼び出しは共有カタログを変更しません。

### リクエスト

JSON 本文は次のいずれかです。

```json
{ "action": "rename", "targetId": "<nodeId>", "name": "新しい名前" }
```

```json
{ "action": "move", "targetId": "<nodeId>", "parent": "<folderId-or-workspaceId>" }
```

```json
{ "action": "copy", "targetId": "<nodeId>", "parent": "<folderId-or-workspaceId>", "name": "複製の名前" }
```

```json
{ "action": "delete", "targetId": "<nodeId>" }
```

```json
{ "action": "create-workspace", "name": "ワークスペース名", "organizationId": "<organizationId>" }
```

- `copy` の `parent` と `name` は省略可能ですが、両方は省略できません。
- `create-workspace` の `organizationId` は省略可能です。
- サーバーは要求を正規化し、`planId` と `operationId` に結び付けます。`operationId` は確定時に使う UUID です。

### レスポンス

```json
{
  "action": "move",
  "planId": "<planId>",
  "operationId": "<uuid>",
  "ownerId": "<ownerId>",
  "initialScope": { "nodeIds": ["<nodeId>"] },
  "organizationId": null,
  "targetId": "<nodeId>",
  "name": "現在の名前",
  "parent": "<destinationId>",
  "counts": { "files": 2, "folders": 1 },
  "restorable": true,
  "collisions": [],
  "scopeChanged": false,
  "allowed": true,
  "reason": null
}
```

- `action`: 実行する操作。`rename` / `move` / `copy` / `delete` / `create-workspace`。
- `planId`: 確認済みの計画を識別する ID。対象 ID、移動先、名前、`counts`、所有者とスコープ、トークンのアクセス権、有効期限に結び付きます。
- `operationId`: 確定と再試行に使う UUID。サーバーが生成し、CLI のプレビュー結果に含める。
- `ownerId`: 対象または作成先の所有者。
- `initialScope`: 操作前のスコープ。トークンの共有範囲や対象の可視範囲を表し、確定時のアクセス再確認に使う。
- `organizationId`: 組織に属する操作なら組織 ID、そうでなければ `null`。
- `targetId`: 対象ノード ID。ワークスペース新規作成では `null` または省略。
- `name`: 操作後の名前、または新規ワークスペース名。
- `parent`: 移動・複製先の親 ID。親が無い場合は `null`。
- `counts`: 影響するファイル数とフォルダ数。プレビューで利用者に示し、確定時にはサーバーが計画時と同じ件数であることを検証する。
- `restorable`: 削除を復元できるか。必須の boolean。`false` はゴミ箱を経由しない恒久的な削除を示し、CLI はプレビューを拒否せず、利用者に明示して同意を得る。
- `collisions`: 移動先・複製先で衝突する項目。空配列でなければ CLI は実行しません。
- `scopeChanged`: 操作によってスコープが変わるか。`true` なら CLI は実行しません。
- `allowed`: サーバーが操作を許可するか。明示的に `true` の場合だけ進みます。
- `reason`: 許可しない理由。許可時は `null` または省略可能。

サーバーが計画を `allowed: false` と `reason` で拒否した場合（現在は `copy` に `COPY_UNSUPPORTED`、`organizationId` 付きの `create-workspace` に `ORGANIZATION_UNSUPPORTED` を返します）、CLI は何も変更せずに `CATALOG_ACTION_NOT_ALLOWED`（`error.details.reason`）で停止します。

CLI は応答を Zod で検証し、未知の形式や旧サーバーの応答を成功として扱いません。`action`、`targetId`、`name`、`parent`、`organizationId` がリクエストと違う場合は `CATALOG_PLAN_MISMATCH` で停止します。

`planId` は計画した対象、名前、移動先、`counts`、所有者・スコープ、トークンのアクセス権、有効期限を束縛します。確定時にサーバーはトランザクション内でこれらを再検証し、対象や件数が変わっていれば適用しません。アクセス権が失われた場合は `CATALOG_FORBIDDEN`、計画の期限切れは `CATALOG_PLAN_EXPIRED`（410）で拒否します。

## `POST /agent/catalog/commit`

利用者が確認した計画を適用します。CLI は送信前に `whoami` を呼び、書き込み権限を再確認します。

### リクエスト

```json
{
  "operationId": "<uuid>",
  "planId": "<planId>",
  "request": { "action": "move", "targetId": "<nodeId>", "parent": "<destinationId>" }
}
```

`request` は計画時に送ったものと完全に同じ内容です。`operationId` と `planId` はプレビューで得た値を使います。

### レスポンス（レシート）

コミットは、結果を確定するための検証済みレシートを返します。少なくとも次を含みます。

- `operationId`、`planId`: 必須。受け付けた操作と計画の識別子。CLI は欠落や不正な形式を `INVALID_CATALOG_RESPONSE`、要求した値との不一致を `CATALOG_RECEIPT_MISMATCH` として失敗させます。
- `action`: 実行した操作。
- 整理操作:
  - `rename` / `move` / `delete`: 元の対象 ID を `targetId`（または ID の配列）で返す。移動や名前変更で ID を変えてはいけません。
  - `copy`: 新しく作ったノードの ID を返す。元の ID や既存 ID を再利用してはいけません。フォルダを複製した場合は、複製されたファイルとフォルダの ID を返します。
- `create-workspace`: `workspaceId` を返す。呼び出し側はこの値をそのまま `parent` として使える。
- `counts`: 任意。返す場合は実際に変更したファイル数とフォルダ数を示す。

CLI は ID の有無、重複、元 ID の再利用、移動時の ID 変更を検証します。

## サーバーの責務

サーバーは、CLI の事前確認だけに依存せず、計画とコミットの両方で次を保証します。

1. 認証と書き込み権限: トークンが有効で、書き込み可能であること。対象への編集・移動・複製・削除の権限を持つこと。
2. 正確な対象: 指定された `targetId` と現在の状態を解決し、計画した対象以外を変更しないこと。名前や親 ID の不一致、対象の取り違えを拒否すること。
3. スコープを広げない: 移動・複製・ワークスペース作成によって、トークンの共有範囲や権限が広がらないこと。スコープが変わる場合は `scopeChanged: true` を返し、実行しないこと。
4. 自己移動・循環の禁止: フォルダを自分自身または配下へ移動・複製しないこと。循環する親子関係を作らないこと。
5. 衝突の禁止: 移動先・複製先に同じ名前の項目がある場合、上書きせず `collisions` に列挙して拒否すること。
6. 削除とゴミ箱: 計画された API にゴミ箱（trash）用のエンドポイントはない。`delete` は恒久的な削除を実行できるが、計画で `restorable` を明示し、復元できない場合は `restorable: false` を返すこと。CLI は `restorable: false` のプレビューを拒否せず、利用者が内容を確認して明示的に同意した後にだけ `--yes --plan --operation-id` で確定すること。
7. 計画の束縛: `planId` は計画した対象 ID、移動先、名前、`counts`、所有者とスコープ、トークンのアクセス権、計画の有効期限を束縛し、確定時には同じ計画であることを検証すること。対象や件数が変わった場合、権限やアクセスが変わった場合は適用せず、期限切れは 410 で拒否すること。
8. 原子的な適用: 検証（対象・件数・アクセス権・期限・リビジョン）と変更を1つのトランザクションで行い、フォルダ配下の移動・複製・削除でも部分的な適用を残さないこと。レシートはトランザクション確定後にだけ返すこと。
9. リビジョン検査: 計画時とコミット時でカタログのリビジョンが変わっていないことを確認し、変わっていれば 409 で拒否すること。
10. 冪等性: 同じ `operationId` と同じ `planId` の再送は、初回と同じレシートを返すこと。異なる要求や `planId` で同じ `operationId` を再利用した場合は衝突として拒否すること。
11. 応答の検証可能性: `plan` と `commit` は、CLI が Zod で検証できる安定した JSON を返すこと。CLI は未知のレスポンスフィールドを返却・表示しないこと。旧サーバーには新しい経路を生やさず、未実装なら 404/405/501 で失敗させること。

## スコープ付きエラー

サーバーは、対象・権限・競合を混ぜた曖昧なエラーではなく、操作に限定したコードを返します。CLI は未知のコードを成功として扱いません。

| 状況 | サーバーのエラー例 | HTTP |
| --- | --- | --- |
| 新経路が未実装 | ルートなし（CLI が `CATALOG_ACTIONS_UNSUPPORTED` に変換） | 404 / 405 / 501 |
| 要求の形が不正 | `CATALOG_INVALID_REQUEST` | 400 |
| 書き込み不可・権限不足 | `CATALOG_FORBIDDEN` | 403 |
| 対象・計画が見つからない | `CATALOG_NOT_FOUND` | 404 |
| 対象と要求が一致しない | `CATALOG_TARGET_MISMATCH` | 409 |
| 計画とリクエストが一致しない | `CATALOG_PLAN_MISMATCH` | 409 |
| スコープが広がる | `CATALOG_SCOPE_CHANGED` | 409 |
| 衝突がある | `CATALOG_COLLISION` | 409 |
| 自己移動・循環 | `CATALOG_CYCLE` | 409 |
| 計画のリビジョンが古い | `CATALOG_REVISION_MISMATCH` | 409 |
| `operationId` の再利用が矛盾 | `CATALOG_OPERATION_CONFLICT` | 409 |
| 計画の期限切れ | `CATALOG_PLAN_EXPIRED` | 410 |
| 一時的な混雑 | `CATALOG_BUSY` | 429 / 503 |

CLI が内部で付ける主なコードは `INVALID_INPUT`、`CATALOG_ACTION_FORBIDDEN`、`CATALOG_ACTIONS_UNSUPPORTED`、`CATALOG_ACTION_NOT_ALLOWED`、`CATALOG_COLLISION`、`CATALOG_SCOPE_CHANGED`、`CATALOG_PLAN_MISMATCH`、`CATALOG_RECEIPT_MISMATCH`、`INVALID_CATALOG_RESPONSE`、`CATALOG_COMMIT_UNCONFIRMED` です。

## クラッシュと再試行

- コミット中に接続が切れた、または応答を失った場合は、操作が適用されたかどうか確定できません。CLI は成功を返さず、`CATALOG_COMMIT_UNCONFIRMED` として、同じ `--plan` と `--operation-id` で再実行するよう案内します。
- 再試行では、新しい `operationId` を生成したり、別の `planId` を使ったりしません。サーバーは同じ `operationId` の初回結果を返し、複製の重複や二重移動を起こしません。
- 再試行時に `CATALOG_REVISION_MISMATCH`、`CATALOG_PLAN_EXPIRED`、`CATALOG_PLAN_MISMATCH`、`CATALOG_OPERATION_CONFLICT` が返った場合は、適用済みかどうかを推測せず、カタログを読み直して新しいプレビューを作り、利用者の確認をやり直します。
- 原子的な適用と冪等なレシートにより、部分的な移動・複製・削除は残りません。`restorable: false` の恒久的な削除でも、再試行は新しい `operationId` で再削除せず、同じ `planId` と `operationId` でサーバーの初回結果を確認してください。中断後に古い計画で別の操作を実行しないでください。
- `--dry-run` は常にプレビューだけを行い、再試行や確定の対象にしません。
