import Lean.Data.Json
import SharedSync.Model
import SharedSync.Replicas
import SharedSync.Fields

/-!
# 模型の表

証明に使った模型を決まった入力で動かし、結果を JSON に書き出す。テストが同じ入力を本物のコードに渡し、
結果が表と同じことを確かめる。CI は表を毎回作り直して差分を見る。

| 表 | 模型 | 本物のコードで確かめるテスト (`apps/desktop/` から) |
|---|---|---|
| `saved-times.json` | `DeviceState.touched` と `restart` | `electron/collaboration/catalog.test.ts` (`DesktopSharedCatalog`) |
| `replicas.json` | `Replicas.step` | `src/features/collaboration/model/device-convergence.test.ts` (`SharedDocument`) |
| `field-patches.json` | `Fields.patch` | `src/features/collaboration/model/field-patches.test.ts` (`SharedDocument.change`) |

    for table in saved-times replicas field-patches; do lake env lean --run Export.lean $table > $table.json; done
-/

open Lean

/-- 1 行に 1 つずつ書く。表を直したときの差分が、変わった行だけになる。 -/
def lines (rows : List Json) : String := "[\n" ++ String.intercalate ",\n" (rows.map Json.compress) ++ "\n]"

namespace SavedTimes
open SharedSync

/-- 2026-03-01T10:00:05Z (ms)。 -/
def base : Nat := 1772359205000

/-- 教材の変化 (時刻つき) か、再起動。 -/
inductive Move where
  | change (at_ : Nat)
  | restart

/-- 同じ分の中、1 時間前 (記録しない)、次の分、その 1 ms 後、再起動、再起動後の同じ分、さらに次の分。 -/
def moves : List Move :=
  [.change base, .change (base + 35000), .change (base - 3600000), .change (base + 57000),
   .change (base + 57001), .restart, .change (base + 58000), .change (base + 120000), .restart]

def apply (w : World) : Move → World
  | .change at_ => w.set 0 ((w.devices 0).touched Rules.deviceOnly at_)
  | .restart => (step Rules.deviceOnly w (.restart 0)).getD w

def row (w : World) : Move → Json
  | .change at_ => Json.mkObj [("move", "change"), ("at", at_), ("editedAt", (w.devices 0).editedAt), ("editedSaved", (w.devices 0).editedSaved)]
  | .restart => Json.mkObj [("move", "restart"), ("editedAt", (w.devices 0).editedAt), ("editedSaved", (w.devices 0).editedSaved)]

def rows : List Json :=
  (moves.foldl (fun (acc : World × List Json) m => let w := apply acc.1 m; (w, acc.2 ++ [row w m])) (World.init, [])).2

def table : String := (Json.mkObj [("resolution", listedResolution), ("moves", Json.arr rows.toArray)]).pretty

end SavedTimes

namespace ReplicaMoves
open SharedSync.Replicas

/-- 線形合同法。毎回同じ行動の列を作る。 -/
def next (seed : Nat) : Nat := (seed * 1103515245 + 12345) % 2147483648

/-- 2 台の端末の、偶然に選んだ行動。`fresh` は次に書く事実。 -/
def choose (seed fresh : Nat) (w : World) : Action :=
  let r1 := next seed
  let r2 := next r1
  let r3 := next r2
  let d := r1 / 65536 % 2
  let outbox := (w.devices d).outbox
  let index := r3 / 65536 % (outbox.length + 1)
  match r2 / 65536 % 12 with
  | 0 | 1 => .write d [fresh]
  | 2 | 3 | 4 => .accept d index []
  | 5 | 6 | 7 | 8 => .ack d index
  | 9 | 10 => .push d (match w.server.eraseDups[r3 / 65536 % (w.server.eraseDups.length + 1)]? with | some f => [f] | none => [])
  | _ => .sync d

