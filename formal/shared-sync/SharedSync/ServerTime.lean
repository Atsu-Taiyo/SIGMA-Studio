/-!
# 共有サーバーが、編集に合わせてカタログの更新日時を進めること

`Model.lean` の `Rules.serverTouch` は「サーバーが編集を受け付けたらカタログの更新日時を進める」という仮定で、
進め方は `throttle` ミリ秒に 1 回とだけ書いた。ここでは、共有サーバーがいま実際に行う進め方を書く
(文書の部屋がデータベースを呼ぶ。部屋の中の時刻は分で数える)。

* 編集を受け付けると (`edit`)、一覧がもうその分を示していれば何もしない。示していなければデータベースを呼ぶ。
  呼んでいる間に受け付けた編集は `again` に残す。
* データベースは呼ばれた時の時計で時刻を進める (`record`)。戻さない。
* 答えが届くと (`answer`)、示している分を覚える。`again` があり、分が変わっていれば、もう一度呼ぶ。
* 失敗 (`fail`) では、部屋はその分をもう示したものとして扱い、次の分の編集を待つ。
* 部屋の処理が途中で切れると (`cut`)、答えも失敗も届かない。30 秒後の編集から、また呼べるようになる。

`Rules.keepOwed` は、共有サーバーに頼む変更。まだ一覧に示していない編集があることを部屋に残し (`owed`)、部屋の
タイマー (`alarm`) がもう一度呼ぶ。
-/

namespace SharedSync.ServerTime

inductive Call where
  | none
  /-- 呼んだが、データベースはまだ動いていない。`asked` は呼んだ分。 -/
  | asked (minute : Nat)
  /-- データベースが動いた後、答えが届くまで。`minute` は答え。 -/
  | recorded (minute : Nat)
  deriving DecidableEq, Repr

/-- 時刻はすべて分。 -/
structure State where
  now : Nat
  /-- 受け付けた最後の編集。 -/
  edited : Nat
  /-- カタログの更新日時。 -/
  catalog : Nat
  /-- 一覧が示していると部屋が覚えている分。 -/
  listed : Nat
  call : Call
  again : Bool
  /-- まだ示していない編集がある、という部屋の記録 (`Rules.keepOwed` のときだけ使う)。 -/
  owed : Bool
  deriving DecidableEq, Repr

def State.init : State := ⟨0, 0, 0, 0, .none, false, false⟩

structure Rules where
  /-- 示していない編集があることを部屋に残し、タイマーでもう一度呼ぶ。 -/
  keepOwed : Bool

/-- いまの共有サーバー。 -/
def Rules.now : Rules := ⟨false⟩
/-- 共有サーバーに頼む変更。 -/
def Rules.asked : Rules := ⟨true⟩

inductive Action where
  | tick (to : Nat)
  | edit
  | record
  | answer
  | fail
  | cut
  | alarm
  deriving DecidableEq, Repr

def step (r : Rules) (s : State) : Action → Option State
  | .tick to => if s.now ≤ to then some { s with now := to } else none
  | .edit =>
    let s := { s with edited := s.now }
    if s.now ≤ s.listed then some s
    else match s.call with
      | .none => some { s with call := .asked s.now, again := false, owed := r.keepOwed }
      | _ => some { s with again := true, owed := r.keepOwed }
  | .record =>
    match s.call with
    | .asked _ => some { s with catalog := max s.catalog s.now, call := .recorded (max s.catalog s.now) }
    | _ => none
  | .answer =>
    match s.call with
    | .recorded minute =>
      if s.again && decide (minute < s.now) then some { s with listed := minute, again := false, call := .asked s.now }
      else some { s with listed := minute, again := false, call := .none, owed := false }
    | _ => none
  | .fail =>
    match s.call with
    | .none => none
    | .asked minute | .recorded minute =>
      if s.again && decide (minute < s.now) then some { s with listed := max s.listed minute, again := false, call := .asked s.now }
      else some { s with listed := max s.listed minute, again := false, call := .none }
  | .cut => if s.call = .none then none else some { s with call := .none }
  | .alarm => if r.keepOwed && s.owed && decide (s.call = .none) then some { s with call := .asked s.now, again := false } else none

def run (r : Rules) (s : State) : List Action → Option State
  | [] => some s
  | a :: rest => (step r s a).bind (fun next => run r next rest)

