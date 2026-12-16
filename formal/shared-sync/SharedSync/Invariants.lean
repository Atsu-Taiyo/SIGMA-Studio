import SharedSync.Model

/-!
# いつも成り立つこと

`Inv` は、初めの状態から `step` でたどり着けるどの状態でも成り立つ (`reachable_inv`)。
`Rules` に関係なく成り立つものと、切り替えを入れたときだけ成り立つものがある。
-/

namespace SharedSync

/-- たどり着けるどの状態でも成り立つこと。 -/
structure Inv (r : Rules) (w : World) : Prop where
  createdPast : ∀ op ∈ w.created, op.typedAt ≤ w.now
  acceptedPast : ∀ a ∈ w.log, a.acceptedAt ≤ w.now
  catalogPast : w.catalogAt ≤ w.now
  recordedPast : ∀ d, (w.devices d).editedAt ≤ w.now
  /-- 打った端末は、自分の編集をいつも持っている。 -/
  authorKeeps : ∀ op ∈ w.created, op ∈ (w.devices op.author).journal
  /-- 編集は失われない: 打った端末の送信待ちにあるか、サーバーが受け付けている。 -/
  noLostEdit : ∀ op ∈ w.created, op ∈ (w.devices op.author).outbox ∨ op ∈ w.acceptedOps
  outboxOwn : ∀ d, ∀ op ∈ (w.devices d).outbox, op ∈ w.created ∧ op.author = d
  logCreated : ∀ a ∈ w.log, a.op ∈ w.created
  journalCreated : ∀ d, ∀ op ∈ (w.devices d).journal, op ∈ w.created
  /-- 端末が時刻を記録するなら、自分の編集はすべて一覧の更新日時に入っている。 -/
  ownEditListed : r.recordEditTime = true →
    ∀ d, ∀ op ∈ (w.devices d).journal, op.author = d → op.typedAt ≤ (w.devices d).editedAt
  /-- サーバーがカタログを進めるなら、カタログの更新日時は受け付けたどの編集にも `throttle` 以内で追いつく。 -/
  catalogCovers : r.serverTouch = true → ∀ a ∈ w.log, a.acceptedAt ≤ w.catalogAt + r.throttle

@[simp] theorem set_devices (w : World) (d : Nat) (s : DeviceState) (e : Nat) :
    (w.set d s).devices e = if e = d then s else w.devices e := rfl
@[simp] theorem set_now (w : World) (d : Nat) (s : DeviceState) : (w.set d s).now = w.now := rfl
@[simp] theorem set_nextId (w : World) (d : Nat) (s : DeviceState) : (w.set d s).nextId = w.nextId := rfl
@[simp] theorem set_created (w : World) (d : Nat) (s : DeviceState) : (w.set d s).created = w.created := rfl
@[simp] theorem set_log (w : World) (d : Nat) (s : DeviceState) : (w.set d s).log = w.log := rfl
@[simp] theorem set_catalogAt (w : World) (d : Nat) (s : DeviceState) : (w.set d s).catalogAt = w.catalogAt := rfl
@[simp] theorem set_acceptedOps (w : World) (d : Nat) (s : DeviceState) :
    (w.set d s).acceptedOps = w.acceptedOps := rfl

theorem touch_ge (r : Rules) (s : DeviceState) (now : Nat) : s.editedAt ≤ touch r s now := by
  unfold touch; split
  · exact Nat.le_max_left _ _
  · exact Nat.le_refl _

theorem touch_le (r : Rules) (s : DeviceState) (now : Nat) (h : s.editedAt ≤ now) : touch r s now ≤ now := by
  unfold touch; split
  · exact Nat.max_le.mpr ⟨h, Nat.le_refl _⟩
  · exact h

theorem touch_now (r : Rules) (s : DeviceState) (now : Nat) (h : r.recordEditTime = true) : now ≤ touch r s now := by
  unfold touch; simp only [h, ite_true]; exact Nat.le_max_right _ _

theorem mem_addOnce {journal : List Op} {op x : Op} :
    x ∈ addOnce journal op ↔ x ∈ journal ∨ x = op := by
  unfold addOnce
  split
  · constructor
    · exact Or.inl
    · rintro (h | rfl) <;> assumption
  · simp

