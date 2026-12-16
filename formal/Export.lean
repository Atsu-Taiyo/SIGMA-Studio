import Selection
import Lean.Data.Json

open Selection Lean

def nameOfView : View → String
  | .preview => "preview"
  | .waiting => "waiting"
  | .selected => "selected"

def row (v : View) : Json :=
  let s := representative v
  let f := paint s
  Json.mkObj [
    ("name", toJson (nameOfView v)),
    ("editor", toJson (decide (s.surface = .editor))),
    ("picture", toJson f.picture),
    ("aligned", toJson f.aligned),
    ("selected", toJson f.selected),
    ("box", toJson f.box),
    ("handles", toJson f.handles),
    ("next", toJson ((Selection.next v).map nameOfView))]

def main : IO Unit := IO.println (Json.pretty (Json.arr #[row .preview, row .waiting, row .selected]))
