import SharedSync.Invariants

/-!
# 確かめたこと

どれも、初めの状態から `step` でたどり着けるすべての状態についての証明 (有限の探索ではない)。
-/

namespace SharedSync

/-- 編集は失われない。打った端末の送信待ちに残っているか、サーバーが受け付けている。 -/
theorem no_lost_edit {r : Rules} {w : World} (h : Reachable r w) :
    ∀ op ∈ w.created, op ∈ (w.devices op.author).outbox ∨ op ∈ w.acceptedOps :=
  (reachable_inv h).noLostEdit

/--
端末が時刻を記録するなら、自分の編集はすべて、その端末の一覧の更新日時 (一覧が見せる分) 以前に打たれている。
再起動をまたいでも成り立つ。
-/
theorem own_edit_listed {r : Rules} {w : World} (h : Reachable r w) (hr : r.recordEditTime = true)
    (d : Nat) : ∀ op ∈ (w.devices d).journal, op.author = d → minuteOf op.typedAt ≤ minuteOf (w.devices d).listed := by
  intro op hop ha
  exact Nat.le_trans ((reachable_inv h).ownEditListed hr d op hop ha) (minute_le (Nat.le_max_left _ _))

/-- 接続中に届いた編集は、届いた時点で一覧の更新日時に入る。 -/
theorem push_listed {r : Rules} {w w' : World} {d id : Nat} (h : Reachable r w) (hr : r.recordEditTime = true)
    (hs : step r w (.push d id) = some w') :
    ∃ a ∈ w.log, a.op.id = id ∧ a.op ∈ (w'.devices d).journal ∧ a.acceptedAt ≤ (w'.devices d).listed := by
  simp only [step] at hs
  split at hs
  · cases hs
  · split at hs
    · cases hs
    · rename_i a hf
      cases hs
      have mem := List.mem_of_find?_eq_some hf
      have hid : a.op.id = id := by simpa using List.find?_some hf
      refine ⟨a, mem, hid, ?_, ?_⟩
      · simp [mem_addOnce]
      · simp only [set_devices, ite_true, DeviceState.listed, touched_editedAt]
        exact Nat.le_trans ((reachable_inv h).acceptedPast a mem)
          (Nat.le_trans (touch_now r _ _ hr) (Nat.le_max_left _ _))

/--
カタログを読んだ端末の一覧の更新日時は、サーバーが受け付けたどの編集にも `throttle` 以内で追いつく
(サーバーがカタログを進める場合)。読んだ編集が自分のものでも相手のものでも、教材を開いていなくても。
-/
theorem poll_listed {r : Rules} {w w' : World} {d : Nat} (h : Reachable r w) (hr : r.serverTouch = true)
    (hs : step r w (.poll d) = some w') :
    ∀ a ∈ w'.log, a.acceptedAt ≤ (w'.devices d).listed + r.throttle := by
  simp only [step] at hs
  cases hs
  intro a ha
  have := (reachable_inv h).catalogCovers hr a ha
  simp only [set_devices, ite_true, DeviceState.listed, set_log] at ha ⊢
  have : w.catalogAt ≤ max (w.devices d).editedAt w.catalogAt := Nat.le_max_right _ _
  omega

/-- 取り寄せると、サーバーが受け付けた編集はすべて端末の記録に入る。 -/
theorem sync_converges {r : Rules} {w w' : World} {d : Nat}
    (hs : step r w (.sync d) = some w') : ∀ a ∈ w'.log, a.op ∈ (w'.devices d).journal := by
  simp only [step] at hs
  cases hs
  intro a ha
  simp only [set_devices, ite_true, set_log] at ha ⊢
  rw [mem_addMissing]
  by_cases hin : a.op ∈ (w.devices d).journal
  · exact Or.inl hin
  · exact Or.inr ⟨List.mem_map_of_mem ha, hin⟩

/--
送り直しは必ず進む。送信待ちの先頭の編集は、止められていなければ、サーバーが受け付け
(すでに受け付けていれば何もしない)、端末はそれを送信待ちから外せる。返事が失われて同じ編集を
もう一度送っても、サーバーの記録は増えない。
-/
theorem outbox_progress {r : Rules} {w : World} {d : Nat} {op : Op} {rest : List Op}
    (hout : (w.devices d).outbox = op :: rest) (hheld : (w.devices d).held = false) :
    ∃ w₁ w₂, step r w (.accept d op.id) = some w₁ ∧ step r w₁ (.ack d op.id) = some w₂ ∧
      op ∈ w₂.acceptedOps ∧ (w₂.devices d).outbox = rest := by
  have hfind : (w.devices d).outbox.find? (fun x => x.id == op.id) = some op := by
    rw [hout]; simp
  by_cases hacc : op ∈ w.acceptedOps
  · refine ⟨w, w.set d { w.devices d with outbox := (w.devices d).outbox.erase op }, ?_, ?_, ?_, ?_⟩
    · simp only [step, hfind, hheld]; rw [ite_eq_left hacc]; rfl
    · simp only [step, hfind]; rw [ite_eq_left hacc]
    · simpa using hacc
    · simp [hout]
  · let w₁ : World := { w with
      log := w.log ++ [⟨op, w.now⟩],
      catalogAt := if r.serverTouch && decide (w.catalogAt + r.throttle ≤ w.now) then w.now else w.catalogAt }
    have hacc₁ : op ∈ w₁.acceptedOps := by simp [w₁, World.acceptedOps]
    have hfind₁ : (w₁.devices d).outbox.find? (fun x => x.id == op.id) = some op := hfind
    refine ⟨w₁, w₁.set d { w₁.devices d with outbox := (w₁.devices d).outbox.erase op }, ?_, ?_, ?_, ?_⟩
    · simp only [step, hfind, hheld]; rw [ite_eq_right hacc]; rfl
    · simp only [step, hfind₁]; rw [ite_eq_left hacc₁]
    · simpa using hacc₁
    · simp [w₁, hout]

/-- 同じ編集をもう一度受け付けても、サーバーの記録は変わらない (receipt による重複の除去)。 -/
theorem accept_twice {r : Rules} {w w₁ : World} {d id : Nat}
    (hs : step r w (.accept d id) = some w₁) (hdone : ∀ op, (w.devices d).outbox.find? (fun x => x.id == id) = some op → op ∈ w.acceptedOps) :
    w₁ = w := by
  simp only [step] at hs
  split at hs
  · cases hs
  · rename_i op hf
    have := hdone op hf
    revert hs
    split
    · intro hs; cases hs
    · intro hs; cases hs; rfl
    all_goals (intro hs; first | contradiction | (rename_i hn; exact absurd this hn))

end SharedSync