theorem mem_addMissing {journal ops : List Op} {x : Op} :
    x ∈ addMissing journal ops ↔ x ∈ journal ∨ (x ∈ ops ∧ x ∉ journal) := by
  unfold addMissing; simp [List.mem_filter]

theorem init_inv (r : Rules) : Inv r World.init := by
  constructor <;> simp [World.init, DeviceState.empty, World.acceptedOps]

/-- 端末 1 台の、送信と時刻にかかわらない値 (`held`・`live`・`catalogRead`) だけを変えても崩れない。 -/
theorem inv_set_flags {r : Rules} {w : World} {d : Nat} {s : DeviceState} (h : Inv r w)
    (hj : s.journal = (w.devices d).journal) (ho : s.outbox = (w.devices d).outbox)
    (he : s.editedAt = (w.devices d).editedAt) : Inv r (w.set d s) := by
  have j : ∀ e, ((w.set d s).devices e).journal = (w.devices e).journal := by
    intro e; simp only [set_devices]; split <;> simp_all
  have o : ∀ e, ((w.set d s).devices e).outbox = (w.devices e).outbox := by
    intro e; simp only [set_devices]; split <;> simp_all
  have t : ∀ e, ((w.set d s).devices e).editedAt = (w.devices e).editedAt := by
    intro e; simp only [set_devices]; split <;> simp_all
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · simpa using h.createdPast
  · simpa using h.acceptedPast
  · simpa using h.catalogPast
  · intro e; rw [t]; simpa using h.recordedPast e
  · intro op hop; rw [j]; exact h.authorKeeps op hop
  · intro op hop; rw [o]; exact h.noLostEdit op hop
  · intro e op hop; rw [o] at hop; exact h.outboxOwn e op hop
  · simpa using h.logCreated
  · intro e op hop; rw [j] at hop; exact h.journalCreated e op hop
  · intro hr e op hop ha; rw [j] at hop; rw [t]; exact h.ownEditListed hr e op hop ha
  · simpa using h.catalogCovers

theorem inv_tick {r : Rules} {w : World} {to : Nat} (h : Inv r w) (hle : w.now ≤ to) :
    Inv r { w with now := to } := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · intro op hop; have := h.createdPast op hop; simp; omega
  · intro a ha; have := h.acceptedPast a ha; simp; omega
  · have := h.catalogPast; simp; omega
  · intro e; have := h.recordedPast e; simp; omega
  · exact h.authorKeeps
  · exact h.noLostEdit
  · exact h.outboxOwn
  · exact h.logCreated
  · exact h.journalCreated
  · exact h.ownEditListed
  · exact h.catalogCovers

