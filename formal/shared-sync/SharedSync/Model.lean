/-!
# 共有教材の同期の模型

端末 (Electron main の `CollaborationSessions`) と共有サーバー (文書の部屋とカタログ) の
やりとりを、教材 1 つについて状態機械として書く。Yjs の中身は持たず、「どの編集がどこにあるか」と
「一覧に出す更新日時」だけを持つ。

* 編集 (`Op`) は端末で打たれ、端末の記録 (journal) と送信待ち (outbox) に入る。
* サーバーは送信待ちの先頭とは限らない 1 件を受け付け (`accept`)、受け付けた時刻を記録する。
  同じ編集をもう一度受け取っても何もしない (receipt で重複を除く)。
* 端末は受け付けられた編集だけを送信待ちから外す (`ack`)。返事が失われても編集は送信待ちに残る。
* サーバーが断ったら端末は送り直しを止め (`refuse`)、人が直すか状況が変わったら再開する (`release`)。
* 接続中の端末にはサーバーが受け付けた編集を流す (`push`)。接続し直すときや開き直すときは、
  サーバーの持つ編集を全部取り寄せる (`sync`)。
* 一覧の更新日時は、端末が記録した時刻と、カタログから読んだ時刻の新しいほう (`DeviceState.listed`)。

`Rules` の 2 つの切り替えは、この変更で足した振る舞い。両方 `false` が変更前のコード。

模型の行動の名前は `apps/desktop/src/features/collaboration/model/sync-protocol.ts` の
`SYNC_PROTOCOL_ACTIONS` と同じ。ずれると `sync-protocol.test.ts` が落ちる。
-/

namespace SharedSync

/-! 端末も時刻も自然数で表す (時刻はミリ秒)。`omega` が読めるように別名は付けない。 -/

/-- 端末で打たれた 1 つの編集。`id` は操作 ID (`operationId`) の代わり。 -/
structure Op where
  id : Nat
  author : Nat
  typedAt : Nat
  deriving DecidableEq, Repr

/-- サーバーが受け付けた編集と、受け付けた時刻。 -/
structure Accepted where
  op : Op
  acceptedAt : Nat
  deriving DecidableEq, Repr

/--
一覧が更新日時を見せる細かさ (ミリ秒)。一覧は分までしか出さず、端末は記録した時刻を、分が変わるときだけ
保存する。`apps/desktop/src/features/collaboration/model/sync-protocol.ts` の `LISTED_TIME_RESOLUTION_MS` と同じ
(`sync-protocol.test.ts` が突き合わせる)。
-/
def listedResolution : Nat := 60000

/-- 一覧が見せる分。 -/
def minuteOf (ms : Nat) : Nat := ms / listedResolution

/--
端末 1 台の状態。`live` と `editedAt` 以外は再起動しても残る (journal・`refused.json`・カタログのキャッシュ)。
`editedAt` は再起動すると、保存してあった `editedSaved` に戻る。
-/
structure DeviceState where
  journal : List Op
  outbox : List Op
  held : Bool
  live : Bool
  /-- この端末が記録した、教材の中身が変わった時刻 (メモリの値)。 -/
  editedAt : Nat
  /-- 保存してある `editedAt` (カタログのキャッシュの `editedAt`)。分が変わるときだけ書く。 -/
  editedSaved : Nat
  /-- 最後に読んだカタログの更新日時。 -/
  catalogRead : Nat
  deriving Repr

def DeviceState.empty : DeviceState := ⟨[], [], false, false, 0, 0, 0⟩

/-- 一覧・教材の情報に出す更新日時。 -/
def DeviceState.listed (s : DeviceState) : Nat := max s.editedAt s.catalogRead

structure World where
  now : Nat
  nextId : Nat
  /-- これまでに打たれたすべての編集 (検証のための記録)。 -/
  created : List Op
  devices : Nat → DeviceState
  log : List Accepted
  /-- カタログの `updated_at`。 -/
  catalogAt : Nat

def World.init : World := ⟨0, 0, [], fun _ => DeviceState.empty, [], 0⟩

def World.set (w : World) (d : Nat) (s : DeviceState) : World :=
  { w with devices := fun e => if e = d then s else w.devices e }

def World.acceptedOps (w : World) : List Op := w.log.map Accepted.op

/-- 実装の振る舞いの切り替え。 -/
structure Rules where
  /-- 端末が、自分の編集と接続中に届いた編集の時刻を記録する。 -/
  recordEditTime : Bool
  /-- サーバーが編集を受け付けたら、カタログの `updated_at` を進める。 -/
  serverTouch : Bool
  /-- サーバーがカタログを進めるのは、前に進めてから `throttle` 以上たったときだけ。 -/
  throttle : Nat

/-- 変更前: 端末もサーバーも、本文の編集で更新日時を動かさない。 -/
def Rules.before : Rules := ⟨false, false, 0⟩
/-- このリポジトリの変更だけ (サーバーは変更前のまま)。 -/
def Rules.deviceOnly : Rules := ⟨true, false, 0⟩
/-- このリポジトリの変更と、共有サーバーに頼む変更 (カタログを 30 秒に 1 回まで進める)。 -/
def Rules.fixed : Rules := ⟨true, true, 30000⟩

