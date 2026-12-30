# 共有教材の同期の模型 (Lean 4)

共有教材の同期 (編集を打つ・送る・受け付ける・送信待ちから外す・送り直す・流す・取り寄せる) と、一覧に出す更新日時を、教材 1 つについての状態機械として書き、Lean 4 で証明したもの。実装 (`apps/desktop/electron/collaboration/`) がこの模型どおりに動くかは、テストで記録した実際の動きを、証明に使ったのと同じ `step` でなぞって確かめる。経緯は `MISS.md` の R40 と R45。

後半 (`Replicas`・`Fields`・`ServerTime`・`Contract`) は、「端末と共有サーバーがずれることはあるか」に答える部分。教材の中身・古い版が知らない項目・サーバーが進める更新日時・サーバーが動かすコードについて、ずれない条件を証明し、条件が破れる道筋を `Bugs.lean` に置く。答えは下の「端末とサーバーのずれ」。

## 中身

| ファイル | 中身 |
|---|---|
| `SharedSync/Model.lean` | 状態 (`World`・`DeviceState`)、行動 (`Action`)、1 歩 (`step`)、切り替え (`Rules`) |
| `SharedSync/Invariants.lean` | 不変条件 (`Inv`) と、どの 1 歩でも保たれることの証明 (`inv_step`・`reachable_inv`) |
| `SharedSync/Unique.lean` | 同じ編集が 2 度入らないこと (`Unique`・`no_duplicate_edit`) |
| `SharedSync/Progress.lean` | 更新日時が戻らないこと (`listed_never_back`)、再起動 (`restart_keeps`)、編集がいつか全端末に届くこと (`eventually_everywhere`) |
| `SharedSync/Theorems.lean` | 確かめたこと (下の表) |
| `SharedSync/Replicas.lean` | 教材の中身 (Yjs の事実の集まり) が、端末とサーバーで同じになること |
| `SharedSync/Fields.lean` | 項目を知らない版が書いても、その項目が残ること |
| `SharedSync/ServerTime.lean` | 共有サーバーがカタログの更新日時を進める手順 (分ごと) |
| `SharedSync/Contract.lean` | 契約の指紋がすべて一致すれば、端末とサーバーが同じコードを動かすこと |
| `SharedSync/Bugs.lean` | 変更前の不具合と、変更後に直ることを、具体的な行動の列で示したもの。端末とサーバーがずれる道筋も |
| `SharedSync/Axioms.lean` | 定理が頼る公理の固定。`sorry` などを使うとビルドが失敗する |
| `SharedSync/Trace.lean`・`Main.lean` | 実装の記録を模型でなぞる `check-trace` |
| `Export.lean`・`saved-times.json` | 模型が記録・保存・再起動で持つ時刻の表。`catalog.test.ts` が本物のカタログで同じになることを確かめる |
| `replicas.json` | 2 台の端末とサーバーの行動の列と、その度に持つ事実の表。`device-convergence.test.ts` が本物の `SharedDocument` で同じになることを確かめる |
| `field-patches.json` | 共有の写し・読んだ内容・書いた内容・結果の表。`field-patches.test.ts` が本物の `SharedDocument.change` で同じになることを確かめる |

`Rules` の切り替えは 2 つ。`recordEditTime` (端末が、自分の編集と、開いている間に届いた編集の時刻を記録する) がこのリポジトリの変更。`serverTouch` (サーバーが編集を受け付けたらカタログの更新日時を進める。`throttle` ミリ秒に 1 回まで) は共有サーバーの振る舞いで、このリポジトリには無い (いまのサーバーの進め方は `ServerTime.lean`)。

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

## 端末とサーバーのずれ

| 何がずれうるか | ずれない条件 (証明) | 条件が破れる道筋 (反例) | いまの扱い |
|---|---|---|---|
| 教材の中身 | 端末が自分の写しに加える変更をすべて送るなら、送信待ちが空の端末は、取り寄せた後サーバーと同じ中身を持つ。流れてくる更新が欠けても、入れ替わっても、重なっても (`idle_sync_agrees`・`idle_devices_agree`)。そこまで必ず進める (`can_settle`) | 端末の Yjs が、ほかの人の更新を当てた後に、書式の印を自分だけで消した (`private_cleanup_drifts`)。その後にどれだけ同期しても直らない (`private_cleanup_never_heals`) | **直した。** `patches/yjs@13.6.33.patch` が端末の掃除を止める。サーバーは掃除を続けてよい (掃除の分も配り、取り寄せの答えにも入る) |
| 新しい項目 | 違いだけを入れるので、書き手が知らない項目は、どれだけ深くても残る (`unseen_survives`)。書いたものは書いたとおりに読める (`own_write_reads_back`) | 値や教材を丸ごと置き換えると消える (`whole_value_loses_unseen`・`whole_save_loses_margin`) | 共有の教材では残る。`x`・`y` を持つ ID の無い値と `points`・`controlPoints`・`nestedAfter` には、版を上げずに項目を足さない。**手元の保存** (丸ごと書く) は、知らない項目を消す |
| 一覧の更新日時 | データベースの呼び出しが失敗しなければ、部屋が呼び終えた時にカタログは最後の編集の分まで進んでいる (`server_time_covers_edits`) | 最後の編集で呼び出しが失敗するか切れると、次の編集まで遅れたまま (`last_edit_time_lost`・`lost_time_waits_for_edit`) | **共有サーバーの変更が要る** (下) |
| 動いているコード | 契約のファイルが読み込む先もすべて契約にあれば、指紋の一致は同じコードを意味する (`matching_contract_same_code`) | 契約の外の `index.ts` が名前の渡し先を変えると、112 個の指紋がすべて一致したままコードが違う (`barrel_outside_contract_drifts`) | **塞いだ。** 契約の外を通る名前の行き先を `apps/desktop/tests/fixtures/server-contract/names.json` に固定し、配布の前にサーバーの写しのコミットと比べる |

