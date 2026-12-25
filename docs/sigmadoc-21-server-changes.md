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

サーバーは、アプリのファイルの写しで共有教材を検証します。写しの記録は `apps/collaboration/public-sources.json` で、今は 164da753 (段階 3 の最初のコミット) です。段階 3 の dd970eec との差は次の 13 ファイルです (2026-12-22、`vendor/desktop` とファイルごとに比べた結果)。

- `src/features/collaboration/model/ink-units.ts`
- `src/features/collaboration/model/refusal-reason.ts`
- `src/features/document/application/index.ts`
- `src/features/document/model/blocks.ts`
- `src/features/document/model/version.ts`
- `src/features/drawing/anchor-position.ts`
- `src/features/rendering/core/pagination/build-flow-model.ts`
- `src/features/rendering/core/pagination/model.ts`
- `src/features/rendering/core/pagination/place-flow.ts`
- `src/features/rendering/core/pagination/probe-types.ts`
- `src/features/text-editing/application/index.ts`
- `src/lib/notebook-ink.ts`
- `src/lib/sigma-doc-schema.ts`

これらが新しく読むファイルも写します (固定行、#1019。`scripts/sync-public-worker-sources.mjs` が import をたどります)。

- `src/features/document/application/fixed-line.ts`
- `src/features/text-editing/application/fixed-line-release.ts`

サーバーがそのまま動かす共有のモデル (`features/collaboration/model/` の `public-sources.json` の分) も変わります。

- `shared-document.ts`:
  - `features/document/model/version.ts` と `page-section.ts` を読みます。
  - 2.0 の共有教材に 2.1 の内容を書く変更を `VERSION_UPGRADE_REQUIRED` で断ります。
  - 新しい最上位のブロックの区間を、Yjs の `placedIn` の表に書きます。取り消しの対象外で、古い版は読みません。
- `ink-units.ts` (新しいファイル): 組の `hash` の作り方 (`inkChunkHash`) と、`text` の相対位置の解き方があります。組を作るサーバーも、この写しを使います。
- 図形の入れ物 (下の「2.1 の図形の入れ物」): `shared-document.ts` の `hasOverlayContainer()`・`changesOverlayContainerIn(transaction)`・`changesOverlayContainer(update)` と、`ink-units.ts` の `withOverlayContainer` です。

確認の手順:

- `SIGMA_COLLABORATION_URL=<サーバー> node scripts/check-collaboration-server.mjs` が「一致しています」になれば写しは揃っています。
- 照合は本番に接続せず、CI の警告の一覧で行いました。

写しを入れ替えると、サーバーは 2.0 と 2.1 の両方を読めます。2.0 の教材の検証の結果は変わりません (`sigma-doc-version.test.ts` が、2.0 の教材を開いて保存しても同じバイト列であることを確かめています)。

## 2. `GET /contract` で 2.1 を受け付けることを示す

端末は、2.1 への移行の前に、サーバーが 2.1 を受け付けるかを確かめます。protocol の番号だけでなく、文書のスキーマの写しが 2.1 を読める版であることを知る必要があります。

- 返す値に `sigmaDocVersions: ["2.0", "2.1"]` を足します。
- 足りない、または `"2.1"` が無ければ、端末は移行も 2.1 の共有の開始もしません (今の挙動のまま)。

## 3. 手書きのまとまりを別の同期の単位にする

100 枚のノートは JSON で約 25 MB・60 万値になり、共有の文書 1 つの上限 (16 MiB・50 万値) を超えます。そのため手書きのまとまり (`ink.chunks[]` の 1 つ) は、本文と別の Yjs の文書として同期します。素性は `<共有の ID>:<chunkId>` と今の epoch です。

送り方・上限・拒否の理由の正は、サーバーの設計 (Internal の段階 3 の PR) です。端末が前提にしている点は次のとおりです。

- 新しいまとまりは、それを置く層を足す本文の更新と一緒に、1 回のまとめた書き込み (`POST /documents/{id}/ink/commit`) で作る。両方通るか、両方断られる。
- 本文の `inkLayer` 図形と、組に並ぶまとまりは 1 対 1。層が本文に無いまとまりには書けない (`INK_CHUNK_UNPLACED`)。
- 線の ID は作られたまとまりから動かない。別のまとまりに同じ ID が届くと `INK_STROKE_ID_TAKEN`。
- まとまり 1 つの状態は 4 MiB まで。超える書き込みは `INK_CHUNK_LIMIT`。

端末の決めごと (段階 3 の PR、`shared-notebook.test.ts` と `ink-commit.test.ts` で固定):

- **層は、はっきり消したときだけ外す**: 共有の本文にある層は、線が無くなっても、ほかの編集のついでには外しません (`planInkWrites`)。空のまとまりは端末には見えませんが、次に新しいまとまりが要るとき、まずこれを使います (`sharedInkChoice`)。層を外すのは、利用者がページや層を消したとき、またはその追加を取り消したときだけです。そのときは `ink/commit` の `unplace` に、外すまとまりごとに端末が見た revision を付けます (`prepareInkCommit`、`emptiedInkChunks`)。
- **見た revision**: 受け取ったまとまりの revision です。自分の書き込みの答えの `seq` は、`previous` が手元の revision と同じときだけ使います (`acceptInkCommit`)。
- **断られたら当て直す** (`afterInkCommit`・`reapplyInkCommit`): `INK_CHUNK_CHANGED`・`INK_CHUNK_REQUIRED`・`INK_CHUNK_UNPLACED`・`INK_STROKE_ID_TAKEN`・`INK_PIN_INVALID`・`INK_UNPLACE_MISMATCH`・`INK_LAYER_DUPLICATE` のときは、最新を取り直します。送った本文の Yjs の更新を最新の本文に当て、自分が足した線・変えた線・消した線を当て直します。
  - ほかの人が層を外したまとまりに足した線は、新しいまとまりに入れます。置き場所 (ページなど) が無くなった線は控えに残し、利用者に知らせます。
  - はっきり消したページ・層は、最新でも置かれていれば新しい revision で外し直します。ただし、その間にほかの人が残るページに書いた線が同じまとまりにあれば、層は外さず、消したページの線だけを消します。消したページにその間に書かれた線は、消した人の控えに入ります。
  - ほかのまとまりにある ID の線と、別のまとまりへ移した線は、新しい ID で足します。
- **再送**: 要求は JSON のまま保存し、応答が届かなければ同じ `operationId` で送り直します。ただし、その線の置き場所がその間に消え、線がサーバーにも無いときは、作り直して控えに入れます。
- **ページの削除とすれ違って届いた線** (`InkSession.settlePages`): 本文と手書きは別の書き込みです。ページを消す更新が先に受け付けられ、そのページに書いた線が後から届くことがあります。サーバーは断らず、消した人もその線を見ていないので、線だけが残ります。
  - どの端末も、消されたページの紙に留めた線は描きません (`withoutStrokesOfRemovedPages`)。描くと、消えたページの所へ詰まってきたページの上に重なります。PDF には、もともと出ません。
  - 教材から外すのは、その線を送った端末だけです。端末は、送った線の ID をページごとに `ink/sent-<ページの ID>.json` へ記録します。ページが消えて 3 秒たっても線が残っていれば、教材から外して控えに入れ、利用者に知らせます (普段の画面でも手書きの画面でも)。待つのは、消した人の端末が、ページの後から、見えていた線を消しに来るためです。閉じていた端末は、次にその教材を開いたときに行います。
  - 利用者が選ぶ前にページが戻れば (消した人の取り消しなど)、控えの線を新しい ID で元のページに戻します。同じ線がもう戻っていれば、二重には足しません。
  - 段落だけが消えた線は、今までどおり教材に残します。
- **要求を作るとき**: 線の置き場所があるかは、送る直前に、最新の本文で決めます (つながらないまま開き直した端末の写しは、画面の本文より古いことがあります)。相手が新しく置いた層は、本文が先に、まとまりが後から届くので、その間に書いた変更は送信待ちに残し、揃ってから要求を作ります。写しを読むところから要求を作るところまでは、間に何も待ちません (待つ間に届いた相手の線が、要求では消したことになります)。
- **取り直すとき**: 取っている間に socket で届いた更新は答えに無いことがあるので、今の写しと合わせます。
- **1 MiB で切り替える**: まとまりの共有の状態が 1 MiB (`INK_CHUNK_SWITCH_BYTES`) を超えたら、新しい線 (消しゴムで分けた残りも) はそのまとまりに入れず、直上の新しいまとまりに入れます。大きさは受け取った更新のバイト数の合計で数えるので、実際の状態より大きめに出ます。
  - 上に続く線も一緒に移り、重なりの順は変わりません。
  - 消すだけの書き込みは、状態の大きいまとまりにも書きます (900 本を消しても、状態の増え方は 64 KB 未満)。
  - 切り替えの大きさを超えた空のまとまりは使い回しません。
  - 同じ場所で書いて消すをくり返しても線を失わず、どのまとまりも上限を超えません。CI では切り替えの大きさを 64 KiB にして 1,000 回で確かめます。1 MiB・2 万回の測定は `SIGMA_INK_MEASURE=1` のときだけ動かします。
- **移す線は新しい ID**: 別のまとまりへ移る線は、新しい ID で足し、元の ID を消します (`withInkShapes` の `renewMoved`)。
- **`INK_CHUNK_LIMIT` で線を捨てない**: 断られた書き込みで足した線を、直上の新しいまとまりへ移して送り直します (`rehomeRefusedStrokes`)。受理済みの線はそのままです。
- **読むときは置かれたまとまりだけ**: 組か本文の層にあるまとまりだけを結び、層の無いまとまりは読みません (`joinInkFromSharing`)。

`ink-commit.test.ts` のサーバー役は、#107 の決まりを端末の試験に要る分だけ持ちます。2 台の端末が、線の追加・消去・ページの追加と削除を決まった順にくり返す試験で、毎回次を確かめます。

- 受理した線は今の教材にあるか、その線を見た端末がはっきり消した。
- 線の ID は今の教材に 1 回だけ。
- どの書き込みも、断られても当て直して受け付けられた。

送る側は `features/collaboration/client/` にあり、PC は main の `electron/collaboration/sessions.ts` が、iPad は `BrowserSharedClient` が使います。

- `ink-session.ts`: 受け付けられた状態の写し、本文の更新との順番、ページの削除と本文の更新の組。
- `ink-outbox.ts`: 送信待ちと控え。置き場所は `InkStore` で、PC はフォルダのファイル、iPad はアプリ側が持つファイルです。
- `ink-sync.ts`: 開くときは `POST /documents/{id}/chunks` の `{ set: "latest" }` で全部を、つなぎ直したときは `{ have: [{ id, vector }] }` で差だけを受け取ります。
- `ink-copy.ts`: 電波が無くても開くための、本文とまとまりごとの写し (iPad)。
- 相手が新しく置いた層は、本文が先に、まとまりが後から届きます。その間に書いた変更は、要求を作らずに送信待ちに残し、まとまりが揃ってから要求を作って送ります。
- 線の置き場所があるかは、送る直前に、最新の本文で決めます。つながらないまま開き直した端末の写しは、画面に出ている本文より古いことがあります。
- 送ろうとして届かなかった書き込みは同じ要求で送り直します。ただし、その線の置き場所がその間に消え、線がサーバーにも無いときは、作り直して控えに入れます。同じ要求のままだと、消えたページの線が、残ったページの上に出るからです。
- `ipad-and-pc.test.ts` は、iPad の画面が使う部品と、PC の窓・preload・main を、同じサーバー役に 1 台ずつつなぎます。書く・消す・ページを足す・消す・取り消す・つながらない間に直す・閉じて開き直す、を決まった順と乱数の順で行い、両方の教材とサーバーが同じになり、線が失われないことを確かめます。`SIGMA_INK_SEEDS=200` で乱数の順を増やせます。

線を別のまとまりへ移す所 (まとめた書き込み 1 回で送る対象):

- 編集面の線の並べ替え・層の属性 (グループ・ロック・非表示・不透明度) の変更・なげなわでの移動 (`withInkShapes`)
- まとまりの上限を超えたときの分割 (`settleInk`)
- 紙の移動・複製 (`lib/notebook.ts` の `addInkStrokes` に `chunkId` を渡す所)
- 手書きの挿入 (`insertInk`)、ノートの道具の確定 (`NotebookTools`)、GoodNotes の取り込み

### 2.1 の図形の入れ物

2.1 の共有の教材には、本文の図形の入れ物 (`pageLayout.overlay.overlaySnapshot.shapes` の一覧) が必ずあります。入れ物の無い教材に 2 台が同時に最初の図形を足すと、入れ物の取り合いになります (MISS.md R34)。2.1 では、負けた一覧に手書きの層が並んでいると、層が外れたように見えます。この決まりで、取り合いを起こさないようにします。

- 最初の状態は端末が作り、入れ物を必ず入れます。共有の開始も 2.1 への移行も、端末が作ってから送ります (`splitInkForSharing` が `withOverlayContainer` を通す)。端末は、送る前からその状態の上で編集を続けます (オフラインでも)。そのため、サーバーがあとから入れ物を書き足すと、端末の編集と取り合いになります。サーバー自身は教材に入れ物を書きません。
- サーバーは、入れ物の無い 2.1 の initialize と upgrade を断ります: 400 `{"error":"INVALID_REQUEST","reason":"MISSING_OVERLAY_SHAPE_LIST"}`。見分けには `SharedDocument.hasOverlayContainer()` を使います。
- サーバーは、2.1 の教材で入れ物までの道 (`pageLayout` → `overlay` → `overlaySnapshot` → `shapes`) のどれかの値を作る・置き換える・消す更新を断ります。同時の書き込みで負ける値も含みます。対象は /updates、まとめた書き込みの本文、AI と CLI の経路です。応答は 400 `{"error":"INVALID_REQUEST","reason":"OVERLAY_CONTAINER_CHANGED","operationId":…}` で、何も保存せず、受け取りの記録も残しません。見分けには、更新を当てた transaction の中か `afterTransaction` で `changesOverlayContainerIn(transaction)` を呼ぶか、当てる前に `changesOverlayContainer(update)` (写しに当てて調べる) を呼びます。一覧の中の図形、用紙など、ほかの鍵の変更は含みません。
- ヘッダーとフッターの入れ物は調べません (手書きの層は置かれない。今の R34 のまま)。2.0 の教材も今のままです (サーバーは入れ物を作らず、取り合いは R34 の置き直しで直す)。
- 端末がこの応答を受けるのは、不具合か古い版のときだけです。断られた編集 (R21) として、編集を捨てずに残して知らせます。
- 試験: `overlay-container.test.ts`。2 台が同時に最初の図形を足す場合、片方がオフラインで何度も書いた場合、図形と最初の手書きの層を同時に足した場合に、どれも置き直しを待たずに残ること、入れ物を作る・置き換える・消す更新だけを見分けることを確かめています。

### 前の差分が届いていない更新

前の更新がまだ届いていない更新 (当てても Yjs の `pendingStructs` か `pendingDs` が残る) は、409 `EARLIER_UPDATE_MISSING` で丸ごと断ります。何も保存せず、受け取りの記録も残しません。対象は /updates、`/chunks/<id>/updates`、ink/commit、2.1 の AI と CLI の経路です。端末は受け付けられた状態からだけ差分を作り、順に送って受け取りを待つので、今の端末には返りません。返った場合は、断られた編集 (R21) として残します。まとめた書き込みの本文を受け付けられた状態だけから作ることは、`ink-commit.test.ts` が確かめています (#1022)。

## 4. 確定した組を公開する

端末は組を書きません。サーバーが受け付けた更新から組を作り、公開します。組は常にあり (手書きが無ければ空)、pending はありません。

```json
{
  "revision": 9, "epoch": 2,
  "body": { "revision": 412 },
  "chunks": [ { "id": "ink_chunk_…", "revision": 37, "strokes": 812, "hash": "<sha256>" } ]
}
```

- `hash` は、その版のまとまり `{ id, strokes }` の SigmaDoc の JSON の sha256 です (`ink-units.ts` の `inkChunkHash`)。キーを並べ替え、`undefined` の欄を落とした JSON を UTF-8 にして取ります。`text` の置き場所は、共有の中の相対位置 `at` を外し、組の本文の版で `blockId`・`offset` に直してから取ります。
- 端末は、組に並ぶまとまりの状態がすべて揃ったときだけ、その組を教材として表示・保存・書き出しします。
- ロックされた共有教材を手元に移すときは、`GET /documents/{id}/recovery` の `{ state, revision, ink: { set } }` と、`recovery/chunks?set=<rev>&after=<id>` を最後まで読み、線を組の `strokes`・`hash` と照らします。合わなければ、サーバーの削除を求めません (`electron/collaboration/sessions.ts`、`recovery.test.ts`)。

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
     - 復号して 4 MiB まで (3 の上限)。
     - 線の無いまとまりは送りません。
     - 本文の `inkLayer` と 1 対 1 です。2.0 からの移行では、ふつう `chunks` は空です。
   - 1〜4 の手順と送り直しは `client/upgrade-run.ts` の `runUpgrade` が持ち、PC と iPad が使います。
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
| 400 `INVALID_REQUEST`・403・413・`INK_CHUNK_LIMIT` | 止めて理由を出す |

5. 教材の ID (`docId`・共有の ID) は変えません。
6. 元の epoch の journal は消さずに残し、古い端末の未送信の編集を写しとして取り出せるようにします。

古い端末 (0.2026.1012 まで) の挙動:

- epoch の変わり目で読み直し、2.1 を読めずに止まります。
- 0.2026.977 で 2.1 の教材を開くと「SigmaDocの必須構造を読み込めませんでした (version): Invalid input: expected "2.0"」と出て、ファイルは変えません (2026-12-22 に配布物で確認)。「新しい版が必要」とは出ません。この文は、段階 1 からの版で出ます。
- サーバーにあるデータは失われません。

## 6. 拒否の理由

- `REFUSAL_PATH_FIELDS` (端末の `refusal-reason.ts`) に、2.1 の項目 `ink`・`chunks`・`strokes`・`brush`・`data`・`pin`・`dx`・`dy`・`edge`・`leaf`・`rx`・`ry` を足しました (#1013)。
- 端末の `REASON_CODES` と CLI の説明 (`cli/server-failure.ts`) に足した理由: `VERSION_UPGRADE_REQUIRED` (共有のモデル `shared-document.ts` が投げる)、`ALREADY_UPGRADED`、`CATALOG_COPY_UNSUPPORTED`、`INK_CHUNK_LIMIT`、`INK_CHUNK_REQUIRED`、`INK_PIN_INVALID`、`INK_SET_GONE`、`INK_SET_INCOMPLETE`、`INK_SET_PENDING`、`UPGRADE_CHANGES_CONTENT`。
- まとめた書き込みの理由 `INK_CHUNK_CHANGED`・`INK_CHUNK_UNPLACED`・`INK_COMMIT_LIMIT`・`INK_LAYER_DUPLICATE`・`INK_LAYER_HAS_STROKES`・`INK_STROKE_ID_TAKEN`・`INK_UNPLACE_MISMATCH` も足しました。CLI は `INK_LAYER_HAS_STROKES` を利用者に見せます (CLI から手書きのあるページは消せない)。`INK_SET_PENDING` は、サーバーが pending を無くしたら外します。
- 図形の入れ物と送る順の理由 `OVERLAY_CONTAINER_CHANGED`・`MISSING_OVERLAY_SHAPE_LIST`・`EARLIER_UPDATE_MISSING` も足しました。
- 端末は、知らない理由をコードだけで出します (`refusal-reason.ts`)。

## 7. 順番

1. 0.2026.1012 の配布 (済み)
2. サーバー: 写しの取り直し (1) と `GET /contract` (2) を本番に出す。この時点では 2.1 の更新はまだ来ない。
3. #1013 → #1014 を main に入れる。アプリは 2.1 を開いて編集できるが、共有はしない。
4. サーバー: まとまりの同期 (3)、組 (4)、移行 (5)、拒否の理由 (6) を本番に出す。
5. 段階 3 の端末を出す。`sigmaDocVersions` に `"2.1"` があるサーバーとだけ、2.1 を共有する。