inductive Reachable (r : Rules) (allowed : Action → Prop) : State → Prop where
  | init : Reachable r allowed State.init
  | step {s s' : State} (a : Action) : allowed a → Reachable r allowed s → step r s a = some s' → Reachable r allowed s'

/-- データベースへの呼び出しが失敗せず、途中で切れない。 -/
def Healthy (a : Action) : Prop := a ≠ .fail ∧ a ≠ .cut

structure HealthyInv (s : State) : Prop where
  editedPast : s.edited ≤ s.now
  listedTrue : s.listed ≤ s.catalog
  /-- 編集はカタログに入ったか、これから動くデータベースが入れるか、もう一度呼ぶ印がある。 -/
  covered : s.edited ≤ s.catalog ∨ (∃ m, s.call = .asked m) ∨ (s.again = true ∧ ∃ m, s.call = .recorded m)
  recordedTrue : ∀ m, s.call = .recorded m → m ≤ s.catalog
  recordedNow : ∀ m, s.call = .recorded m → s.catalog = m

theorem healthy_step {r : Rules} {s s' : State} {a : Action} (h : HealthyInv s) (ha : Healthy a)
    (hs : step r s a = some s') : HealthyInv s' := by
  obtain ⟨h1, h2, h3, h4, h5⟩ := h
  cases a with
  | fail => exact absurd rfl ha.1
  | cut => exact absurd rfl ha.2
  | tick to =>
    simp only [step] at hs
    split at hs
    · simp only [Option.some.injEq] at hs; subst hs
      exact ⟨by simp only; omega, h2, h3, h4, h5⟩
    · cases hs
  | edit =>
    simp only [step] at hs
    split at hs
    · simp only [Option.some.injEq] at hs; subst hs
      refine ⟨Nat.le_refl _, h2, Or.inl ?_, h4, h5⟩
      simp only at *; omega
    · split at hs
      · simp only [Option.some.injEq] at hs; subst hs
        exact ⟨Nat.le_refl _, h2, Or.inr (Or.inl ⟨_, rfl⟩), by simp, by simp⟩
      · next hcall =>
        simp only [Option.some.injEq] at hs; subst hs
        refine ⟨Nat.le_refl _, h2, ?_, h4, h5⟩
        cases hc : s.call with
        | none => exact absurd hc (by simpa using hcall)
        | asked m => exact Or.inr (Or.inl ⟨m, by simp⟩)
        | recorded m => exact Or.inr (Or.inr ⟨rfl, m, by simp⟩)
  | record =>
    simp only [step] at hs
    split at hs
    · simp only [Option.some.injEq] at hs; subst hs
      refine ⟨h1, ?_, Or.inl ?_, ?_, ?_⟩
      · simp only; omega
      · simp only; omega
      · intro m hm; simp only [Call.recorded.injEq] at hm; simp only; omega
      · intro m hm; simp only [Call.recorded.injEq] at hm; exact hm
    · cases hs
  | answer =>
    simp only [step] at hs
    split at hs
    · next minute hcall =>
      have hm := h5 minute hcall
      split at hs
      · simp only [Option.some.injEq] at hs; subst hs
        exact ⟨h1, by simp only; omega, Or.inr (Or.inl ⟨_, rfl⟩), by simp, by simp⟩
      · next hno =>
        simp only [Option.some.injEq] at hs; subst hs
        refine ⟨h1, by simp only; omega, Or.inl ?_, by simp, by simp⟩
        simp only
        rcases h3 with h | ⟨m, h⟩ | ⟨hagain, m, h⟩
        · exact h
        · rw [hcall] at h; cases h
        · simp only [hagain, Bool.true_and, decide_eq_true_eq] at hno; omega
    · cases hs
  | alarm =>
    simp only [step] at hs
    split at hs
    · simp only [Option.some.injEq] at hs; subst hs
      exact ⟨h1, h2, Or.inr (Or.inl ⟨_, rfl⟩), by simp, by simp⟩
    · cases hs

/--
呼び出しが失敗しなければ、部屋が呼び終えた時、カタログの更新日時 (分) は受け付けたどの編集も含む。
`Model.lean` の `serverTouch` の仮定は、この条件のもとで、分の細かさで成り立つ。
-/
theorem server_time_covers_edits {r : Rules} {s : State} (h : Reachable r Healthy s) (idle : s.call = .none) :
    s.edited ≤ s.catalog := by
  have inv : HealthyInv s := by
    clear idle
    induction h with
    | init => exact ⟨Nat.le_refl _, Nat.le_refl _, Or.inl (Nat.le_refl _), by simp [State.init], by simp [State.init]⟩
    | step a ha _ hs ih => exact healthy_step ih ha hs
  rcases inv.covered with h | ⟨m, h⟩ | ⟨_, m, h⟩
  · exact h
  · rw [idle] at h; cases h
  · rw [idle] at h; cases h

/-- 失敗しても切れても成り立つこと: 示していない編集があるなら、部屋にその印がある。 -/
structure OwedInv (s : State) : Prop where
  past : s.edited ≤ s.now ∧ s.listed ≤ s.now ∧ s.catalog ≤ s.now
  covered : s.edited ≤ s.catalog ∨ s.owed = true
  listedTrue : s.listed ≤ s.catalog ∨ s.owed = true
  againOwed : s.again = true → s.owed = true
  asking : ∀ m, s.call = .asked m → m ≤ s.now ∧ s.owed = true
  /-- 答えが届くと印を消す。その時に最後の編集がもう入っているか、もう一度呼ぶ。 -/
  answered : ∀ m, s.call = .recorded m → m = s.catalog ∧ s.listed ≤ s.catalog ∧ (s.edited ≤ s.catalog ∨ s.again = true)

theorem owed_step {r : Rules} (hr : r.keepOwed = true) {s s' : State} {a : Action} (h : OwedInv s)
    (hs : step r s a = some s') : OwedInv s' := by
  obtain ⟨⟨h1, h2, h3⟩, h4, h5, h6, h7, h8⟩ := h
  cases a with
  | tick to =>
    simp only [step] at hs
    split at hs
    · simp only [Option.some.injEq] at hs; subst hs
      refine ⟨⟨by simp only; omega, by simp only; omega, by simp only; omega⟩, h4, h5, h6, ?_, h8⟩
      intro m hm; have := h7 m hm; exact ⟨by simp only; omega, this.2⟩
    · cases hs
  | edit =>
    simp only [step] at hs
    split at hs
    · simp only [Option.some.injEq] at hs; subst hs
      refine ⟨⟨Nat.le_refl _, h2, h3⟩, ?_, h5, h6, h7, ?_⟩
      · rcases h5 with h | h
        · exact Or.inl (by simp only at *; omega)
        · exact Or.inr h
      · intro m hm
        obtain ⟨e1, e2, _⟩ := h8 m hm
        exact ⟨e1, e2, Or.inl (by simp only at *; omega)⟩
    · split at hs
      · simp only [Option.some.injEq] at hs; subst hs
        refine ⟨⟨Nat.le_refl _, h2, h3⟩, Or.inr hr, Or.inr hr, by simp, ?_, by simp⟩
        intro m hm; simp only [Call.asked.injEq] at hm; exact ⟨by simp only; omega, hr⟩
      · simp only [Option.some.injEq] at hs; subst hs
        refine ⟨⟨Nat.le_refl _, h2, h3⟩, Or.inr hr, Or.inr hr, fun _ => hr, fun m hm => ⟨(h7 m hm).1, hr⟩, ?_⟩
        intro m hm
        obtain ⟨e1, e2, _⟩ := h8 m hm
        exact ⟨e1, e2, Or.inr rfl⟩
  | record =>
    simp only [step] at hs
    split at hs
    · simp only [Option.some.injEq] at hs; subst hs
      refine ⟨⟨h1, h2, by simp only; omega⟩, Or.inl (by simp only; omega), Or.inl (by simp only; omega), h6, by simp, ?_⟩
      intro m hm
      simp only [Call.recorded.injEq] at hm
      exact ⟨hm.symm, by simp only; omega, Or.inl (by simp only; omega)⟩
    · cases hs
  | answer =>
    simp only [step] at hs
    split at hs
    · next minute hcall =>
      obtain ⟨e1, e2, e3⟩ := h8 minute hcall
      split at hs
      · next hyes =>
        simp only [Bool.and_eq_true, decide_eq_true_eq] at hyes
        have howed := h6 hyes.1
        simp only [Option.some.injEq] at hs; subst hs
        refine ⟨⟨h1, by simp only; omega, h3⟩, h4, Or.inl (by simp only; omega), by simp, ?_, by simp⟩
        intro m hm; simp only [Call.asked.injEq] at hm; exact ⟨by simp only; omega, howed⟩
      · next hno =>
        have hedited : s.edited ≤ s.catalog := by
          rcases e3 with h | h
          · exact h
          · simp only [h, Bool.true_and, decide_eq_true_eq] at hno; omega
        simp only [Option.some.injEq] at hs; subst hs
        exact ⟨⟨h1, by simp only; omega, h3⟩, Or.inl hedited, Or.inl (by simp only; omega), by simp, by simp, by simp⟩
    · cases hs
  | fail =>
    -- 覚えている分は、いまより後にも、印の無いままカタログより後にもならない。
    have key : ∀ minute, (s.call = .asked minute ∨ s.call = .recorded minute) →
        minute ≤ s.now ∧ (max s.listed minute ≤ s.catalog ∨ s.owed = true) := by
      intro minute hm
      rcases hm with hm | hm
      · exact ⟨(h7 minute hm).1, Or.inr (h7 minute hm).2⟩
      · obtain ⟨e1, e2, _⟩ := h8 minute hm
        exact ⟨by omega, Or.inl (by omega)⟩
    have finish : ∀ minute, (s.call = .asked minute ∨ s.call = .recorded minute) →
        (if s.again && decide (minute < s.now) then some { s with listed := max s.listed minute, again := false, call := .asked s.now }
          else some { s with listed := max s.listed minute, again := false, call := .none }) = some s' → OwedInv s' := by
      intro minute hm hs
      obtain ⟨k1, k2⟩ := key minute hm
      split at hs
      · next hyes =>
        simp only [Bool.and_eq_true, decide_eq_true_eq] at hyes
        have howed := h6 hyes.1
        simp only [Option.some.injEq] at hs; subst hs
        refine ⟨⟨h1, by simp only; omega, h3⟩, h4, k2, by simp, ?_, by simp⟩
        intro m hm; simp only [Call.asked.injEq] at hm; exact ⟨by simp only; omega, howed⟩
      · simp only [Option.some.injEq] at hs; subst hs
        exact ⟨⟨h1, by simp only; omega, h3⟩, h4, k2, by simp, by simp, by simp⟩
    simp only [step] at hs
    split at hs
    · cases hs
    · next minute hcall => exact finish minute (Or.inl hcall) hs
    · next minute hcall => exact finish minute (Or.inr hcall) hs
  | cut =>
    simp only [step] at hs
    split at hs
    · cases hs
    · simp only [Option.some.injEq] at hs; subst hs
      exact ⟨⟨h1, h2, h3⟩, h4, h5, h6, by simp, by simp⟩
  | alarm =>
    simp only [step] at hs
    split at hs
    · next hyes =>
      simp only [hr, Bool.true_and, Bool.and_eq_true] at hyes
      simp only [Option.some.injEq] at hs; subst hs
      refine ⟨⟨h1, h2, h3⟩, h4, h5, by simp, ?_, by simp⟩
      intro m hm; simp only [Call.asked.injEq] at hm; exact ⟨by simp only; omega, hyes.1⟩
    · cases hs

/-- 頼む変更なら、呼び出しが何度失敗しても、途中で切れても、一覧に無い編集があることを部屋が覚えている。 -/
theorem owed_edit_remembered {r : Rules} (hr : r.keepOwed = true) {s : State} (h : Reachable r (fun _ => True) s) :
    s.edited ≤ s.catalog ∨ s.owed = true := by
  have inv : OwedInv s := by
    induction h with
    | init =>
      exact ⟨⟨Nat.le_refl _, Nat.le_refl _, Nat.le_refl _⟩, Or.inl (Nat.le_refl _), Or.inl (Nat.le_refl _),
        by simp [State.init], by simp [State.init], by simp [State.init]⟩
    | step a _ _ hs ih => exact owed_step hr ih hs
  exact inv.covered

/-- 印があれば、次のタイマーの呼び出しが届いた時に、カタログは最後の編集に追いつく。 -/
theorem alarm_catches_up {r : Rules} (hr : r.keepOwed = true) {s : State} (h : Reachable r (fun _ => True) s)
    (idle : s.call = .none) (owed : s.owed = true) :
    ∃ s', run r s [.alarm, .record] = some s' ∧ s'.edited ≤ s'.catalog := by
  have past : s.edited ≤ s.now := by
    clear idle owed
    induction h with
    | init => exact Nat.le_refl _
    | @step s₀ s₁ a _ _ hs ih =>
      cases a <;> simp only [step] at hs <;> repeat' (split at hs)
      all_goals first
        | (cases hs; done)
        | (simp only [Option.some.injEq] at hs; subst hs; simp only; omega)
  refine ⟨{ s with call := .recorded (max s.catalog s.now), again := false, catalog := max s.catalog s.now }, ?_, ?_⟩
  · simp [run, step, hr, owed, idle]
  · simp only; omega

/-- いまの共有サーバーでは、呼び終えた後にカタログを進めるのは、次の編集だけ。 -/
theorem idle_waits_for_edit {actions : List Action} {s s' : State} (idle : s.call = .none)
    (noEdit : ∀ a ∈ actions, a ≠ .edit) (hs : run Rules.now s actions = some s') :
    s'.catalog = s.catalog ∧ s'.edited = s.edited := by
  induction actions generalizing s with
  | nil => simp only [run, Option.some.injEq] at hs; subst hs; exact ⟨rfl, rfl⟩
  | cons a rest ih =>
    have hrest : ∀ b ∈ rest, b ≠ .edit := fun b hb => noEdit b (by simp [hb])
    cases a with
    | edit => exact absurd rfl (noEdit .edit (by simp))
    | tick to =>
      simp only [run, step] at hs
      split at hs
      · exact ih (s := { s with now := to }) idle hrest hs
      · cases hs
    | record => simp [run, step, idle] at hs
    | answer => simp [run, step, idle] at hs
    | fail => simp [run, step, idle] at hs
    | cut => simp [run, step, idle] at hs
    | alarm => simp [run, step, Rules.now] at hs

end SharedSync.ServerTime
