# SigmaDoc 2.1 を共有するために共有サーバーに要る変更

この文書は、共有サーバー (非公開リポ `apps/collaboration`) に要る変更をまとめたものです。サーバーのコードはこのリポでは書きません。形の決まりは [sigma-doc-schema.md](sigma-doc-schema.md) の「共有」、端末側の実装は段階 3 の PR にあります。

サーバーがこの変更を出すまで、アプリは 2.1 の教材を共有しません。共有を始めると `NEWER_FORMAT_NOT_SHAREABLE` で断り、サーバーには何も送りません。共有中の 2.0 の教材を 2.1 に上げる変更も、何も書かずに断ります。そのため、今のサーバーのままでも共有教材は壊れません。

端末側の仕組みは段階 3 の PR で作り、試験で固定してあります。つなぐのはサーバーが出てからです。

| 仕組み | 端末のファイル | 試験 |
|---|---|---|
| まとまりの分け方・組の検証・`text` の相対位置 | `features/collaboration/model/ink-units.ts` | `shared-notebook.test.ts` |
| 書き足しの時点の区間の記録 (`placedIn`) | `shared-document.ts`、`features/document/model/page-section.ts` | 同上 |
| 本文とまとまりにまたがる取り消し | `notebook-history.ts` | 同上 |
| 移行の手順 | `upgrade.ts` | 同上 |

## 1. 文書のスキーマの写しを取り直す (MISS R21)