4 つをつないだものが `idle_device_shows_server_document`: 契約が閉じて一致し、端末が自分だけの変更をせず、送信待ちが空なら、取り寄せた後に端末が見せる文書は、サーバーが見る文書と同じ。

端末のずれは、前の版が動いている端末では今も起きる。すでにずれた端末の記録は、このパッチでは直らない (書式の印だけが違う)。教材を開き直しても、同じ記録から始まる限り残る。その部分の書式を付け直せば揃う。

共有サーバー (非公開リポジトリ) に頼む変更:

1. カタログの時刻を進めそこねたら、編集があったことを部屋の保存に残し (`owed`)、部屋のタイマーでもう一度呼ぶ。`ServerTime.lean` の `Rules.asked` がこの変更で、何度失敗しても印が残り (`owed_edit_remembered`)、次の呼び出しで追いつく (`alarm_catches_up`)。
2. `GET /contract` に、名前を渡すだけのファイルと、サーバーが同梱する外部のパッケージの版を足す。パッケージの版は契約に無いので、このリポジトリからは照合できない。

## 実装との対応

- `device-convergence.test.ts` は、`replicas.json` の行動を本物の `SharedDocument` で行い、端末とサーバーが持つものが毎回模型と同じことを確かめる。さらに、書式を重ねて付ける編集を決まった乱数で作り、どの 1 歩の後にも、端末の Yjs が持つものがすべてサーバーか送信待ちにあること (`Replicas.Inv`) と、最後に全員の文書が同じことを確かめる。Yjs の掃除を戻すと、同じ編集でずれが見つかることも確かめる。`two-devices.test.ts` は、同じずれを本物の 2 台のアプリの本体と画面で起こす。
- `server-contract.test.ts` は、契約のファイルが契約の外のファイルから受け取る名前の行き先が `names.json` のとおりか、契約の外に、読み込むだけで実行される文 (宣言でないもの) を持つファイルが無いかを確かめる。行き先が変わったら、サーバーの写しを同期するまで端末とサーバーが違うコードを動かすということ。`vitest run src/features/collaboration/server-contract.test.ts -u` で書き直す。`files.json` はサーバーが返す契約の一覧で、サーバーが動かすファイルが増えたら、`check-collaboration-server.mjs` が知らせる。

- 行動の名前は `apps/desktop/src/features/collaboration/model/sync-protocol.ts` の `SYNC_PROTOCOL_ACTIONS` と同じ。`sync-protocol.test.ts` が、模型の `Action`・`actionNames`・`Action.name`、`check-trace` が読む行動、`CollaborationSessions` が報告する行動 (`traced` と `contentChanged`) を突き合わせる。どれかを足して他を忘れると落ちる。
- `CollaborationSessions.protocolTrace` が端末の行動 (`restart`・`edit`・`ack`・`refuse`・`release`・`connect`・`disconnect`・`push`・`sync`) を報告する。サーバーの行動 (`accept`・`poll`) は、テストの偽サーバーが書く。
- `apps/desktop/electron/collaboration/sync-trace.test.ts` は、本物の `CollaborationSessions` と `DesktopSharedCatalog` を 2 台、偽サーバーにつなぎ、同時の編集・切断中の編集・再接続・閉じた教材への相手の編集・再起動を行い、記録を書き出す。3 通り:
  - `device-only.jsonl`: このリポジトリの変更、サーバーは今のまま。`check-trace` が通ること。
  - `fixed.jsonl`: サーバーもカタログを進める (偽サーバーで仮定)。`check-trace` が通ること。
  - `stale.jsonl`: 端末が時刻を記録しない (変更前と同じ)。`check-trace` が**断ること** (検査が何でも通すものでないことの確かめ)。