theorem inv_edit {r : Rules} {w : World} {d : Nat} (h : Inv r w) :
    Inv r { (w.set d { w.devices d with
        journal := (w.devices d).journal ++ [⟨w.nextId, d, w.now⟩],
        outbox := (w.devices d).outbox ++ [⟨w.nextId, d, w.now⟩],
        editedAt := touch r (w.devices d) w.now })
      with nextId := w.nextId + 1, created := w.created ++ [⟨w.nextId, d, w.now⟩] } := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · intro op hop
    simp only [List.mem_append, List.mem_singleton] at hop
    rcases hop with hop | rfl
    · simpa using h.createdPast op hop
    · simp
  · simpa using h.acceptedPast
  · simpa using h.catalogPast
  · intro e
    simp only [set_devices, set_now]
    split
    · subst e; exact touch_le r _ _ (h.recordedPast d)
    · exact h.recordedPast e
  · intro op hop
    simp only [List.mem_append, List.mem_singleton] at hop
    simp only [set_devices]
    rcases hop with hop | rfl
    · split
      · rename_i he; simp only [List.mem_append]; exact Or.inl (he ▸ h.authorKeeps op hop)
      · exact h.authorKeeps op hop
    · simp
  · intro op hop
    simp only [List.mem_append, List.mem_singleton] at hop
    simp only [set_devices, World.acceptedOps, set_log]
    rcases hop with hop | rfl
    · rcases h.noLostEdit op hop with ho | ha
      · left; split
        · rename_i he; simp only [List.mem_append]; exact Or.inl (he ▸ ho)
        · exact ho
      · right; exact ha
    · left; simp
  · intro e op hop
    simp only [set_devices] at hop
    split at hop
    · rename_i he; subst he
      simp only [List.mem_append, List.mem_singleton] at hop
      rcases hop with hop | rfl
      · have := h.outboxOwn e op hop; simp only [List.mem_append]; exact ⟨Or.inl this.1, this.2⟩
      · simp
    · have := h.outboxOwn e op hop; simp only [List.mem_append]; exact ⟨Or.inl this.1, this.2⟩
  · intro a ha; simp only [List.mem_append]; exact Or.inl (h.logCreated a ha)
  · intro e op hop
    simp only [set_devices] at hop
    simp only [List.mem_append]
    split at hop
    · rename_i he; subst he
      simp only [List.mem_append, List.mem_singleton] at hop
      rcases hop with hop | rfl
      · exact Or.inl (h.journalCreated e op hop)
      · simp
    · exact Or.inl (h.journalCreated e op hop)
  · intro hr e op hop ha
    simp only [set_devices] at hop ⊢
    split at hop
    · rename_i he; subst he
      rw [ite_eq_left rfl]
      simp only [List.mem_append, List.mem_singleton] at hop
      rcases hop with hop | rfl
      · exact Nat.le_trans (h.ownEditListed hr e op hop ha) (touch_ge r _ _)
      · exact touch_now r _ _ hr
    · rename_i he; simp only [ite_eq_right he]; exact h.ownEditListed hr e op hop ha
  · simpa using h.catalogCovers

theorem inv_accept {r : Rules} {w : World} {d : Nat} {op : Op} (h : Inv r w)
    (hop : op ∈ (w.devices d).outbox) :
    Inv r { w with
      log := w.log ++ [⟨op, w.now⟩],
      catalogAt := if r.serverTouch && decide (w.catalogAt + r.throttle ≤ w.now) then w.now else w.catalogAt } := by
  have own := h.outboxOwn d op hop
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · exact h.createdPast
  · intro a ha
    simp only [List.mem_append, List.mem_singleton] at ha
    rcases ha with ha | rfl
    · exact h.acceptedPast a ha
    · simp
  · have := h.catalogPast; simp only; split <;> omega
  · exact h.recordedPast
  · exact h.authorKeeps
  · intro x hx
    rcases h.noLostEdit x hx with ho | ha
    · exact Or.inl ho
    · right; simp only [World.acceptedOps, List.map_append, List.mem_append] at ha ⊢; exact Or.inl ha
  · exact h.outboxOwn
  · intro a ha
    simp only [List.mem_append, List.mem_singleton] at ha
    rcases ha with ha | rfl
    · exact h.logCreated a ha
    · exact own.1
  · exact h.journalCreated
  · exact h.ownEditListed
  · intro hs a ha
    have cp := h.catalogPast
    simp only [List.mem_append, List.mem_singleton] at ha
    simp only [hs, Bool.true_and, decide_eq_true_eq]
    split
    · rcases ha with ha | rfl
      · have := h.acceptedPast a ha; omega
      · simp
    · rename_i hn
      rcases ha with ha | rfl
      · exact h.catalogCovers hs a ha
      · simp only; omega

