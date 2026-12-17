import Lean.Data.Json
import SharedSync.Bugs

/-!
# 実装の記録を模型でなぞる

`apps/desktop/electron/collaboration/sync-trace.test.ts` は、本物の `CollaborationSessions` と
`DesktopSharedCatalog` を偽サーバーにつないで 2 台で編集・切断・再接続・再起動し、起きたことを
1 行 1 件の JSON で書き出す。ここでは、その記録を、証明に使ったのと同じ `step` でなぞる。

* 模型が許さない動き (`step` が `none`) が 1 つでもあれば失敗する
  (例: サーバーが受け付けていない編集を送信待ちから外した)。
* `listed` (実装が一覧に出した更新日時) は、模型がその時点で求める時刻 (`DeviceState.listed`) より前の分なら失敗する。
  記録の時刻より先 (未来) でも失敗する。
* 1 歩ごとに、証明した性質 (編集が失われない・同じ編集が 2 度入らない・一覧の更新日時) を具体的な状態でも確かめる。
* 実装が出した `listed` は、同じ端末の前の `listed` より前の分なら失敗する (再起動をまたいでも、更新日時は戻らない)。

最初の行は `{"rules": {...}}` で、偽サーバーがカタログを進めるか (`serverTouch`) を書く。
-/

namespace SharedSync.Trace

open Lean

structure Checker where
  rules : Rules
  world : World := World.init
  deviceNames : Array String := #[]
  opNames : Array (String × Nat) := #[]
  /-- 端末ごとに、実装が最後に出した `listed`。 -/
  lastListed : Array (Option Nat) := #[]
  events : Nat := 0

def Checker.device (c : Checker) (name : String) : Checker × Nat :=
  match c.deviceNames.idxOf? name with
  | some i => (c, i)
  | none => ({ c with deviceNames := c.deviceNames.push name, lastListed := c.lastListed.push none }, c.deviceNames.size)

def Checker.op (c : Checker) (name : String) : Except String Nat :=
  match c.opNames.find? (fun entry => entry.1 == name) with
  | some entry => .ok entry.2
  | none => .error s!"操作 {name} は記録に無い (打たれた記録より前に出てきた)"

/-- 証明した性質を、いまの状態で確かめる。 -/
def Checker.invariants (c : Checker) : Except String Unit := do
  let w := c.world
  for op in w.created do
    unless decide (op ∈ (w.devices op.author).outbox) || decide (op ∈ w.acceptedOps) do
      throw s!"編集 #{op.id} が、打った端末の送信待ちにもサーバーにも無い"
  for i in [0:c.deviceNames.size] do
    let s := w.devices i
    unless decide s.journal.Nodup && decide s.outbox.Nodup do
      throw s!"端末 {c.deviceNames[i]!} の記録か送信待ちに、同じ編集が 2 つある"
  unless decide w.acceptedOps.Nodup do throw "サーバーが同じ編集を 2 度記録した"
  if c.rules.recordEditTime then
    for i in [0:c.deviceNames.size] do
      unless ownEditsListed w i do throw s!"端末 {c.deviceNames[i]!} の自分の編集が、更新日時に入っていない"
  if c.rules.serverTouch then
    for a in w.log do
      unless decide (a.acceptedAt ≤ w.catalogAt + c.rules.throttle) do
        throw s!"編集 #{a.op.id} の受け付けが、カタログの更新日時に入っていない"

def readRules (j : Json) : Except String Rules := do
  let r ← j.getObjVal? "rules"
  return ⟨← r.getObjValAs? Bool "recordEditTime", ← r.getObjValAs? Bool "serverTouch", ← r.getObjValAs? Nat "throttle"⟩

def Checker.advance (c : Checker) (time : Nat) : Except String Checker :=
  if time < c.world.now then .error s!"時刻が戻った ({time} < {c.world.now})"
  else match step c.rules c.world (.tick time) with
    | some w => .ok { c with world := w }
    | none => .error "時刻を進められない"

def Checker.take (c : Checker) (a : Action) (line : String) : Except String Checker :=
  match step c.rules c.world a with
  | some w =>
    -- 模型の一覧の更新日時も戻らない (`listed_step_mono`)。
    match (List.range c.deviceNames.size).find? (fun i =>
        decide (minuteOf (w.devices i).listed < minuteOf (c.world.devices i).listed)) with
    | some i => .error s!"模型の端末 {c.deviceNames[i]!} の一覧の更新日時が戻った: {line}"
    | none => .ok { c with world := w, events := c.events + 1 }
  | none => .error s!"模型が許さない動き ({a.name}): {line}"

def Checker.event (c : Checker) (line : String) : Except String Checker := do
  let j ← Json.parse line
  let time ← j.getObjValAs? Nat "at"
  let action ← j.getObjValAs? String "action"
  let c ← c.advance time
  let (c, d) := c.device (← j.getObjValAs? String "device")
  let opName := (j.getObjValAs? String "op").toOption
  let opId : Unit → Except String Nat := fun _ =>
    match opName with
    | some name => c.op name
    | none => .error s!"{action} に op が無い: {line}"
  let next ← match action with
    | "edit" =>
      let name ← match opName with | some n => pure n | none => throw s!"edit に op が無い: {line}"
      let c' := { c with opNames := c.opNames.push (name, c.world.nextId) }
      c'.take (.edit d) line
    | "accept" => c.take (.accept d (← opId ())) line
    | "ack" => c.take (.ack d (← opId ())) line
    | "push" => c.take (.push d (← opId ())) line
    | "refuse" => c.take (.refuse d) line
    | "release" => c.take (.release d) line
    | "connect" => c.take (.connect d) line
    | "disconnect" => c.take (.disconnect d) line
    | "sync" => c.take (.sync d) line
    | "poll" => c.take (.poll d) line
    | "restart" => c.take (.restart d) line
    | "listed" =>
      let value ← j.getObjValAs? Nat "value"
      let required := (c.world.devices d).listed
      if minuteOf value < minuteOf required then
        throw s!"端末 {c.deviceNames[d]!} の一覧の更新日時 {value} が、模型の求める {required} より古い: {line}"
      if time < value then
        throw s!"端末 {c.deviceNames[d]!} の一覧の更新日時 {value} が、記録の時刻 {time} より先: {line}"
      if let some last := c.lastListed[d]?.join then
        if minuteOf value < minuteOf last then
          throw s!"端末 {c.deviceNames[d]!} の一覧の更新日時 {value} が、前に出した {last} より前の分に戻った: {line}"
      pure { c with events := c.events + 1, lastListed := c.lastListed.set! d (some value) }
    | other => throw s!"知らない行動 {other}"
  next.invariants
  return next

/-- 記録 1 つを確かめる。成功なら、なぞった行動の数と端末の数。 -/
def check (text : String) : Except String (Nat × Nat) := do
  let lines := (text.splitOn "\n").filter (fun line => line.any (fun ch => !ch.isWhitespace))
  match lines with
  | [] => throw "記録が空"
  | header :: rest =>
    let rules ← readRules (← Json.parse header)
    let mut c : Checker := { rules }
    for line in rest do
      c ← c.event line
    return (c.events, c.deviceNames.size)

end SharedSync.Trace