inductive Action where
  | tick (to : Nat)
  | edit (d : Nat)
  | accept (d : Nat) (id : Nat)
  | ack (d : Nat) (id : Nat)
  | refuse (d : Nat)
  | release (d : Nat)
  | connect (d : Nat)
  | disconnect (d : Nat)
  | push (d : Nat) (id : Nat)
  | sync (d : Nat)
  | poll (d : Nat)
  | restart (d : Nat)
  deriving Repr

/-- 行動の名前。TypeScript 側の一覧と照らし合わせる。 -/
def Action.name : Action → String
  | .tick _ => "tick"
  | .edit _ => "edit"
  | .accept _ _ => "accept"
  | .ack _ _ => "ack"
  | .refuse _ => "refuse"
  | .release _ => "release"
  | .connect _ => "connect"
  | .disconnect _ => "disconnect"
  | .push _ _ => "push"
  | .sync _ => "sync"
  | .poll _ => "poll"
  | .restart _ => "restart"

def actionNames : List String :=
  ["tick", "edit", "accept", "ack", "refuse", "release", "connect", "disconnect", "push", "sync", "poll", "restart"]

/-- 記録に無ければ足す。 -/
def addOnce (journal : List Op) (op : Op) : List Op :=
  if op ∈ journal then journal else journal ++ [op]

/-- 記録に無いものだけを足す。 -/
def addMissing (journal : List Op) (ops : List Op) : List Op :=
  journal ++ ops.filter (fun op => decide (op ∉ journal))

/-- 時刻を記録するなら、いまの時刻まで進める。 -/
def touch (r : Rules) (s : DeviceState) (now : Nat) : Nat :=
  if r.recordEditTime then max s.editedAt now else s.editedAt

/--
保存する時刻。`DesktopSharedCatalog.contentChanged` と同じく、時刻が進み、しかも分が変わるときだけ書く
(同じ分の中の時刻はメモリにだけある)。
-/
def touchSaved (r : Rules) (s : DeviceState) (now : Nat) : Nat :=
  if r.recordEditTime && decide (s.editedAt < now) && decide (minuteOf now ≠ minuteOf s.editedAt) then now
  else s.editedSaved

/-- 時刻を記録する (メモリと、分が変わったなら保存も)。 -/
def DeviceState.touched (r : Rules) (s : DeviceState) (now : Nat) : DeviceState :=
  { s with editedAt := touch r s now, editedSaved := touchSaved r s now }

/--
1 歩。前提が成り立たない行動は `none` (実装の記録をなぞるとき、模型が許さない動きを見つける)。
-/
def step (r : Rules) (w : World) : Action → Option World
  | .tick to => if w.now ≤ to then some { w with now := to } else none
  | .edit d =>
    let s := w.devices d
    let op : Op := ⟨w.nextId, d, w.now⟩
    some { (w.set d { s.touched r w.now with journal := s.journal ++ [op], outbox := s.outbox ++ [op] })
      with nextId := w.nextId + 1, created := w.created ++ [op] }
  | .accept d id =>
    let s := w.devices d
    match s.outbox.find? (fun op => op.id == id) with
    | none => none
    | some op =>
      if s.held then none
      else if op ∈ w.acceptedOps then some w
      else some { w with
        log := w.log ++ [⟨op, w.now⟩],
        catalogAt := if r.serverTouch && decide (w.catalogAt + r.throttle ≤ w.now) then w.now else w.catalogAt }
  | .ack d id =>
    let s := w.devices d
    match s.outbox.find? (fun op => op.id == id) with
    | none => none
    | some op => if op ∈ w.acceptedOps then some (w.set d { s with outbox := s.outbox.erase op }) else none
  | .refuse d =>
    let s := w.devices d
    if s.outbox = [] then none else some (w.set d { s with held := true })
  | .release d => some (w.set d { w.devices d with held := false })
  | .connect d => some (w.set d { w.devices d with live := true })
  | .disconnect d => some (w.set d { w.devices d with live := false })
  | .push d id =>
    let s := w.devices d
    if !s.live then none
    else match w.log.find? (fun a => a.op.id == id) with
      | none => none
      | some a => some (w.set d { s.touched r w.now with journal := addOnce s.journal a.op })
  | .sync d =>
    let s := w.devices d
    some (w.set d { s with journal := addMissing s.journal w.acceptedOps })
  | .poll d => some (w.set d { w.devices d with catalogRead := w.catalogAt })
  | .restart d => some (w.set d { w.devices d with live := false, editedAt := (w.devices d).editedSaved })

/-- 行動の列をたどる。途中で前提が崩れたら `none`。 -/
def run (r : Rules) (w : World) : List Action → Option World
  | [] => some w
  | a :: rest => (step r w a).bind (fun next => run r next rest)

/-- `w` から行動を 0 回以上続けて `w'` に着く。 -/
inductive Steps (r : Rules) : World → World → Prop where
  | refl (w : World) : Steps r w w
  | step {w w' w'' : World} (a : Action) : step r w a = some w' → Steps r w' w'' → Steps r w w''

/-- 初めの状態から行動の列でたどり着ける状態。 -/
inductive Reachable (r : Rules) : World → Prop where
  | init : Reachable r World.init
  | step {w w' : World} (a : Action) : Reachable r w → step r w a = some w' → Reachable r w'

end SharedSync
