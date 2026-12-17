import Lean.Data.Json
import SharedSync.Model

/-!
# 記録した時刻と保存した時刻の表

模型の `DeviceState.touched` (端末が教材の変化を記録する) と `restart` を、いくつかの時刻で動かし、
メモリの時刻 (`editedAt`) と保存した時刻 (`editedSaved`) を `saved-times.json` に書き出す。
`apps/desktop/electron/collaboration/catalog.test.ts` が、同じ時刻を本物の `DesktopSharedCatalog` に渡し、
一覧の時刻とディスクの時刻がこの表と同じことを確かめる。CI はこの表を毎回作り直して差分を見る。

    lake env lean --run Export.lean > saved-times.json
-/

open SharedSync Lean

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

def main : IO Unit :=
  IO.println (Json.mkObj [("resolution", listedResolution), ("moves", Json.arr rows.toArray)]).pretty