サーバーは、アプリのファイルの写しで共有教材を検証します。写しの記録は `apps/collaboration/public-sources.json` で、今は 868ed1a2 (2026-12-20) です。2.1 のコミットとの差は、CI の「Sharing server drift」が出す次の 13 ファイルです (2026-12-22、#1014 の 2958d715)。

- `src/features/document/application/page-layout.ts`
- `src/features/document/model/blocks.ts`
- `src/features/document/model/id-references.ts`
- `src/features/document/overlay-model.ts`
- `src/features/document/overlay-snapshot.ts`
- `src/features/document/overlay-validation.ts`
- `src/features/drawing/anchor-position.ts`
- `src/features/text-editing/application/manual-break-rules.ts`
- `src/features/text-editing/application/unwrap-box.ts`
- `src/lib/ai/sigma-doc-edit-schema.ts`
- `src/lib/document-tree.ts`
- `src/lib/id.ts`
- `src/lib/sigma-doc-schema.ts`

これらが新しく読むファイルも写します (`scripts/sync-public-worker-sources.mjs` が import をたどります)。

- `features/document/model/version.ts`
- `features/document/model/ink.ts`
- `features/document/model/page-section.ts`
- `features/document/model/notebook-validation.ts`
- `features/document/model/sha256.ts`
- `features/drawing/ink.ts`
- `features/drawing/ink-data.ts`

サーバーがそのまま動かす共有のモデル (`features/collaboration/model/` の `public-sources.json` の分) も変わります。

- `shared-document.ts`:
  - `features/document/model/version.ts` と `page-section.ts` を読みます。
  - 2.0 の共有教材に 2.1 の内容を書く変更を `VERSION_UPGRADE_REQUIRED` で断ります。
  - 新しい最上位のブロックの区間を、Yjs の `placedIn` の表に書きます。取り消しの対象外で、古い版は読みません。
- `ink-units.ts` (新しいファイル): 組の `hash` の作り方 (`inkChunkHash`) と、`text` の相対位置の解き方があります。組を作るサーバーも、この写しを使います。

確認の手順:

- `SIGMA_COLLABORATION_URL=<サーバー> node scripts/check-collaboration-server.mjs` が「一致しています」になれば写しは揃っています。
- 照合は本番に接続せず、CI の警告の一覧で行いました。

写しを入れ替えると、サーバーは 2.0 と 2.1 の両方を読めます。2.0 の教材の検証の結果は変わりません (`sigma-doc-version.test.ts` が、2.0 の教材を開いて保存しても同じバイト列であることを確かめています)。

## 2. `GET /contract` で 2.1 を受け付けることを示す

端末は、2.1 への移行の前に、サーバーが 2.1 を受け付けるかを確かめます。protocol の番号だけでなく、文書のスキーマの写しが 2.1 を読める版であることを知る必要があります。

- 返す値に `sigmaDocVersions: ["2.0", "2.1"]` を足します。
- 足りない、または `"2.1"` が無ければ、端末は移行も 2.1 の共有の開始もしません (今の挙動のまま)。

## 3. 手書きのまとまりを別の同期の単位にする

100 枚のノートは JSON で約 25 MB・60 万値になり、共有の文書 1 つの上限 (16 MiB・50 万値) を超えます。そのため手書きのまとまり (`ink.chunks[]` の 1 つ) は、本文と別の Yjs の文書として同期します。

- 単位: 共有の文書 1 つにつき、本文の文書 1 つと、まとまりの文書を 0 個以上持ちます。まとまりの ID は `ink.chunks[].id` です。
- 経路の案: 本文と同じ形で、`/documents/{id}/chunks/{chunkId}/updates`・`/snapshot`・`/sync` を足します。socket は本文と同じ接続に、まとまりの ID を付けて流します。
- 上限: 更新 1 つは今と同じ 2 MiB です。まとまり 1 つは 1,000 本か 512 KiB までで、端末が満ちる前に新しいまとまりを作ります。1 本で 512 KiB を超える線は、その線だけのまとまりにします。サーバーは、上限を超えた状態になる更新を断ります (新しい拒否の理由 `INK_CHUNK_LIMIT`)。
- 検証: まとまりの中身は `ink.chunks[]` の 1 つとして、写したスキーマで検証します (線の ID・筆種・色・幅・置き場所・`data` の形と CRC)。線の色は、公開ビューアと同じ検査 (`packages/viewer/src/viewer-safety.ts` の `validateColor`) を通します。
- 本文の `inkLayer` 図形とまとまりの 1 対 1 は、組 (次の節) を作るときに確かめます。片方だけの状態は組にしません。

## 4. 確定した組を公開する

端末が書くのは本文とまとまりの中身だけです。サーバーは受け付けた更新から、確定した組を作って公開します。端末は組を書きません。

組の形:

```json
{
  "body": { "revision": 412, "hash": "<sha256>" },
  "chunks": [
    { "id": "ink_chunk_…", "revision": 37, "strokes": 812, "hash": "<sha256>" }
  ]
}
```

- `hash` は、その版のまとまり `{ id, strokes }` を SigmaDoc の JSON にしてから取ります (`ink-units.ts` の `inkChunkHash`)。
  - 作り方: キーを並べ替え、`undefined` の欄を落とした JSON の、UTF-8 の sha256 を 16 進で書きます。
  - `text` の置き場所: 共有の中で持つ相対位置 `at` を外し、その組の本文の版で `blockId`・`offset` に直してから hash を取ります。
- 線の無いまとまりは、消したまとまりです。共有の文書は消せないので、端末は線を空にして書きます。組には並べません。
- 端末は、組に並ぶまとまりの状態がすべて揃ったときだけ、その組を教材として表示・保存・書き出しします。揃わない間は直前に揃った組を使い、足りないまとまりを取り直します。到着の順は問いません。
- 履歴・未送信の編集・複製が参照している組の状態は消しません。
- 経路の案: `GET /documents/{id}/set` (最新の組)、`GET /documents/{id}/set/{revision}`。

## 5. 2.1 への移行 (新しい epoch)

2.0 の共有教材に 2.1 の内容 (手書き・区間・罫線の紙) を使うときは、教材ごとに 2.1 へ移します。

移行を始める端末が、新しい epoch の本文とまとまりの Yjs の状態を 1 度だけ作って送ります (共有の開始と同じ考え方)。サーバーと端末が同じ JSON から別々に `initialize` すると、Yjs の client ID が違う別の履歴になります。合流で片方の書き込みが消え、文字の相対位置 (`at`) も相手の側で解けません (`shared-notebook.test.ts` で確かめています)。

1. 端末は送信待ちの編集をすべて送り終え、`GET /contract` で 2.1 を受け付けることを確かめます。
2. 端末は状態を作り (`upgrade.ts` の `prepareUpgrade`)、要求をそのまま保存してから送ります。

   ```
   POST /documents/{共有の ID}/upgrade   (owner・admin・editor。agent token は不可。全体で 24 MiB まで)
   {
     "protocol": 1,
     "operationId": "<UUID。再送では同じもの>",
     "fromRevision": <本文の最新の確定版>,
     "epoch": <今の epoch + 1>,
     "state": "<新しい本文の SharedDocument.snapshot() の base64 (標準、= の埋めあり)>",
     "chunks": [ { "id": "<chunkId>", "state": "<そのまとまりの snapshot() の base64>" } ]
   }
   ```

   - 本文の `state`:
     - 素性は { 共有の ID, 今の epoch + 1 } です。
     - 復号して 16 MiB まで。
     - 教材に直すと、`version` が `"2.1"`、`docId` が今と同じで、`ink` を持ちません。
   - まとまりの `state`:
     - 素性は { `<共有の ID>:<chunkId>`, 今の epoch + 1 } です。
     - 復号して 2 MiB、線 1,000 本・JSON 512 KiB まで。
     - 線の無いまとまりは送りません。
     - 本文の `inkLayer` と 1 対 1 です。2.0 からの移行では、ふつう `chunks` は空です。
   - `fromRevision`: 本文の最後に確定した seq です。`GET /documents/{id}/snapshot` と `POST /documents/{id}/sync` の応答の `revision` から取ります。
3. サーバーは上の形と、教材が今の 2.0 の本文と同じであること (`version` と `updatedAt` を除く) を確かめます。そのうえで、本文と全部のまとまりを 1 度に新しい epoch に切り替えます。
   - 移行前の 2.0 の状態は、版 (kind `restore`) として残ります。
   - 他の端末の socket は 4409 (`EPOCH_CHANGED`) で閉じます。
4. 応答と、端末が次にすること (`afterUpgrade`) は次のとおりです。

| 応答 | 端末 |
|---|---|
| 200 `{ "epoch", "revision": 0 }` | 送ったその状態を使う。作り直さない |
| 応答が届かない | 保存した同じ要求 (同じ `operationId`) を送り直す。再起動の後も同じ。受け付け済みなら同じ 200 が返り、二重に移行しない |
| 409 `EPOCH_CHANGED`・`ALREADY_UPGRADED` | 別の端末の移行が先に通った。自分で `initialize` せず、snapshot を取り直す |
| 409 `REVISION_MISMATCH` | 取り直して、`prepareUpgrade` からやり直す |
| 400 `INVALID_REQUEST`・403・413・409 `INK_CHUNK_LIMIT` | 止めて理由を出す |

5. 教材の ID (`docId`・共有の ID) は変えません。
6. 元の epoch の journal は消さずに残し、古い端末の未送信の編集を写しとして取り出せるようにします。

古い端末 (0.2026.1012 まで) の挙動:

- epoch の変わり目で読み直し、2.1 を読めずに止まります。
- 0.2026.977 で 2.1 の教材を開くと「SigmaDocの必須構造を読み込めませんでした (version): Invalid input: expected "2.0"」と出て、ファイルは変えません (2026-12-22 に配布物で確認)。「新しい版が必要」とは出ません。この文は、段階 1 からの版で出ます。
- サーバーにあるデータは失われません。

## 6. 拒否の理由

- `REFUSAL_PATH_FIELDS` (端末の `refusal-reason.ts`) に、2.1 の項目 `ink`・`chunks`・`strokes`・`brush`・`data`・`pin`・`dx`・`dy`・`edge`・`leaf`・`rx`・`ry` を足しました (#1013)。サーバーの `PATH_FIELDS` は今の部分集合のままでも合いますが、2.1 の検証の理由に項目名を出すなら同じものを足します。
- 新しい拒否の理由の案:
  - `INK_CHUNK_LIMIT`: まとまりの上限を超える更新
  - `INK_SET_INCOMPLETE`: 本文の `inkLayer` とまとまりの 1 対 1 が崩れる更新
  - `VERSION_UPGRADE_REQUIRED`: 2.0 の共有教材に 2.1 の内容を書く更新
- `VERSION_UPGRADE_REQUIRED` は、共有のモデル (`shared-document.ts`) が投げます。端末の `REASON_CODES` と CLI の説明 (`cli/server-failure.ts`) には足してあります。サーバーの `REFUSAL_CODES` にも足します。
- 端末は、知らない理由をコードだけで出します (`refusal-reason.ts`)。ほかの新しい理由も、サーバーが出す前に端末の `REASON_CODES` に足します。

## 7. 順番

1. 0.2026.1012 の配布 (済み)
2. サーバー: 写しの取り直し (1) と `GET /contract` (2) を本番に出す。この時点では 2.1 の更新はまだ来ない。
3. #1013 → #1014 を main に入れる。アプリは 2.1 を開いて編集できるが、共有はしない。
4. サーバー: まとまりの同期 (3)、組 (4)、移行 (5)、拒否の理由 (6) を本番に出す。
5. 段階 3 の端末を出す。`sigmaDocVersions` に `"2.1"` があるサーバーとだけ、2.1 を共有する。