- 一覧が見せる細かさ (`listedResolution`) は `sync-protocol.ts` の `LISTED_TIME_RESOLUTION_MS` と同じで、カタログが保存を決めるのもこの定数 (`sync-protocol.test.ts` が突き合わせる)。
- `Export.lean` が、模型の `touched` (記録) と `restart` を決まった時刻の列で動かし、メモリの時刻と保存した時刻を `saved-times.json` に書く。`catalog.test.ts` の「proved sync model」が、同じ時刻を本物の `DesktopSharedCatalog` に渡し、一覧の時刻・ディスクの時刻・開き直した後の一覧の時刻が表と同じことを確かめる (保存の条件を変えると落ちる)。
- `check-trace` は 1 歩ごとに、重複が無いこと、模型の一覧の更新日時が戻らないこと、実装が出した一覧の更新日時が同じ端末の前の値より前の分に戻らないことも確かめる。
- CI の `Shared sync model` ジョブが、ビルド (証明と公理の固定。警告もエラーにする)、Lean のカーネルでの再検査 (`leanchecker`)、3 つの表の作り直しと差分、カタログ・共有の文書・契約の照合、上の記録の照合を行う。ubuntu だけで動き、`full-ci` は要らない。

記録の `listed` は、一覧が出した更新日時。模型が求める時刻より前の**分**なら失敗する。一覧は分までしか出さず、端末は記録した時刻を分が変わるたびに保存する (同じ分の中の時刻はメモリにだけある) ので、再起動をまたいで一致するのは分まで。この保存の仕方は模型にもある (`editedSaved`)。

## 静的に確かめていないこと

- **実装のコードそのものは証明していない。** 証明は模型についてのもの。実装が模型どおりかは、テストが通った道筋の記録について確かめるだけ (trace validation)。テストが通らない道筋で模型から外れても見つからない。
- `Model.lean` の編集は「どこにあるか」だけを持つ。`Replicas.lean` は Yjs の文書を増えるだけの事実の集まりとして扱う。同じ事実から同じ文書ができること (`Reader.order_free`、Yjs の収束) は仮定で、証明していない。
- `Fields.lean` に無いもの: 並び (`patchArray`)・本文の文字 (`patchRichFragment`)・図形の位置と大きさ (`$sigma:transform`)・ID の付いた要素。並びの中の、ID の無い要素は番号で突き合わせるので、数が変わる書き込みでは、知らない項目が隣の要素へ移りうる。
- `ServerTime.lean` は、共有サーバーのコードを読んで書いた。サーバーのコードはこのリポジトリに無いので、CI は模型とサーバーを突き合わせない。部屋とデータベースの時計は同じとして扱う。
- 契約の一覧と `names.json` が言うのは、このリポジトリのファイルについてだけ。外部のパッケージの版の違いは見つけられない。
- 模型に無いもの: 送信のまとめ (`sendMerged`)・足りないものを足して送る (`sendSettled`) の中身、図形の修理 (`repair`)、AI の承認 (時刻は記録するが模型の行動には数えない)、版の復元・切り替え、アカウントの切り替え、画像、カタログの他の操作 (改名・移動・共有の停止)、端末の journal の書き込みの失敗。
- `Model.lean` の `serverTouch` は、サーバーがカタログを必ず進めるという仮定。いまの共有サーバーは編集を受け付けるとカタログを進めるが、同じ分には 1 回だけで、失敗したときは次の編集まで進めない (`ServerTime.lean`)。仮定は、呼び出しが失敗しない間、分の細かさで成り立つ。同じ編集を 2 度受け付けないこと (`accept`) は、サーバーの `receipts` 表 (`actor_id`・`operation_id` が主キー) と一致する。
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
mise exec -- lake env leanchecker SharedSync  # カーネルでの再検査
for table in saved-times replicas field-patches; do mise exec -- lake env lean --run Export.lean $table | diff -u $table.json -; done
pnpm --filter @sigma-studio/desktop exec vitest run electron/collaboration/catalog.test.ts -t "proved sync model"
pnpm --filter @sigma-studio/desktop exec vitest run device-convergence field-patches server-contract
SIGMA_SYNC_TRACE_DIR=/tmp/sync-traces pnpm --filter @sigma-studio/desktop exec vitest run electron/collaboration/sync-trace.test.ts
mise exec -- lake exe check-trace /tmp/sync-traces/device-only.jsonl /tmp/sync-traces/fixed.jsonl
```

模型を変えるときは、`Model.lean` の `Action`・`actionNames`・`Action.name`、`Trace.lean` の読み方、`sync-protocol.ts`、`sessions.ts` の報告を揃え、`Axioms.lean` の公理の行を直す。記録・保存・再起動の時刻を変えたら `lake env lean --run Export.lean saved-times > saved-times.json` で表を作り直す (`replicas`・`field-patches` も同じ)。

Yjs の版を上げるときは `patches/yjs@13.6.33.patch` も作り直す。無ければ `device-convergence.test.ts` が落ちる。yjs 14 には同じ名前の切り替え (`Doc.cleanupFormatting`) があるが、初めから入っている (掃除する) ので、端末では切る。
