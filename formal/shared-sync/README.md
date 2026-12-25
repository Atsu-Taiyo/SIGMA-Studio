# 共有教材の同期の模型 (Lean 4)

共有教材の同期 (編集を打つ・送る・受け付ける・送信待ちから外す・送り直す・流す・取り寄せる) と、一覧に出す更新日時を、教材 1 つについての状態機械として書き、Lean 4 で証明したもの。実装 (`apps/desktop/electron/collaboration/`) がこの模型どおりに動くかは、テストで記録した実際の動きを、証明に使ったのと同じ `step` でなぞって確かめる。経緯は `MISS.md` の R40。

## 中身

| ファイル | 中身 |
|---|---|
| `SharedSync/Model.lean` | 状態 (`World`・`DeviceState`)、行動 (`Action`)、1 歩 (`step`)、切り替え (`Rules`) |
| `SharedSync/Invariants.lean` | 不変条件 (`Inv`) と、どの 1 歩でも保たれることの証明 (`inv_step`・`reachable_inv`) |
| `SharedSync/Unique.lean` | 同じ編集が 2 度入らないこと (`Unique`・`no_duplicate_edit`) |
| `SharedSync/Progress.lean` | 更新日時が戻らないこと (`listed_never_back`)、再起動 (`restart_keeps`)、編集がいつか全端末に届くこと (`eventually_everywhere`) |
| `SharedSync/Theorems.lean` | 確かめたこと (下の表) |
| `SharedSync/Bugs.lean` | 変更前の不具合と、変更後に直ることを、具体的な行動の列で示したもの |
| `SharedSync/Axioms.lean` | 定理が頼る公理の固定。`sorry` などを使うとビルドが失敗する |
| `SharedSync/Trace.lean`・`Main.lean` | 実装の記録を模型でなぞる `check-trace` |
| `Export.lean`・`saved-times.json` | 模型が記録・保存・再起動で持つ時刻の表。`catalog.test.ts` が本物のカタログで同じになることを確かめる |

`Rules` の切り替えは 2 つ。`recordEditTime` (端末が、自分の編集と、開いている間に届いた編集の時刻を記録する) がこのリポジトリの変更。`serverTouch` (サーバーが編集を受け付けたらカタログの更新日時を進める。`throttle` ミリ秒に 1 回まで) は共有サーバーに頼む変更で、このリポジトリには無い。

## 証明したこと

どれも、初めの状態から `step` でたどり着けるすべての状態についての証明 (有限の探索ではない)。

| 定理 | 内容 |
|---|---|
| `no_lost_edit` | 打った編集は、打った端末の送信待ちに残っているか、サーバーが受け付けている (返事が失われても、再起動しても、切断中でも) |
| `no_duplicate_edit` | 端末の記録と送信待ち、サーバーの記録に、同じ編集は 1 つだけ。再接続・開き直し・届いた編集・送り直し・再起動をどうくり返しても。記録の中で ID が同じなら同じ編集 |
| `own_edit_listed` | 端末が時刻を記録するなら、その端末の一覧の更新日時は、その端末の編集をすべて (一覧が見せる分で) 含む。再起動をまたいでも |
| `listed_never_back` | 一覧の更新日時 (分) は、どの行動の列をたどっても戻らない。再起動しても。再起動しないあいだはミリ秒でも戻らない (`listed_step_mono`) |
| `restart_keeps` | 再起動しても、記録・送信待ち・止めた送り直し・サーバーの記録は残り、一覧が見せる分も変わらない |
| `eventually_everywhere` | どのたどり着ける状態からでも、有限個の行動 (止めた送り直しの再開・受け付け・取り寄せ・カタログの読み直し) で、それまでに打たれたすべての編集がサーバーと、指定したすべての端末の記録に入る。サーバーがカタログを進めるなら、その端末の一覧の更新日時も受け付けたどの編集にも `throttle` 以内で追いつく |
| `push_listed` | 開いている間に届いた編集は、届いた時点で一覧の更新日時に入る |
| `poll_listed` | サーバーがカタログを進めるなら、カタログを読んだ端末の一覧は、受け付けたどの編集にも `throttle` 以内で追いつく (教材を開いていなくても) |
| `sync_converges` | 取り寄せると、サーバーが受け付けた編集はすべて端末に入る |
| `outbox_progress` | 止められていない送信待ちの先頭は、受け付けられて送信待ちから外せる |
| `accept_twice` | 同じ編集をもう一度送っても、サーバーの記録は増えない |