def describe : Action → List (String × Json)
  | .write d update => [("move", "write"), ("device", d), ("fact", update.headD 0)]
  | .accept d index _ => [("move", "accept"), ("device", d), ("index", index)]
  | .ack d index => [("move", "ack"), ("device", d), ("index", index)]
  | .push d part => [("move", "push"), ("device", d), ("fact", part.headD 0)]
  | .sync d => [("move", "sync"), ("device", d)]
  | .clean d _ => [("move", "clean"), ("device", d)]

def facts (l : List Nat) : Json := toJson (l.eraseDups.mergeSort (· ≤ ·))

/-- 模型が許さない行動と、何も流さない `push` は飛ばす。 -/
def rows : Nat → Nat → Nat → World → List Json
  | 0, _, _, _ => []
  | fuel + 1, seed, fresh, w =>
    let action := choose seed fresh w
    let seed := next (next (next seed))
    let skip := match action with | .push _ [] => true | _ => false
    match if skip then none else step Rules.fixed w action with
    | none => rows fuel seed fresh w
    | some w' =>
      let fresh := match action with | .write _ _ => fresh + 1 | _ => fresh
      Json.mkObj (describe action ++ [("server", facts w'.server), ("has", Json.arr #[facts (w'.devices 0).has, facts (w'.devices 1).has]),
        ("waiting", Json.arr #[(w'.devices 0).outbox.length, (w'.devices 1).outbox.length])]) :: rows fuel seed fresh w'

def table : String := lines (rows 240 20261230 0 World.init)

end ReplicaMoves

namespace FieldPatches
open SharedSync.Fields

/-- 項目の名前。`frame` の中に `padding` と `margin`、その隣に `width`。 -/
def names : List String := ["frame", "padding", "margin", "width"]

def fields (entries : List (Nat × Option Val)) : Fields :=
  entries.foldr (fun (k, v) rest => match v with | some v => .cons k v rest | none => rest) .nil

def frames : List (Option Val) :=
  [none, some (.leaf 0), some (.node (fields [])), some (.node (fields [(1, some (.leaf 1))])),
   some (.node (fields [(1, some (.leaf 2))])), some (.node (fields [(1, some (.leaf 1)), (2, some (.leaf 3))]))]

def values : List Fields :=
  frames.flatMap fun frame => [none, some (Val.leaf 4)].map fun width => fields [(0, frame), (3, width)]

def without (key : Nat) : Fields → Fields
  | .nil => .nil
  | .cons k v rest => if k = key then without key rest else .cons k v (without key rest)

/-- 書き手が読む内容: 全部、`width` を知らない版、`margin` を知らない版。 -/
def views (t : Fields) : List Fields :=
  let noMargin : Fields := match t with
    | .cons k (.node f) rest => .cons k (.node (without 2 f)) rest
    | f => f
  [t, without 3 t, noMargin].foldl (fun seen f => if seen.any (Fields.beq f) then seen else seen ++ [f]) []

mutual
partial def toValue : Val → Json
  | .leaf n => n
  | .node f => Json.mkObj (toEntries f)
partial def toEntries : Fields → List (String × Json)
  | .nil => []
  | .cons k v rest => (names.getD k "", toValue v) :: toEntries rest
end

/-- 共有の写し・読んだ内容・書いた内容・結果。 -/
def rows : List Json :=
  values.flatMap fun t => (views t).flatMap fun b => values.map fun a =>
    Json.arr (#[t, b, a, patch t b a].map fun f => Json.mkObj (toEntries f))

def table : String := lines rows

end FieldPatches

def main (args : List String) : IO UInt32 := do
  match args with
  | ["saved-times"] => IO.println SavedTimes.table; return 0
  | ["replicas"] => IO.println ReplicaMoves.table; return 0
  | ["field-patches"] => IO.println FieldPatches.table; return 0
  | _ => IO.eprintln "使い方: Export.lean saved-times|replicas|field-patches"; return 2
