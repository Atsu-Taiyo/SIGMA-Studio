/-!
# 新しい項目が、古い版の書き込みで消えないこと

SigmaDoc には版 (2.0・2.1・2.2) と、版を上げずに足した項目 (`boxBlock.frame.marginPx` など) がある。共有サーバーは
いまと違う写しを持つ古いアプリの更新も受け付ける (`accepts`) ので、同じ教材を、項目を知らないアプリも書く。

`patch t b a` は `SharedDocument.patchObject` の、名前つきの項目だけの教材についての振る舞い。`t` は共有の写し、
`b` は書き手が読んだ内容 (知らない項目は無い)、`a` は書き手が書いた内容。`b` と `a` の違いだけを `t` に入れる。

模型に無いもの: 並び (`patchArray`)・本文の文字 (`patchRichFragment`)・ID の付いた要素。並びの中の、ID の無い要素は
番号で突き合わせる。`x`・`y` を持つ ID の無い値と `points`・`controlPoints`・`nestedAfter` は丸ごと置き換える
(`Bugs.lean` の `whole_value_loses_unseen`)。

本物の `SharedDocument.change` が同じ結果になることは、`Export.lean` の表 (`field-patches.json`) を
`apps/desktop/src/features/collaboration/model/field-patches.test.ts` が当てて確かめる。
-/

namespace SharedSync.Fields

mutual
/-- JSON の値。`leaf` は中を見ない値 (数・文字列など)、`node` は項目の集まり。 -/
inductive Val where
  | leaf (n : Nat)
  | node (fields : Fields)
/-- 項目の並び。同じ名前が 2 つあれば前のものを読む。 -/
inductive Fields where
  | nil
  | cons (key : Nat) (value : Val) (rest : Fields)
end

mutual
def Val.beq : Val → Val → Bool
  | .leaf m, .leaf n => m == n
  | .node f, .node g => Fields.beq f g
  | _, _ => false
def Fields.beq : Fields → Fields → Bool
  | .nil, .nil => true
  | .cons k v f, .cons l w g => k == l && Val.beq v w && Fields.beq f g
  | _, _ => false
end

mutual
theorem Val.eq_of_beq : ∀ {v w : Val}, Val.beq v w = true → v = w
  | .leaf _, .leaf _, h => by simp only [Val.beq, beq_iff_eq] at h; rw [h]
  | .node f, .node g, h => by simp only [Val.beq] at h; rw [Fields.eq_of_beq h]
  | .leaf _, .node _, h => by simp [Val.beq] at h
  | .node _, .leaf _, h => by simp [Val.beq] at h
theorem Fields.eq_of_beq : ∀ {f g : Fields}, Fields.beq f g = true → f = g
  | .nil, .nil, _ => rfl
  | .cons _ _ _, .cons _ _ _, h => by
    simp only [Fields.beq, Bool.and_eq_true, beq_iff_eq] at h
    rw [h.1.1, Val.eq_of_beq h.1.2, Fields.eq_of_beq h.2]
  | .nil, .cons _ _ _, h => by simp [Fields.beq] at h
  | .cons _ _ _, .nil, h => by simp [Fields.beq] at h
end

def Fields.get : Fields → Nat → Option Val
  | .nil, _ => none
  | .cons k v rest, key => if k = key then some v else rest.get key

def Fields.append : Fields → Fields → Fields
  | .nil, g => g
  | .cons k v rest, g => .cons k v (rest.append g)

/-- `b` か `a` にある名前の項目を除く。 -/
def Fields.unnamed (b a : Fields) : Fields → Fields
  | .nil => .nil
  | .cons k v rest =>
    if (b.get k).isSome || (a.get k).isSome then Fields.unnamed b a rest else .cons k v (Fields.unnamed b a rest)

/-- 値の中の項目。項目の集まりでなければ空。 -/
def inner : Option Val → Fields
  | some (.node f) => f
  | _ => .nil

/-- `b` と `a` で同じ値か。 -/
def same (b : Option Val) (a : Val) : Bool :=
  match b with
  | some v => Val.beq v a
  | none => false

mutual
def patchValue (t b : Option Val) : Val → Val
  | .leaf n => .leaf n
  | .node a => .node ((Fields.unnamed (inner b) a (inner t)).append (written (inner t) (inner b) a))
/-- `a` の項目ごとの結果。書き手が変えていない項目は、共有の写しのものを残す。 -/
def written (t b : Fields) : Fields → Fields
  | .nil => .nil
  | .cons k v rest =>
    .cons k
      (match t.get k with
        | some now => if same (b.get k) v then now else patchValue (some now) (b.get k) v
        | none => patchValue none (b.get k) v)
      (written t b rest)
end

/-- 書き手が `b` を読んで `a` にした変更を、共有の写し `t` に入れる。 -/
def patch (t b a : Fields) : Fields := (Fields.unnamed b a t).append (written t b a)

theorem get_append (f g : Fields) (k : Nat) :
    (f.append g).get k = match f.get k with | some v => some v | none => g.get k := by
  induction f using Fields.rec (motive_1 := fun _ => True) with
  | leaf => trivial
  | node => trivial
  | nil => rfl
  | cons key v rest _ ih =>
    simp only [Fields.append, Fields.get]
    split
    · rfl
    · exact ih