端末は記録した時刻を、分が変わるときだけ保存する (`touchSaved`、実装は `DesktopSharedCatalog.contentChanged`)。再起動するとメモリの時刻は保存してあった時刻に戻るので、同じ分の中ではミリ秒が戻る (`Bugs.lean` の `restart_keeps_minute_only`)。証明する「戻らない」は、一覧が見せる分について。

`Bugs.lean` は、変更前 (`Rules.before`) には自分の編集すら一覧に入らないこと、このリポジトリの変更だけ (`Rules.deviceOnly`) では、閉じている教材への相手の編集が一覧に入らないこと、サーバーも変えれば (`Rules.fixed`) 入ることを、`decide` で示す。

## 実装との対応

- 行動の名前は `apps/desktop/src/features/collaboration/model/sync-protocol.ts` の `SYNC_PROTOCOL_ACTIONS` と同じ。`sync-protocol.test.ts` が、模型の `Action`・`actionNames`・`Action.name`、`check-trace` が読む行動、`CollaborationSessions` が報告する行動 (`traced` と `contentChanged`) を突き合わせる。どれかを足して他を忘れると落ちる。
- `CollaborationSessions.protocolTrace` が端末の行動 (`restart`・`edit`・`ack`・`refuse`・`release`・`connect`・`disconnect`・`push`・`sync`) を報告する。サーバーの行動 (`accept`・`poll`) は、テストの偽サーバーが書く。
- `apps/desktop/electron/collaboration/sync-trace.test.ts` は、本物の `CollaborationSessions` と `DesktopSharedCatalog` を 2 台、偽サーバーにつなぎ、同時の編集・切断中の編集・再接続・閉じた教材への相手の編集・再起動を行い、記録を書き出す。3 通り:
  - `device-only.jsonl`: このリポジトリの変更、サーバーは今のまま。`check-trace` が通ること。
  - `fixed.jsonl`: サーバーもカタログを進める (偽サーバーで仮定)。`check-trace` が通ること。
  - `stale.jsonl`: 端末が時刻を記録しない (変更前と同じ)。`check-trace` が**断ること** (検査が何でも通すものでないことの確かめ)。
- 一覧が見せる細かさ (`listedResolution`) は `sync-protocol.ts` の `LISTED_TIME_RESOLUTION_MS` と同じで、カタログが保存を決めるのもこの定数 (`sync-protocol.test.ts` が突き合わせる)。
- `Export.lean` が、模型の `touched` (記録) と `restart` を決まった時刻の列で動かし、メモリの時刻と保存した時刻を `saved-times.json` に書く。`catalog.test.ts` の「proved sync model」が、同じ時刻を本物の `DesktopSharedCatalog` に渡し、一覧の時刻・ディスクの時刻・開き直した後の一覧の時刻が表と同じことを確かめる (保存の条件を変えると落ちる)。
- `check-trace` は 1 歩ごとに、重複が無いこと、模型の一覧の更新日時が戻らないこと、実装が出した一覧の更新日時が同じ端末の前の値より前の分に戻らないことも確かめる。
- CI の `Shared sync model` ジョブが、ビルド (証明と公理の固定。警告もエラーにする)、Lean のカーネルでの再検査 (`leanchecker`)、`saved-times.json` の作り直しと差分、カタログの照合、上の記録の照合を行う。ubuntu だけで動き、`full-ci` は要らない。

記録の `listed` は、一覧が出した更新日時。模型が求める時刻より前の**分**なら失敗する。一覧は分までしか出さず、端末は記録した時刻を分が変わるたびに保存する (同じ分の中の時刻はメモリにだけある) ので、再起動をまたいで一致するのは分まで。この保存の仕方は模型にもある (`editedSaved`)。

## 静的に確かめていないこと

