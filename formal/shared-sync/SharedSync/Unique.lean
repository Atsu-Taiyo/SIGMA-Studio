import SharedSync.Invariants

/-!
# 同じ編集が 2 度入らないこと

再接続 (`connect`・`sync`)、開き直し (`sync`)、届いた編集 (`push`)、送り直し (`accept` の繰り返し)、
再起動 (`restart`) のどれを何度くり返しても、端末の記録・送信待ち・サーバーの記録に同じ編集は 1 つしかない。
編集の ID (`operationId`) は打たれたときに 1 つずつ配られ、同じ ID の編集は同じ編集。
-/

namespace SharedSync

/-- たどり着けるどの状態でも成り立つ、重複の無さ。 -/
structure Unique (w : World) : Prop where
  /-- 配った ID は、次に配る ID より小さい。 -/
  idsBelow : ∀ op ∈ w.created, op.id < w.nextId
  /-- 打たれた編集の ID はみな違う。 -/
  createdIds : (w.created.map Op.id).Nodup
  journalNodup : ∀ d, (w.devices d).journal.Nodup
  outboxNodup : ∀ d, (w.devices d).outbox.Nodup
  /-- サーバーは同じ編集を 1 度しか記録しない。 -/
  logNodup : w.acceptedOps.Nodup

theorem unique_init : Unique World.init := by
  constructor <;> simp [World.init, DeviceState.empty, World.acceptedOps]

/-- ID が同じ打たれた編集は、同じ編集。 -/
theorem eq_of_id {l : List Op} (hl : (l.map Op.id).Nodup) {x y : Op} (hx : x ∈ l) (hy : y ∈ l)
    (hid : x.id = y.id) : x = y := by
  induction l with
  | nil => cases hx
  | cons a l ih =>
    simp only [List.map_cons, List.nodup_cons, List.mem_map, not_exists, not_and] at hl
    simp only [List.mem_cons] at hx hy
    rcases hx with rfl | hx <;> rcases hy with rfl | hy
    · rfl
    · exact absurd hid.symm (hl.1 y hy)
    · exact absurd hid (hl.1 x hx)
    · exact ih hl.2 hx hy

theorem nodup_append_one {l : List Op} {x : Op} (hl : l.Nodup) (hx : x ∉ l) : (l ++ [x]).Nodup := by
  rw [List.nodup_append]
  refine ⟨hl, by simp, ?_⟩
  intro a ha b hb; simp only [List.mem_singleton] at hb; subst hb
  intro hab; subst hab; exact hx ha

theorem nodup_addOnce {l : List Op} {x : Op} (hl : l.Nodup) : (addOnce l x).Nodup := by
  unfold addOnce; split
  · exact hl
  · exact nodup_append_one hl (by assumption)

theorem nodup_addMissing {l ops : List Op} (hl : l.Nodup) (ho : ops.Nodup) : (addMissing l ops).Nodup := by
  unfold addMissing
  rw [List.nodup_append]
  refine ⟨hl, List.Nodup.sublist List.filter_sublist ho, ?_⟩
  intro a ha b hb hab; subst hab
  simp only [List.mem_filter, decide_eq_true_eq] at hb
  exact hb.2 ha

/-- 端末 1 台の記録と送信待ちを、重複の無いものに替えても崩れない。 -/
theorem unique_set {w : World} {d : Nat} {s : DeviceState} (hu : Unique w)
    (hj : s.journal.Nodup) (ho : s.outbox.Nodup) : Unique (w.set d s) := by
  refine ⟨?_, ?_, ?_, ?_, ?_⟩
  · simpa using hu.idsBelow
  · simpa using hu.createdIds
  · intro e; simp only [set_devices]; split
    · exact hj
    · exact hu.journalNodup e
  · intro e; simp only [set_devices]; split
    · exact ho
    · exact hu.outboxNodup e
  · simpa using hu.logNodup

