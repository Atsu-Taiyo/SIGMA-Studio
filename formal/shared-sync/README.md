# 共有教材の同期の模型 (Lean 4)

共有教材の同期 (編集を打つ・送る・受け付ける・送信待ちから外す・送り直す・流す・取り寄せる) と、一覧に出す更新日時を、教材 1 つについての状態機械として書き、Lean 4 で証明したもの。実装 (`apps/desktop/electron/collaboration/`) がこの模型どおりに動くかは、テストで記録した実際の動きを、証明に使ったのと同じ `step` でなぞって確かめる。経緯は `MISS.md` の R40。

## 中身

| ファイル | 中身 |
|---|---|
| `SharedSync/Model.lean` | 状態 (`World`・`DeviceState`)、行動 (`Action`)、1 歩 (`step`)、切り替え (`Rules`) |
| `SharedSync/Invariants.lean` | 不変条件 (`Inv`) と、どの 1 歩でも保たれることの証明 (`inv_step`・`reachable_inv`) |
| `SharedSync/Theorems.lean` | 確かめたこと (下の表) |
| `SharedSync/Bugs.lean` | 変更前の不具合と、変更後に直ることを、具体的な行動の列で示したもの |
| `SharedSync/Axioms.lean` | 定理が頼る公理の固定。`sorry` などを使うとビルドが失敗する |
| `SharedSync/Trace.lean`・`Main.lean` | 実装の記録を模型でなぞる `check-trace` |

`Rules` の切り替えは 2 つ。`recordEditTime` (端末が、自分の編集と、開いている間に届いた編集の時刻を記録する) がこのリポジトリの変更。`serverTouch` (サーバーが編集を受け付けたらカタログの更新日時を進める。`throttle` ミリ秒に 1 回まで) は共有サーバーに頼む変更で、このリポジトリには無い。

## 証明したこと

どれも、初めの状態から `step` でたどり着けるすべての状態についての証明 (有限の探索ではない)。

| 定理 | 内容 |
|---|---|
| `no_lost_edit` | 打った編集は、打った端末の送信待ちに残っているか、サーバーが受け付けている (返事が失われても、再起動しても、切断中でも) |
| `own_edit_listed` | 端末が時刻を記録するなら、その端末の一覧の更新日時は、その端末の編集をすべて含む |
| `push_listed` | 開いている間に届いた編集は、届いた時点で一覧の更新日時に入る |
| `poll_listed` | サーバーがカタログを進めるなら、カタログを読んだ端末の一覧は、受け付けたどの編集にも `throttle` 以内で追いつく (教材を開いていなくても) |
| `sync_converges` | 取り寄せると、サーバーが受け付けた編集はすべて端末に入る |
| `outbox_progress` | 止められていない送信待ちの先頭は、受け付けられて送信待ちから外せる |
| `accept_twice` | 同じ編集をもう一度送っても、サーバーの記録は増えない |

`Bugs.lean` は、変更前 (`Rules.before`) には自分の編集すら一覧に入らないこと、このリポジトリの変更だけ (`Rules.deviceOnly`) では、閉じている教材への相手の編集が一覧に入らないこと、サーバーも変えれば (`Rules.fixed`) 入ることを、`decide` で示す。

## 実装との対応

- 行動の名前は `apps/desktop/src/features/collaboration/model/sync-protocol.ts` の `SYNC_PROTOCOL_ACTIONS` と同じ。`sync-protocol.test.ts` が、模型の `Action`・`actionNames`・`Action.name`、`check-trace` が読む行動、`CollaborationSessions` が報告する行動 (`traced` と `contentChanged`) を突き合わせる。どれかを足して他を忘れると落ちる。
- `CollaborationSessions.protocolTrace` が端末の行動 (`restart`・`edit`・`ack`・`refuse`・`release`・`connect`・`disconnect`・`push`・`sync`) を報告する。サーバーの行動 (`accept`・`poll`) は、テストの偽サーバーが書く。
- `apps/desktop/electron/collaboration/sync-trace.test.ts` は、本物の `CollaborationSessions` と `DesktopSharedCatalog` を 2 台、偽サーバーにつなぎ、同時の編集・切断中の編集・再接続・閉じた教材への相手の編集・再起動を行い、記録を書き出す。3 通り:
  - `device-only.jsonl`: このリポジトリの変更、サーバーは今のまま。`check-trace` が通ること。
  - `fixed.jsonl`: サーバーもカタログを進める (偽サーバーで仮定)。`check-trace` が通ること。
  - `stale.jsonl`: 端末が時刻を記録しない (変更前と同じ)。`check-trace` が**断ること** (検査が何でも通すものでないことの確かめ)。
- CI の `Shared sync model` ジョブが、ビルド (証明と公理の固定)、Lean のカーネルでの再検査 (`leanchecker`)、上の記録の照合を行う。

記録の `listed` は、一覧が出した更新日時。模型が求める時刻より前の**分**なら失敗する。一覧は分までしか出さず、端末は記録した時刻を分が変わるたびに保存する (同じ分の中の時刻はメモリにだけある) ので、再起動をまたいで一致するのは分まで。

## 静的に確かめていないこと

- **実装のコードそのものは証明していない。** 証明は模型についてのもの。実装が模型どおりかは、テストが通った道筋の記録について確かめるだけ (trace validation)。テストが通らない道筋で模型から外れても見つからない。
- 教材の中身 (Yjs の文書) は模型に無い。編集は「どこにあるか」だけを持つ。中身が全端末とサーバーで一致することは、`sync-trace.test.ts` が実行して比べる。
- 模型に無いもの: 送信のまとめ (`sendMerged`)・分けて送る (`sendSeparated`) の中身、図形の修理 (`repair`)、AI の承認 (時刻は記録するが模型の行動には数えない)、版の復元・切り替え、アカウントの切り替え、画像、カタログの他の操作 (改名・移動・共有の停止)、端末の journal の書き込みの失敗。
- `serverTouch` は共有サーバーへの変更の**仮定**。偽サーバーはそのとおりに動かしたが、本物のサーバーがそう動くかはこのリポジトリでは確かめられない。それまでは、閉じている教材への相手の編集は一覧の時刻に入らない (`deviceOnly_misses_peer_edit`)。
- いつか必ず届く (公平性を仮定した生存性) は証明していない。`outbox_progress` は、送れる状態なら 1 歩で進めることだけ。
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
SIGMA_SYNC_TRACE_DIR=/tmp/sync-traces pnpm --filter @sigma-studio/desktop exec vitest run electron/collaboration/sync-trace.test.ts
mise exec -- lake exe check-trace /tmp/sync-traces/device-only.jsonl /tmp/sync-traces/fixed.jsonl
```

模型を変えるときは、`Model.lean` の `Action`・`actionNames`・`Action.name`、`Trace.lean` の読み方、`sync-protocol.ts`、`sessions.ts` の報告を揃え、`Axioms.lean` の公理の行を直す。