- **実装のコードそのものは証明していない。** 証明は模型についてのもの。実装が模型どおりかは、テストが通った道筋の記録について確かめるだけ (trace validation)。テストが通らない道筋で模型から外れても見つからない。
- 教材の中身 (Yjs の文書) は模型に無い。編集は「どこにあるか」だけを持つ。中身が全端末とサーバーで一致することは、`sync-trace.test.ts` が実行して比べる。
- 模型に無いもの: 送信のまとめ (`sendMerged`)・足りないものを足して送る (`sendSettled`) の中身、図形の修理 (`repair`)、AI の承認 (時刻は記録するが模型の行動には数えない)、版の復元・切り替え、アカウントの切り替え、画像、カタログの他の操作 (改名・移動・共有の停止)、端末の journal の書き込みの失敗。
- `serverTouch` は共有サーバーへの変更の**仮定**。偽サーバーはそのとおりに動かしたが、本物のサーバーがそう動くかはこのリポジトリでは確かめられない。2026-12-17 時点の SIGMA-Studio-Internal (`apps/collaboration`) には、編集を受け付けたときにカタログの更新日時を進める処理は無い。同じ編集を 2 度受け付けないこと (`accept`) は、Internal の `receipts` 表 (`actor_id`・`operation_id` が主キー) と一致する。それまでは、閉じている教材への相手の編集は一覧の時刻に入らない (`deviceOnly_misses_peer_edit`)。
- `eventually_everywhere` は「届かせる行動の列が必ずある」ことで、実装がその列を必ず実行すること (公平性を仮定した生存性。送り直しのタイマー、再接続、人が止めた送り直しを直すこと) は証明していない。止めた送り直し (`refuse`) は、人が直す (`release`) まで届かない。
- サーバーがカタログを進めるのは `throttle` に 1 回までなので、最後の編集のあとに進めなければ、閉じている端末の一覧は最大 `throttle` 遅れる (`poll_listed` の幅)。遅れを残さないには、サーバーが間引いた分を後で 1 回進める必要がある (共有サーバーの変更)。
- 保存 (`cache.save()`) は非同期で、模型では記録と同時に終わる。保存が終わる前にアプリが落ちると、再起動後の一覧はその前の分に戻りうる (書き込みの失敗と同じく模型に無い)。
- 時刻はすべての端末とサーバーで同じ時計として扱う。時計のずれは扱わない。

## 道具の選び方

TLA+ (TLC・Apalache)、Quint、P、Alloy、Lean 4 を比べ、Lean 4 にした。

- この Mac にあり (`mise`)、Java が要らない。TLC・Apalache・Quint の検証器は JVM を使う。
- 証明は状態の数に上限を置かない。モデル検査は、端末の数・編集の数・時刻を小さく区切った範囲だけを調べる。
- 記録をなぞる検査を、証明に使ったのと同じ `step` で書ける。模型の書き直しと検査器の書き直しがずれない。
- Mathlib を使わず Lean の標準だけなので、ビルドは手元で 1 分かからない。CI は `leanprover/lean-action` で入る。

代わりに、証明は手で書く。プロトコルの記述としては TLA+ のほうが広く使われている。

参考: 実装の記録を模型でなぞる方法は、CCF の smart casual verification (arXiv 2406.17455) と MongoDB の trace-checking (arXiv 2204.14129) と同じ考え。

## 使い方

```sh
cd formal/shared-sync
mise exec -- lake build                     # 証明・公理の固定・check-trace
mise exec -- lake env lean --run Export.lean | diff -u saved-times.json -
pnpm --filter @sigma-studio/desktop exec vitest run electron/collaboration/catalog.test.ts -t "proved sync model"
SIGMA_SYNC_TRACE_DIR=/tmp/sync-traces pnpm --filter @sigma-studio/desktop exec vitest run electron/collaboration/sync-trace.test.ts
mise exec -- lake exe check-trace /tmp/sync-traces/device-only.jsonl /tmp/sync-traces/fixed.jsonl
```

模型を変えるときは、`Model.lean` の `Action`・`actionNames`・`Action.name`、`Trace.lean` の読み方、`sync-protocol.ts`、`sessions.ts` の報告を揃え、`Axioms.lean` の公理の行を直す。記録・保存・再起動の時刻を変えたら `lake env lean --run Export.lean > saved-times.json` で表を作り直す。