theorem inv_ack {r : Rules} {w : World} {d : Nat} {op : Op} (h : Inv r w)
    (hacc : op ∈ w.acceptedOps) :
    Inv r (w.set d { w.devices d with outbox := (w.devices d).outbox.erase op }) := by
  have j : ∀ e, ((w.set d { w.devices d with outbox := (w.devices d).outbox.erase op }).devices e).journal = (w.devices e).journal := by
    intro e; simp only [set_devices]; split <;> simp_all
  have t : ∀ e, ((w.set d { w.devices d with outbox := (w.devices d).outbox.erase op }).devices e).editedAt = (w.devices e).editedAt := by
    intro e; simp only [set_devices]; split <;> simp_all
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · simpa using h.createdPast
  · simpa using h.acceptedPast
  · simpa using h.catalogPast
  · intro e; rw [t]; simpa using h.recordedPast e
  · intro x hx; rw [j]; exact h.authorKeeps x hx
  · intro x hx
    simp only [set_acceptedOps, set_devices]
    rcases h.noLostEdit x hx with ho | ha
    · split
      · rename_i he; subst he
        by_cases hxo : x = op
        · subst hxo; exact Or.inr hacc
        · left; exact (List.mem_erase_of_ne hxo).mpr ho
      · exact Or.inl ho
    · exact Or.inr ha
  · intro e x hx
    simp only [set_devices] at hx
    split at hx
    · rename_i he; subst he; exact h.outboxOwn e x (List.mem_of_mem_erase hx)
    · exact h.outboxOwn e x hx
  · simpa using h.logCreated
  · intro e x hx; rw [j] at hx; exact h.journalCreated e x hx
  · intro hr e x hx ha; rw [j] at hx; rw [t]; exact h.ownEditListed hr e x hx ha
  · simpa using h.catalogCovers

/-- 自分の編集が、相手から届いた編集として足されることはない (足すのは記録に無いものだけ)。 -/
theorem not_own_of_missing {r : Rules} {w : World} {d : Nat} {x : Op} (h : Inv r w)
    (hc : x ∈ w.created) (hn : x ∉ (w.devices d).journal) : x.author ≠ d := by
  intro ha; subst ha; exact hn (h.authorKeeps x hc)

theorem inv_push {r : Rules} {w : World} {d : Nat} {a : Accepted} (h : Inv r w) (ha : a ∈ w.log) :
    Inv r (w.set d { w.devices d with
      journal := addOnce (w.devices d).journal a.op, editedAt := touch r (w.devices d) w.now }) := by
  have o : ∀ e, ((w.set d { w.devices d with journal := addOnce (w.devices d).journal a.op, editedAt := touch r (w.devices d) w.now }).devices e).outbox = (w.devices e).outbox := by
    intro e; simp only [set_devices]; split <;> simp_all
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · simpa using h.createdPast
  · simpa using h.acceptedPast
  · simpa using h.catalogPast
  · intro e
    simp only [set_devices, set_now]
    split
    · rename_i he; subst he; exact touch_le r _ _ (h.recordedPast e)
    · exact h.recordedPast e
  · intro x hx
    simp only [set_devices]
    split
    · rename_i he; rw [mem_addOnce]; exact Or.inl (he ▸ h.authorKeeps x hx)
    · exact h.authorKeeps x hx
  · intro x hx; rw [o]; exact h.noLostEdit x hx
  · intro e x hx; rw [o] at hx; exact h.outboxOwn e x hx
  · simpa using h.logCreated
  · intro e x hx
    simp only [set_devices] at hx
    by_cases he : e = d
    · rw [ite_eq_left he] at hx
      rcases mem_addOnce.mp hx with hx | rfl
      · subst he; exact h.journalCreated e x hx
      · exact h.logCreated _ ha
    · rw [ite_eq_right he] at hx; exact h.journalCreated e x hx
  · intro hr e x hx hau
    simp only [set_devices] at hx ⊢
    split at hx
    · rename_i he; subst he
      rw [ite_eq_left rfl]
      by_cases hin : x ∈ (w.devices e).journal
      · exact Nat.le_trans (h.ownEditListed hr e x hin hau) (touch_ge r _ _)
      · rcases mem_addOnce.mp hx with hx | rfl
        · exact absurd hx hin
        · exact absurd hau (not_own_of_missing h (h.logCreated _ ha) hin)
    · rename_i he; simp only [ite_eq_right he]; exact h.ownEditListed hr e x hx hau
  · simpa using h.catalogCovers

