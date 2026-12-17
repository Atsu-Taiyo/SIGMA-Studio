import SharedSync.Unique

/-!
# 更新日時が戻らないこと、編集がいつか全端末に届くこと

* `listed_never_back`: 一覧の更新日時 (一覧が見せる分) は、どの行動の列をたどっても戻らない。再起動しても。
  再起動しないあいだはミリ秒でも戻らない (`listed_step_mono`)。
* `eventually_everywhere`: どのたどり着ける状態からでも、模型が許す有限個の行動
  (止めた送り直しの再開・受け付け・取り寄せ・カタログの読み直し) で、それまでに打たれたすべての編集が
  サーバーと、指定したすべての端末の記録に入る。サーバーがカタログを進めるなら、その端末の一覧の更新日時も
  受け付けたどの編集にも `throttle` 以内で追いつく。
-/

namespace SharedSync

/-- 再起動か。 -/
def Action.isRestart : Action → Bool
  | .restart _ => true
  | _ => false

/-- 1 歩で、サーバーの記録・打たれた編集・端末の記録は減らず、カタログの時刻は戻らない。 -/
theorem step_grows {r : Rules} {w w' : World} {a : Action} (h : Inv r w) (hs : step r w a = some w') :
    (∀ x ∈ w.created, x ∈ w'.created) ∧ (∀ x ∈ w.log, x ∈ w'.log) ∧ w.catalogAt ≤ w'.catalogAt ∧
    (∀ e, ∀ x ∈ (w.devices e).journal, x ∈ (w'.devices e).journal) := by
  cases a <;> simp only [step] at hs <;> (repeat' split at hs) <;> cases hs
  all_goals refine ⟨?_, ?_, ?_, ?_⟩
  all_goals first
    | (intro x hx; first | exact hx | (simp only [List.mem_append]; first | exact hx | exact Or.inl hx))
    | exact Nat.le_refl _
    | (have := h.catalogPast; simp only; omega)
    | (intro e x hx; first | exact hx | (simp only [set_devices]; split <;> simp_all [mem_addOnce, mem_addMissing]))

/-- 1 歩で、読んだカタログの時刻と、記録した時刻 (分) は戻らない。再起動でなければ記録した時刻はミリ秒でも戻らない。 -/
theorem step_times {r : Rules} {w w' : World} {a : Action} (h : Inv r w) (hs : step r w a = some w') (e : Nat) :
    (w.devices e).catalogRead ≤ (w'.devices e).catalogRead ∧
    minuteOf (w.devices e).editedAt ≤ minuteOf (w'.devices e).editedAt ∧
    (a.isRestart = false → (w.devices e).editedAt ≤ (w'.devices e).editedAt) := by
  cases a <;> simp only [step, Action.isRestart] at hs ⊢ <;> (repeat' split at hs) <;> cases hs
  all_goals try simp only [set_devices]
  all_goals first
    | exact ⟨Nat.le_refl _, Nat.le_refl _, fun _ => Nat.le_refl _⟩
    | (split
       · rename_i he; subst he
         simp only [touched_catalogRead, touched_editedAt]
         first
           | exact ⟨Nat.le_refl _, minute_le (touch_ge r _ _), fun _ => touch_ge r _ _⟩
           | exact ⟨h.readPast _, Nat.le_refl _, fun _ => Nat.le_refl _⟩
           | exact ⟨Nat.le_refl _, Nat.le_refl _, fun _ => Nat.le_refl _⟩
           | exact ⟨Nat.le_refl _, Nat.le_of_eq (h.savedMinute _).symm, fun hf => absurd hf (by simp)⟩
       · exact ⟨Nat.le_refl _, Nat.le_refl _, fun _ => Nat.le_refl _⟩)

/-- 1 歩で、一覧の更新日時は (一覧が見せる分で) 戻らない。再起動でなければミリ秒でも戻らない。 -/
theorem listed_step_mono {r : Rules} {w w' : World} {a : Action} (h : Inv r w) (hs : step r w a = some w') (d : Nat) :
    minuteOf (w.devices d).listed ≤ minuteOf (w'.devices d).listed ∧
    (a.isRestart = false → (w.devices d).listed ≤ (w'.devices d).listed) := by
  obtain ⟨hr, hm, he⟩ := step_times h hs d
  simp only [DeviceState.listed, minute_max]
  refine ⟨?_, fun hn => ?_⟩
  · have := minute_le hr; omega
  · have := he hn; omega

theorem Steps.trans {r : Rules} {w₁ w₂ w₃ : World} (h₁ : Steps r w₁ w₂) (h₂ : Steps r w₂ w₃) : Steps r w₁ w₃ := by
  induction h₁ with
  | refl => exact h₂
  | step a hs _ ih => exact .step a hs (ih h₂)

theorem Steps.single {r : Rules} {w w' : World} (a : Action) (hs : SharedSync.step r w a = some w') : Steps r w w' :=
  .step a hs (.refl _)

theorem Steps.reachable {r : Rules} {w w' : World} (hs : Steps r w w') (h : Reachable r w) : Reachable r w' := by
  induction hs with
  | refl => exact h
  | step a hs _ ih => exact ih (.step a h hs)

/-- 行動を何歩続けても、サーバーの記録・打たれた編集・端末の記録は減らない。 -/
theorem Steps.grows {r : Rules} {w w' : World} (hs : Steps r w w') (h : Reachable r w) :
    (∀ x ∈ w.created, x ∈ w'.created) ∧ (∀ x ∈ w.log, x ∈ w'.log) ∧
    (∀ e, ∀ x ∈ (w.devices e).journal, x ∈ (w'.devices e).journal) := by
  induction hs with
  | refl => exact ⟨fun _ hx => hx, fun _ hx => hx, fun _ _ hx => hx⟩
  | step a hs _ ih =>
    obtain ⟨c, l, _, j⟩ := step_grows (reachable_inv h) hs
    obtain ⟨c', l', j'⟩ := ih (.step a h hs)
    exact ⟨fun x hx => c' x (c x hx), fun x hx => l' x (l x hx), fun e x hx => j' e x (j e x hx)⟩

/--
一覧の更新日時は戻らない。どの行動の列 (再起動・切断・再接続・取り寄せを含む) をたどっても、
一覧が見せる分は前と同じかそれより後。
-/
theorem listed_never_back {r : Rules} {w w' : World} (h : Reachable r w) (hs : Steps r w w') (d : Nat) :
    minuteOf (w.devices d).listed ≤ minuteOf (w'.devices d).listed := by
  induction hs with
  | refl => exact Nat.le_refl _
  | step a hs _ ih => exact Nat.le_trans (listed_step_mono (reachable_inv h) hs d).1 (ih (.step a h hs))

/-- 再起動しても、記録・送信待ち・止めた送り直しは残り、一覧が見せる分も変わらない。 -/
theorem restart_keeps {r : Rules} {w w' : World} {d : Nat} (h : Reachable r w) (hs : step r w (.restart d) = some w') :
    (w'.devices d).journal = (w.devices d).journal ∧ (w'.devices d).outbox = (w.devices d).outbox ∧
    (w'.devices d).held = (w.devices d).held ∧ w'.log = w.log ∧
    minuteOf (w'.devices d).listed = minuteOf (w.devices d).listed := by
  simp only [step] at hs; cases hs
  simp [DeviceState.listed, minute_max, (reachable_inv h).savedMinute d]

/-- 打たれた編集 1 つを、サーバーに受け付けさせる (止めてあれば再開してから送る)。 -/
theorem deliver_one {r : Rules} {w : World} {op : Op} (h : Reachable r w) (hc : op ∈ w.created) :
    ∃ w', Steps r w w' ∧ op ∈ w'.acceptedOps := by
  have hi := reachable_inv h
  have hu := reachable_unique h
  by_cases hacc : op ∈ w.acceptedOps
  · exact ⟨w, .refl _, hacc⟩
  have hout : op ∈ (w.devices op.author).outbox := (hi.noLostEdit op hc).resolve_right hacc
  let d := op.author
  let w₁ := w.set d { w.devices d with held := false }
  have h₁ : step r w (.release d) = some w₁ := rfl
  have hfind : (w₁.devices d).outbox.find? (fun x => x.id == op.id) = some op := by
    have hsome : ((w₁.devices d).outbox.find? (fun x => x.id == op.id)).isSome := by
      rw [List.find?_isSome]; exact ⟨op, by simpa [w₁] using hout, by simp⟩
    obtain ⟨x, hx⟩ := Option.isSome_iff_exists.mp hsome
    have xin : x ∈ (w.devices d).outbox := by simpa [w₁] using List.mem_of_find?_eq_some hx
    have xid : x.id = op.id := by simpa using List.find?_some hx
    rw [hx, eq_of_id hu.createdIds (hi.outboxOwn d x xin).1 hc xid]
  let w₂ : World := { w₁ with
    log := w₁.log ++ [⟨op, w₁.now⟩],
    catalogAt := if r.serverTouch && decide (w₁.catalogAt + r.throttle ≤ w₁.now) then w₁.now else w₁.catalogAt }
  have h₂ : step r w₁ (.accept d op.id) = some w₂ := by
    simp only [step, hfind]
    have hheld : (w₁.devices d).held = false := by simp [w₁]
    have hn : op ∉ w₁.acceptedOps := by simpa [w₁] using hacc
    simp only [hheld, Bool.false_eq_true, ite_false, hn]
    rfl
  refine ⟨w₂, .step _ h₁ (.single _ h₂), ?_⟩
  simp [w₂, World.acceptedOps]

/-- 打たれた編集のどれを選んでも、それらをすべてサーバーに受け付けさせられる。 -/
theorem deliver_all {r : Rules} {w : World} (h : Reachable r w) :
    ∀ ops : List Op, (∀ op ∈ ops, op ∈ w.created) → ∃ w', Steps r w w' ∧ ∀ op ∈ ops, op ∈ w'.acceptedOps := by
  intro ops
  induction ops with
  | nil => intro _; exact ⟨w, .refl _, by simp⟩
  | cons op rest ih =>
    intro hc
    obtain ⟨w₁, s₁, a₁⟩ := ih (fun x hx => hc x (List.mem_cons_of_mem _ hx))
    have r₁ := s₁.reachable h
    obtain ⟨w₂, s₂, a₂⟩ := deliver_one r₁ ((s₁.grows h).1 op (hc op (List.mem_cons_self ..)))
    refine ⟨w₂, s₁.trans s₂, ?_⟩
    intro x hx
    rcases List.mem_cons.mp hx with rfl | hx
    · exact a₂
    · have := a₁ x hx
      simp only [World.acceptedOps, List.mem_map] at this ⊢
      obtain ⟨a, ha, rfl⟩ := this
      exact ⟨a, (s₂.grows r₁).2.1 a ha, rfl⟩

/-- 端末 `d` が、サーバーの記録をすべて持ち、カタログを読み終えている。 -/
def Caught (w : World) (d : Nat) : Prop :=
  (∀ a ∈ w.log, a.op ∈ (w.devices d).journal) ∧ w.catalogAt ≤ (w.devices d).listed

/-- 取り寄せとカタログの読み直しは、サーバーの記録もカタログも変えず、ほかの端末が追いついたことも崩さない。 -/
theorem caught_refresh {r : Rules} {w w₁ w₂ : World} {d e : Nat}
    (h₁ : step r w (.sync e) = some w₁) (h₂ : step r w₁ (.poll e) = some w₂) :
    w₂.log = w.log ∧ w₂.catalogAt = w.catalogAt ∧ Caught w₂ e ∧ (Caught w d → Caught w₂ d) := by
  simp only [step] at h₁ h₂; cases h₁; cases h₂
  refine ⟨rfl, rfl, ⟨?_, ?_⟩, ?_⟩
  · intro a ha
    simp only [set_devices, ite_true, set_log] at ha ⊢
    rw [mem_addMissing]
    by_cases hin : a.op ∈ (w.devices e).journal
    · exact Or.inl hin
    · exact Or.inr ⟨List.mem_map_of_mem ha, hin⟩
  · simp only [set_devices, ite_true, set_catalogAt, DeviceState.listed]; exact Nat.le_max_right _ _
  · intro ⟨hj, hl⟩
    refine ⟨?_, ?_⟩
    · intro a ha
      simp only [set_devices, set_log] at ha ⊢
      by_cases hde : d = e
      · subst hde; simp only [ite_true, mem_addMissing]; exact Or.inl (hj a ha)
      · simp only [hde, ite_false]; exact hj a ha
    · simp only [set_devices, set_catalogAt, DeviceState.listed] at hl ⊢
      by_cases hde : d = e
      · subst hde; simp only [ite_true]; exact Nat.le_max_right _ _
      · simp only [hde, ite_false]; exact hl

/-- 指定した端末がみな取り寄せてカタログを読み直すと、どれもサーバーに追いつく。 -/
theorem catch_up {r : Rules} (w : World) :
    ∀ ds : List Nat, ∃ w', Steps r w w' ∧ w'.log = w.log ∧ ∀ d ∈ ds, Caught w' d := by
  intro ds
  induction ds with
  | nil => exact ⟨w, .refl _, rfl, by simp⟩
  | cons e rest ih =>
    obtain ⟨w₁, s₁, l₁, c₁⟩ := ih
    let w₂ := w₁.set e { w₁.devices e with journal := addMissing (w₁.devices e).journal w₁.acceptedOps }
    have h₂ : step r w₁ (.sync e) = some w₂ := rfl
    let w₃ := w₂.set e { w₂.devices e with catalogRead := w₂.catalogAt }
    have h₃ : step r w₂ (.poll e) = some w₃ := rfl
    refine ⟨w₃, s₁.trans (.step _ h₂ (.single _ h₃)), ?_, ?_⟩
    · rw [(caught_refresh (d := e) h₂ h₃).1, l₁]
    · intro d hd
      rcases List.mem_cons.mp hd with rfl | hd
      · exact (caught_refresh (d := d) h₂ h₃).2.2.1
      · exact (caught_refresh h₂ h₃).2.2.2 (c₁ d hd)

/--
どの編集も、いつか全端末に届く: どのたどり着ける状態からでも、模型が許す有限個の行動で、それまでに打たれた
すべての編集がサーバーに受け付けられ、`ds` のどの端末の記録にも入る。サーバーがカタログを進めるなら、
その端末の一覧の更新日時も、受け付けたどの編集にも `throttle` 以内で追いつく (教材を開いていなくても)。
使う行動は、止めた送り直しの再開 (`release`: アプリでは人が直して送り直すこと)・受け付け (`accept`)・
取り寄せ (`sync`)・カタログの読み直し (`poll`) だけ。
-/
theorem eventually_everywhere {r : Rules} {w : World} (h : Reachable r w) (ds : List Nat) :
    ∃ w', Steps r w w' ∧ (∀ op ∈ w.created, op ∈ w'.acceptedOps) ∧
      ∀ d ∈ ds, (∀ op ∈ w.created, op ∈ (w'.devices d).journal) ∧
        (r.serverTouch = true → ∀ a ∈ w'.log, a.acceptedAt ≤ (w'.devices d).listed + r.throttle) := by
  obtain ⟨w₁, s₁, a₁⟩ := deliver_all h w.created (fun _ hx => hx)
  have r₁ := s₁.reachable h
  obtain ⟨w₂, s₂, l₂, c₂⟩ := catch_up w₁ ds
  have r₂ := s₂.reachable r₁
  have acc : ∀ op ∈ w.created, op ∈ w₂.acceptedOps := by
    intro op hop
    simp only [World.acceptedOps, l₂]; exact a₁ op hop
  refine ⟨w₂, s₁.trans s₂, acc, ?_⟩
  intro d hd
  obtain ⟨hj, hl⟩ := c₂ d hd
  refine ⟨?_, ?_⟩
  · intro op hop
    have := acc op hop
    simp only [World.acceptedOps, List.mem_map] at this
    obtain ⟨a, ha, rfl⟩ := this
    exact hj a ha
  · intro hr a ha
    have := (reachable_inv r₂).catalogCovers hr a ha
    omega

end SharedSync