theorem unique_step {r : Rules} {w w' : World} (a : Action) (h : Inv r w) (hu : Unique w)
    (hs : step r w a = some w') : Unique w' := by
  cases a with
  | tick to =>
    simp only [step] at hs; split at hs
    · cases hs; exact ⟨hu.idsBelow, hu.createdIds, hu.journalNodup, hu.outboxNodup, hu.logNodup⟩
    · cases hs
  | edit d =>
    simp only [step] at hs; cases hs
    have fresh : (⟨w.nextId, d, w.now⟩ : Op) ∉ w.created := by
      intro hin; have := hu.idsBelow _ hin; simp at this
    have hset := unique_set (d := d) (s := { (w.devices d).touched r w.now with
        journal := (w.devices d).journal ++ [⟨w.nextId, d, w.now⟩],
        outbox := (w.devices d).outbox ++ [⟨w.nextId, d, w.now⟩] }) hu
      (nodup_append_one (hu.journalNodup d) (fun hin => fresh (h.journalCreated d _ hin)))
      (nodup_append_one (hu.outboxNodup d) (fun hin => fresh (h.outboxOwn d _ hin).1))
    refine ⟨?_, ?_, hset.journalNodup, hset.outboxNodup, hset.logNodup⟩
    · intro op hop
      simp only [List.mem_append, List.mem_singleton] at hop
      rcases hop with hop | rfl
      · have := hu.idsBelow op hop; simp only; omega
      · simp
    · simp only [List.map_append, List.map_cons, List.map_nil]
      rw [List.nodup_append]
      refine ⟨hu.createdIds, by simp, ?_⟩
      intro a ha b hb; simp only [List.mem_singleton] at hb; subst hb
      simp only [List.mem_map] at ha
      obtain ⟨op, hop, rfl⟩ := ha
      have := hu.idsBelow op hop; omega
  | accept d id =>
    simp only [step] at hs
    split at hs
    · cases hs
    · rename_i op hf
      split at hs
      · cases hs
      · split at hs
        · cases hs; exact hu
        · rename_i hn; cases hs
          refine ⟨hu.idsBelow, hu.createdIds, hu.journalNodup, hu.outboxNodup, ?_⟩
          simp only [World.acceptedOps, List.map_append, List.map_cons, List.map_nil]
          exact nodup_append_one hu.logNodup hn
  | ack d id =>
    simp only [step] at hs
    split at hs
    · cases hs
    · split at hs
      · rename_i op _ _; cases hs
        exact unique_set hu (hu.journalNodup d) ((hu.outboxNodup d).erase op)
      · cases hs
  | refuse d =>
    simp only [step] at hs; split at hs
    · cases hs
    · cases hs; exact unique_set hu (hu.journalNodup d) (hu.outboxNodup d)
  | release d => simp only [step] at hs; cases hs; exact unique_set hu (hu.journalNodup d) (hu.outboxNodup d)
  | connect d => simp only [step] at hs; cases hs; exact unique_set hu (hu.journalNodup d) (hu.outboxNodup d)
  | disconnect d => simp only [step] at hs; cases hs; exact unique_set hu (hu.journalNodup d) (hu.outboxNodup d)
  | push d id =>
    simp only [step] at hs
    split at hs
    · cases hs
    · split at hs
      · cases hs
      · cases hs; exact unique_set hu (nodup_addOnce (hu.journalNodup d)) (hu.outboxNodup d)
  | sync d =>
    simp only [step] at hs; cases hs
    exact unique_set hu (nodup_addMissing (hu.journalNodup d) hu.logNodup) (hu.outboxNodup d)
  | poll d => simp only [step] at hs; cases hs; exact unique_set hu (hu.journalNodup d) (hu.outboxNodup d)
  | restart d => simp only [step] at hs; cases hs; exact unique_set hu (hu.journalNodup d) (hu.outboxNodup d)

theorem reachable_unique {r : Rules} {w : World} (h : Reachable r w) : Unique w := by
  induction h with
  | init => exact unique_init
  | step a hr hs ih => exact unique_step a (reachable_inv hr) ih hs

/--
同じ編集は 2 度入らない: 再接続・開き直し・再起動・送り直しをどうくり返しても、端末の記録と送信待ち、
サーバーの記録に同じ編集は 1 つだけ。端末の記録の中で ID (`operationId`) が同じなら同じ編集。
-/
theorem no_duplicate_edit {r : Rules} {w : World} (h : Reachable r w) (d : Nat) :
    (w.devices d).journal.Nodup ∧ (w.devices d).outbox.Nodup ∧ w.acceptedOps.Nodup ∧
      ∀ x ∈ (w.devices d).journal, ∀ y ∈ (w.devices d).journal, x.id = y.id → x = y := by
  have hu := reachable_unique h
  have hi := reachable_inv h
  exact ⟨hu.journalNodup d, hu.outboxNodup d, hu.logNodup,
    fun x hx y hy => eq_of_id hu.createdIds (hi.journalCreated d x hx) (hi.journalCreated d y hy)⟩

end SharedSync