theorem inv_sync {r : Rules} {w : World} {d : Nat} (h : Inv r w) :
    Inv r (w.set d { w.devices d with journal := addMissing (w.devices d).journal w.acceptedOps }) := by
  have o : ∀ e, ((w.set d { w.devices d with journal := addMissing (w.devices d).journal w.acceptedOps }).devices e).outbox = (w.devices e).outbox := by
    intro e; simp only [set_devices]; split <;> simp_all
  have t : ∀ e, ((w.set d { w.devices d with journal := addMissing (w.devices d).journal w.acceptedOps }).devices e).editedAt = (w.devices e).editedAt := by
    intro e; simp only [set_devices]; split <;> simp_all
  have fromLog : ∀ x, x ∈ w.acceptedOps → x ∈ w.created := by
    intro x hx
    simp only [World.acceptedOps, List.mem_map] at hx
    obtain ⟨a, ha, rfl⟩ := hx
    exact h.logCreated a ha
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · simpa using h.createdPast
  · simpa using h.acceptedPast
  · simpa using h.catalogPast
  · intro e; rw [t]; simpa using h.recordedPast e
  · intro x hx
    simp only [set_devices]
    split
    · rename_i he; rw [mem_addMissing]; exact Or.inl (he ▸ h.authorKeeps x hx)
    · exact h.authorKeeps x hx
  · intro x hx; rw [o]; exact h.noLostEdit x hx
  · intro e x hx; rw [o] at hx; exact h.outboxOwn e x hx
  · simpa using h.logCreated
  · intro e x hx
    simp only [set_devices] at hx
    by_cases he : e = d
    · rw [ite_eq_left he] at hx
      rcases mem_addMissing.mp hx with hx | ⟨hl, _⟩
      · subst he; exact h.journalCreated e x hx
      · exact fromLog x hl
    · rw [ite_eq_right he] at hx; exact h.journalCreated e x hx
  · intro hr e x hx hau
    rw [t]
    simp only [set_devices] at hx
    split at hx
    · rename_i he; subst he
      rcases mem_addMissing.mp hx with hx | ⟨hl, hn⟩
      · exact h.ownEditListed hr e x hx hau
      · exact absurd hau (not_own_of_missing h (fromLog x hl) hn)
    · exact h.ownEditListed hr e x hx hau
  · simpa using h.catalogCovers

theorem find_mem {α : Type} {p : α → Bool} {l : List α} {x : α} (h : l.find? p = some x) : x ∈ l :=
  List.mem_of_find?_eq_some h

/-- どの 1 歩も `Inv` を崩さない。 -/
theorem inv_step {r : Rules} {w w' : World} (a : Action) (h : Inv r w) (hs : step r w a = some w') :
    Inv r w' := by
  cases a with
  | tick to =>
    simp only [step] at hs; split at hs
    · cases hs; exact inv_tick h (by assumption)
    · cases hs
  | edit d => simp only [step] at hs; cases hs; exact inv_edit h
  | accept d id =>
    simp only [step] at hs
    split at hs
    · cases hs
    · rename_i op hf
      split at hs
      · cases hs
      · split at hs
        · cases hs; exact h
        · cases hs; exact inv_accept h (find_mem hf)
  | ack d id =>
    simp only [step] at hs
    split at hs
    · cases hs
    · split at hs
      · cases hs; exact inv_ack h (by assumption)
      · cases hs
  | refuse d =>
    simp only [step] at hs; split at hs
    · cases hs
    · cases hs; exact inv_set_flags h rfl rfl rfl
  | release d => simp only [step] at hs; cases hs; exact inv_set_flags h rfl rfl rfl
  | connect d => simp only [step] at hs; cases hs; exact inv_set_flags h rfl rfl rfl
  | disconnect d => simp only [step] at hs; cases hs; exact inv_set_flags h rfl rfl rfl
  | push d id =>
    simp only [step] at hs
    split at hs
    · cases hs
    · split at hs
      · cases hs
      · rename_i a' hf; cases hs; exact inv_push h (find_mem hf)
  | sync d => simp only [step] at hs; cases hs; exact inv_sync h
  | poll d => simp only [step] at hs; cases hs; exact inv_set_flags h rfl rfl rfl
  | restart d => simp only [step] at hs; cases hs; exact inv_set_flags h rfl rfl rfl

theorem reachable_inv {r : Rules} {w : World} (h : Reachable r w) : Inv r w := by
  induction h with
  | init => exact init_inv r
  | step a _ hs ih => exact inv_step a ih hs

end SharedSync