theorem get_unnamed (b a t : Fields) (k : Nat) :
    (Fields.unnamed b a t).get k = if (b.get k).isSome || (a.get k).isSome then none else t.get k := by
  induction t using Fields.rec (motive_1 := fun _ => True) with
  | leaf => trivial
  | node => trivial
  | nil => simp [Fields.unnamed, Fields.get]
  | cons key v rest _ ih =>
    simp only [Fields.unnamed]
    by_cases hk : key = k
    · subst hk
      by_cases h : ((b.get key).isSome || (a.get key).isSome) = true
      · rw [ite_eq_left h, ih, ite_eq_left h, ite_eq_left h]
      · rw [ite_eq_right h, ite_eq_right h]; simp [Fields.get]
    · split
      · rw [ih]; simp only [Fields.get, hk, ite_false]
      · simp only [Fields.get, hk, ite_false]; exact ih

/-- 書いた項目の値。 -/
def result (t b : Fields) (k : Nat) (v : Val) : Val :=
  match t.get k with
  | some now => if same (b.get k) v then now else patchValue (some now) (b.get k) v
  | none => patchValue none (b.get k) v

theorem get_written (t b a : Fields) (k : Nat) : (written t b a).get k = (a.get k).map (result t b k) := by
  induction a using Fields.rec (motive_1 := fun _ => True) with
  | leaf => trivial
  | node => trivial
  | nil => rfl
  | cons key v rest _ ih =>
    simp only [written, Fields.get]
    split
    · next h => subst h; rfl
    · exact ih

theorem get_patch (t b a : Fields) (k : Nat) :
    (patch t b a).get k = match a.get k with
      | some v => some (result t b k v)
      | none => if (b.get k).isSome then none else t.get k := by
  rw [patch, get_append, get_unnamed, get_written]
  cases ha : a.get k <;> cases hb : b.get k <;> cases ht : t.get k <;> simp

/-! ## 書き手が知らない項目 -/

/-- 名前をたどった先の値。 -/
def at_ : List Nat → Val → Option Val
  | [], v => some v
  | k :: path, .node f => (f.get k).bind (at_ path)
  | _ :: _, .leaf _ => none

/--
`path` は書き手が知らない所。途中までの集まりは書き手も持っているが、その先の名前が、読んだ内容にも書いた内容にも無い。
-/
inductive Unseen : List Nat → Fields → Fields → Prop where
  | here {k : Nat} {path : List Nat} {b a : Fields} : b.get k = none → a.get k = none → Unseen (k :: path) b a
  | within {k : Nat} {path : List Nat} {b a f g : Fields} :
      b.get k = some (.node f) → a.get k = some (.node g) → Unseen path f g → Unseen (k :: path) b a

/-- 書き手が知らない項目は、書き手が何を変えても、共有の教材に元のまま残る。どれだけ深くても。 -/
theorem unseen_survives {path : List Nat} {b a : Fields} (h : Unseen path b a) (t : Fields)
    (there : (at_ path (.node t)).isSome) : at_ path (.node (patch t b a)) = at_ path (.node t) := by
  induction h generalizing t with
  | here hb ha => simp only [at_, get_patch, ha, hb]; rfl
  | @within k path b a f g hb ha _ ih =>
    simp only [at_] at there ⊢
    rw [get_patch, ha]
    simp only [Option.bind_some, result]
    cases ht : t.get k with
    | none => rw [ht] at there; simp at there
    | some now =>
      simp only [ht, Option.bind_some] at there ⊢
      split
      · rfl
      · cases now with
        | leaf n => cases path with
          | nil => rename_i hu; cases hu
          | cons => simp [at_] at there
        | node fields =>
          rw [hb]
          exact ih fields there

/-- 書き手が消した項目は、共有の教材からも消える。 -/
theorem removed_goes (t b a : Fields) (k : Nat) (hb : (b.get k).isSome) (ha : a.get k = none) : (patch t b a).get k = none := by
  rw [get_patch, ha]; simp [hb]

/-! ## 書いた内容が読めること -/

theorem same_eq {b : Option Val} {a : Val} (h : same b a = true) : b = some a := by
  cases b with
  | none => simp [same] at h
  | some v => exact congrArg some (Val.eq_of_beq (by simpa [same] using h))

/-- 値の形。葉ならその値、集まりなら `none`。 -/
def shape : Val → Option Nat
  | .leaf n => some n
  | .node _ => none

theorem reads_back_value (path : List Nat) (b : Option Val) (a : Val) :
    (at_ path (patchValue b b a)).map shape = (at_ path a).map shape := by
  induction path generalizing b a with
  | nil => cases a <;> simp [at_, patchValue, shape]
  | cons k path ih =>
    cases a with
    | leaf n => simp [at_, patchValue]
    | node a =>
      simp only [at_, patchValue]
      have := get_patch (inner b) (inner b) a k
      rw [patch] at this
      rw [this]
      cases ha : a.get k with
      | none => simp only; cases hb : (inner b).get k <;> simp
      | some v =>
        simp only [Option.bind_some, result]
        cases hb : (inner b).get k with
        | none => exact ih none v
        | some now =>
          simp only
          split
          · next h => rw [Option.some.inj (same_eq h)]
          · exact ih (some now) v

/-- 書き手の写しでは、書いた内容がそのまま読める (ほかの人の変更が無ければ)。どの名前をたどっても同じ値。 -/
theorem own_write_reads_back (path : List Nat) (b a : Fields) :
    (at_ path (.node (patch b b a))).map shape = (at_ path (.node a)).map shape :=
  reads_back_value path (some (.node b)) (.node a)

end SharedSync.Fields
