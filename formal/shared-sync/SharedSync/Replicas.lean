/-!
# 教材の中身が、端末とサーバーで同じになること

`Model.lean` は「どの編集がどこにあるか」だけを持つ。ここでは Yjs の文書の中身を、増えるだけの事実の集まりとして
持つ。事実は「この項目を書いた」か「この項目を消した」のどちらかで、Yjs の状態 (項目の並びと消した印の集まり) は
この 2 種類だけでできている。更新を当てることは、事実の集まりを合わせることと同じで、届く順番・重複・欠けは
結果を変えない。

* 端末の書き込み (`write`) は、自分の写しと送信待ちの両方に入る。
* サーバー (`accept`) は、受け付けた更新に加えて、書式の掃除で出した事実 (`cleanup`) も持つ。サーバーは掃除の分も
  端末へ配り、取り寄せの答えにも入れる。
* 端末は、流れてきた更新 (`push`) と取り寄せの答え (`sync`) を自分の写しに合わせる。流れてくる更新は、いくつ欠けても、
  どの順番でも、何度届いてもよい。
* `clean` は、端末の Yjs が受け取った後に自分だけで行う書式の掃除。送信待ちに入らない。`Rules.privateCleanup` が
  `true` のときだけ起きる。`patches/yjs@13.6.33.patch` の前のアプリがこれで、`Bugs.lean` がずれを示す。

本物の `SharedDocument` がこのとおりに動くことは、`Export.lean` の表 (`replicas.json`) と
`apps/desktop/src/features/collaboration/model/device-convergence.test.ts` が確かめる。
-/

namespace SharedSync.Replicas

/-- 端末 1 台。`has` は写しが持つ事実、`outbox` は送信待ちの更新 (更新は事実の集まり)。 -/
structure Device where
  has : List Nat
  outbox : List (List Nat)
  deriving DecidableEq, Repr

structure World where
  server : List Nat
  devices : Nat → Device

/-- 共有を始めたときの状態。サーバーと端末は同じ事実から始まる。 -/
def World.init : World := ⟨[], fun _ => ⟨[], []⟩⟩

def World.set (w : World) (d : Nat) (s : Device) : World :=
  { w with devices := fun e => if e = d then s else w.devices e }

structure Rules where
  /-- 端末の Yjs が、ほかの人の更新を当てた後に、書式を自分だけで掃除する。 -/
  privateCleanup : Bool

/-- `patches/yjs@13.6.33.patch` の前。 -/
def Rules.before : Rules := ⟨true⟩
/-- いまのアプリ。 -/
def Rules.fixed : Rules := ⟨false⟩

inductive Action where
  | write (d : Nat) (update : List Nat)
  /-- 送信待ちの `index` 番目を受け付ける。返事は `ack` まで届いていない (送り直しは同じ更新をもう一度受け付ける)。 -/
  | accept (d index : Nat) (cleanup : List Nat)
  | ack (d index : Nat)
  | push (d : Nat) (part : List Nat)
  | sync (d : Nat)
  | clean (d : Nat) (removed : List Nat)
  deriving Repr

def step (r : Rules) (w : World) : Action → Option World
  | .write d update =>
    let s := w.devices d
    some (w.set d ⟨s.has ++ update, s.outbox ++ [update]⟩)
  | .accept d index cleanup =>
    match (w.devices d).outbox[index]? with
    | none => none
    | some update => some { w with server := w.server ++ update ++ cleanup }
  | .ack d index =>
    let s := w.devices d
    match s.outbox[index]? with
    | none => none
    | some update =>
      if update.all (fun f => decide (f ∈ w.server)) then some (w.set d { s with outbox := s.outbox.eraseIdx index }) else none
  | .push d part =>
    let s := w.devices d
    if part.all (fun f => decide (f ∈ w.server)) then some (w.set d { s with has := s.has ++ part }) else none
  | .sync d =>
    let s := w.devices d
    some (w.set d { s with has := s.has ++ w.server })
  | .clean d removed =>
    let s := w.devices d
    if r.privateCleanup then some (w.set d { s with has := s.has ++ removed }) else none

def run (r : Rules) (w : World) : List Action → Option World
  | [] => some w
  | a :: rest => (step r w a).bind (fun next => run r next rest)

inductive Reachable (r : Rules) : World → Prop where
  | init : Reachable r World.init
  | step {w w' : World} (a : Action) : Reachable r w → step r w a = some w' → Reachable r w'

/-- 端末が持つ事実は、サーバーにあるか、これから送る更新に入っている。 -/
def Inv (w : World) : Prop :=
  ∀ d, ∀ f ∈ (w.devices d).has, f ∈ w.server ∨ ∃ update ∈ (w.devices d).outbox, f ∈ update

@[simp] theorem set_server (w : World) (d : Nat) (s : Device) : (w.set d s).server = w.server := rfl
@[simp] theorem set_devices (w : World) (d : Nat) (s : Device) (e : Nat) :
    (w.set d s).devices e = if e = d then s else w.devices e := rfl

/-- 消した更新以外は、送信待ちに残る。 -/
theorem mem_eraseIdx_or {α : Type} {l : List α} {i : Nat} {x y : α} (hx : x ∈ l) (hy : l[i]? = some y) :
    x ∈ l.eraseIdx i ∨ x = y := by
  induction l generalizing i with
  | nil => cases hx
  | cons a rest ih =>
    cases i with
    | zero =>
      simp only [List.getElem?_cons_zero, Option.some.injEq] at hy
      rcases List.mem_cons.mp hx with h | h
      · exact Or.inr (h.trans hy)
      · exact Or.inl (by simpa using h)
    | succ i =>
      simp only [List.getElem?_cons_succ] at hy
      rcases List.mem_cons.mp hx with h | h
      · exact Or.inl (by simp [h])
      · rcases ih h hy with h' | h'
        · exact Or.inl (by simp [h'])
        · exact Or.inr h'

theorem inv_step {r : Rules} (hr : r.privateCleanup = false) {w w' : World} {a : Action}
    (h : Inv w) (hs : step r w a = some w') : Inv w' := by
  intro e f hf
  cases a with
  | write d update =>
    simp only [step, Option.some.injEq] at hs
    subst hs
    simp only [set_devices, set_server] at hf ⊢
    split at hf
    · next heq =>
      simp only [heq, ite_true]
      rcases List.mem_append.mp hf with hf | hf
      · rcases h d f hf with h' | ⟨u, hu, hfu⟩
        · exact Or.inl h'
        · exact Or.inr ⟨u, List.mem_append_left _ hu, hfu⟩
      · exact Or.inr ⟨update, by simp, hf⟩
    · next hne => simpa only [ite_eq_right hne] using h e f hf
  | accept d index cleanup =>
    simp only [step] at hs
    split at hs
    · cases hs
    · simp only [Option.some.injEq] at hs
      subst hs
      rcases h e f hf with h' | h'
      · exact Or.inl (by simp [h'])
      · exact Or.inr h'
  | ack d index =>
    simp only [step] at hs
    split at hs
    · cases hs
    · next update hu =>
      split at hs
      · next hall =>
        simp only [Option.some.injEq] at hs
        subst hs
        simp only [set_devices, set_server] at hf ⊢
        split at hf
        · next heq =>
          simp only [heq, ite_true]
          rcases h d f hf with h' | ⟨u, hmem, hfu⟩
          · exact Or.inl h'
          · rcases mem_eraseIdx_or hmem hu with h' | h'
            · exact Or.inr ⟨u, h', hfu⟩
            · subst h'
              exact Or.inl (by simpa using List.all_eq_true.mp hall f hfu)
        · next hne => simpa only [ite_eq_right hne] using h e f hf
      · cases hs
  | push d part =>
    simp only [step] at hs
    split at hs
    · next hall =>
      simp only [Option.some.injEq] at hs
      subst hs
      simp only [set_devices, set_server] at hf ⊢
      split at hf
      · next heq =>
        simp only [heq, ite_true]
        rcases List.mem_append.mp hf with hf | hf
        · exact h d f hf
        · exact Or.inl (by simpa using List.all_eq_true.mp hall f hf)
      · next hne => simpa only [ite_eq_right hne] using h e f hf
    · cases hs
  | sync d =>
    simp only [step, Option.some.injEq] at hs
    subst hs
    simp only [set_devices, set_server] at hf ⊢
    split at hf
    · next heq =>
      simp only [heq, ite_true]
      rcases List.mem_append.mp hf with hf | hf
      · exact h d f hf
      · exact Or.inl hf
    · next hne => simpa only [ite_eq_right hne] using h e f hf
  | clean d removed => simp [step, hr] at hs

/-- 端末が自分だけの変更をしないなら、端末が持つ事実はいつも、サーバーにあるか送信待ちにある。 -/
theorem reachable_inv {r : Rules} (hr : r.privateCleanup = false) {w : World} (h : Reachable r w) : Inv w := by
  induction h with
  | init => intro d f hf; cases hf
  | step a _ hs ih => exact inv_step hr ih hs

/-- 送信待ちが空の端末は、サーバーに無いものを 1 つも持っていない。 -/
theorem idle_device_owes_nothing {r : Rules} (hr : r.privateCleanup = false) {w : World} (h : Reachable r w)
    {d : Nat} (idle : (w.devices d).outbox = []) : ∀ f ∈ (w.devices d).has, f ∈ w.server := by
  intro f hf
  rcases reachable_inv hr h d f hf with h' | ⟨u, hu, _⟩
  · exact h'
  · rw [idle] at hu; cases hu

/--
送信待ちが空の端末が取り寄せると、端末とサーバーは同じ事実を持つ。それまでに流れてきた更新がいくつ失われても、
順番が入れ替わっても、重複しても、送り直しが何度あっても。
-/
theorem idle_sync_agrees {r : Rules} (hr : r.privateCleanup = false) {w w' : World} (h : Reachable r w)
    {d : Nat} (idle : (w.devices d).outbox = []) (hs : step r w (.sync d) = some w') :
    ∀ f, f ∈ (w'.devices d).has ↔ f ∈ w'.server := by
  have owes := idle_device_owes_nothing hr h idle
  simp only [step, Option.some.injEq] at hs
  subst hs
  intro f
  simp only [set_devices, ite_true, set_server, List.mem_append]
  exact ⟨fun hf => hf.elim (owes f) id, Or.inr⟩

/-- 文書を読むコード。同じ事実なら、届いた順番によらず同じ文書になる (Yjs の収束)。 -/
structure Reader (Document : Type) where
  read : List Nat → Document
  order_free : ∀ a b, (∀ f, f ∈ a ↔ f ∈ b) → read a = read b

/--
送信待ちが空の端末は、取り寄せた後、サーバーと同じ文書を見せる。サーバーに何も無い間に取り寄せた 2 台は、
互いにも同じ文書を見せる。どちらも同じコードで読むこと (`Contract.lean`) が前提。
-/
theorem idle_devices_agree {Document : Type} (reader : Reader Document) {r : Rules} (hr : r.privateCleanup = false)
    {w w₁ w₂ : World} (h : Reachable r w) {d e : Nat}
    (idleD : (w.devices d).outbox = []) (idleE : (w.devices e).outbox = [])
    (hd : step r w (.sync d) = some w₁) (he : step r w₁ (.sync e) = some w₂) :
    reader.read (w₂.devices d).has = reader.read w₂.server ∧
    reader.read (w₂.devices e).has = reader.read w₂.server := by
  have reached : Reachable r w₁ := .step _ h hd
  have agreesD := idle_sync_agrees hr h idleD hd
  have idleE' : (w₁.devices e).outbox = [] := by
    simp only [step, Option.some.injEq] at hd
    subst hd
    by_cases heq : e = d
    · subst heq; simpa using idleE
    · simpa [heq] using idleE
  have agreesE := idle_sync_agrees hr reached idleE' he
  refine ⟨reader.order_free _ _ ?_, reader.order_free _ _ agreesE⟩
  intro f
  by_cases heq : d = e
  · subst heq; exact agreesE f
  · have hserver : w₂.server = w₁.server := by
      simp only [step, Option.some.injEq] at he
      subst he; rfl
    have hdev : (w₂.devices d) = w₁.devices d := by
      simp only [step, Option.some.injEq] at he
      subst he; simp [heq]
    rw [hserver, hdev]; exact agreesD f

/-- サーバーの事実は減らない。送り直しは結果を変えない。 -/
theorem server_grows {r : Rules} {w w' : World} {a : Action} (hs : step r w a = some w') :
    ∀ f ∈ w.server, f ∈ w'.server := by
  intro f hf
  cases a with
  | accept d index cleanup =>
    simp only [step] at hs
    split at hs
    · cases hs
    · simp only [Option.some.injEq] at hs; subst hs; simp [hf]
  | write d update => simp only [step, Option.some.injEq] at hs; subst hs; exact hf
  | sync d => simp only [step, Option.some.injEq] at hs; subst hs; exact hf
  | ack d index =>
    simp only [step] at hs
    split at hs
    · cases hs
    · split at hs
      · simp only [Option.some.injEq] at hs; subst hs; exact hf
      · cases hs
  | push d part =>
    simp only [step] at hs
    split at hs
    · simp only [Option.some.injEq] at hs; subst hs; exact hf
    · cases hs
  | clean d removed =>
    simp only [step] at hs
    split at hs
    · simp only [Option.some.injEq] at hs; subst hs; exact hf
    · cases hs

/-- 送信待ちに残っていれば、受け付けて外し、取り寄せるところまで必ず進める。 -/
theorem can_settle (r : Rules) (w : World) (d : Nat) :
    ∃ actions w', run r w actions = some w' ∧ (w'.devices d).outbox = [] ∧ (∀ f ∈ w'.server, f ∈ (w'.devices d).has) := by
  generalize hq : (w.devices d).outbox = queue
  induction queue generalizing w with
  | nil =>
    refine ⟨[.sync d], w.set d { w.devices d with has := (w.devices d).has ++ w.server }, rfl, ?_, ?_⟩
    · simpa using hq
    · intro f hf; simp only [set_server] at hf; simp [hf]
  | cons update rest ih =>
    let accepted : World := { w with server := w.server ++ update ++ [] }
    let acked : World := accepted.set d { w.devices d with outbox := rest }
    have hacked : (acked.devices d).outbox = rest := by simp [acked]
    obtain ⟨actions, w', hrun, hidle, hall⟩ := ih acked hacked
    refine ⟨.accept d 0 [] :: .ack d 0 :: actions, w', ?_, hidle, hall⟩
    have h1 : step r w (.accept d 0 []) = some accepted := by simp [step, hq, accepted]
    have h2 : step r accepted (.ack d 0) = some acked := by
      have : (accepted.devices d).outbox = update :: rest := hq
      simp only [step, this, List.getElem?_cons_zero, List.eraseIdx_cons_zero]
      rw [ite_eq_left (by simp only [accepted, List.all_eq_true]; intro x hx; simp [hx])]
    simp only [run, h1, h2, Option.bind_some, hrun]

/-! ## 端末だけの変更は直らない -/

/-- `f` は端末 `d` だけにあり、サーバーにも、どの端末の送信待ちにも無い。 -/
def Orphan (w : World) (d f : Nat) : Prop :=
  f ∈ (w.devices d).has ∧ f ∉ w.server ∧ ∀ e, ∀ update ∈ (w.devices e).outbox, f ∉ update

/-- `f` を新しく書かない行動。 -/
def Action.leaves (f : Nat) : Action → Prop
  | .write _ update => f ∉ update
  | .accept _ _ cleanup => f ∉ cleanup
  | _ => True

/-- 流す・取り寄せる・送る・送り直す・外すのどれも、端末だけにある変更をサーバーへ届けない。 -/
theorem orphan_step {r : Rules} {w w' : World} {a : Action} {d f : Nat} (h : Orphan w d f) (ha : a.leaves f)
    (hs : step r w a = some w') : Orphan w' d f := by
  obtain ⟨hhas, hserver, hout⟩ := h
  cases a with
  | write e update =>
    simp only [step, Option.some.injEq] at hs; subst hs
    refine ⟨?_, hserver, ?_⟩
    · simp only [set_devices]; split
      · next heq => subst heq; exact List.mem_append_left _ hhas
      · exact hhas
    · intro e' u hu
      simp only [set_devices] at hu
      split at hu
      · rcases List.mem_append.mp hu with hu | hu
        · exact hout e u hu
        · simp only [List.mem_singleton] at hu; subst hu; exact ha
      · exact hout e' u hu
  | accept e index cleanup =>
    simp only [step] at hs
    split at hs
    · cases hs
    · next update hu =>
      simp only [Option.some.injEq] at hs; subst hs
      refine ⟨hhas, ?_, hout⟩
      simp only [List.mem_append, not_or]
      exact ⟨⟨hserver, hout e update (List.mem_of_getElem? hu)⟩, ha⟩
  | ack e index =>
    simp only [step] at hs
    split at hs
    · cases hs
    · split at hs
      · simp only [Option.some.injEq] at hs; subst hs
        refine ⟨?_, hserver, ?_⟩
        · simp only [set_devices]; split
          · next heq => subst heq; exact hhas
          · exact hhas
        · intro e' u hu
          simp only [set_devices] at hu
          split at hu
          · exact hout e u (List.mem_of_mem_eraseIdx hu)
          · exact hout e' u hu
      · cases hs
  | push e part =>
    simp only [step] at hs
    split at hs
    · simp only [Option.some.injEq] at hs; subst hs
      refine ⟨?_, hserver, ?_⟩
      · simp only [set_devices]; split
        · next heq => subst heq; exact List.mem_append_left _ hhas
        · exact hhas
      · intro e' u hu
        simp only [set_devices] at hu
        split at hu
        · exact hout e u hu
        · exact hout e' u hu
    · cases hs
  | sync e =>
    simp only [step, Option.some.injEq] at hs; subst hs
    refine ⟨?_, hserver, ?_⟩
    · simp only [set_devices]; split
      · next heq => subst heq; exact List.mem_append_left _ hhas
      · exact hhas
    · intro e' u hu
      simp only [set_devices] at hu
      split at hu
      · exact hout e u hu
      · exact hout e' u hu
  | clean e removed =>
    simp only [step] at hs
    split at hs
    · simp only [Option.some.injEq] at hs; subst hs
      refine ⟨?_, hserver, ?_⟩
      · simp only [set_devices]; split
        · next heq => subst heq; exact List.mem_append_left _ hhas
        · exact hhas
      · intro e' u hu
        simp only [set_devices] at hu
        split at hu
        · exact hout e u hu
        · exact hout e' u hu
    · cases hs

/-- 端末だけにある変更は、だれかが同じものを書かない限り、その後にどれだけ同期してもサーバーに届かない。 -/
theorem orphan_forever {r : Rules} {actions : List Action} {w w' : World} {d f : Nat} (h : Orphan w d f)
    (ha : ∀ a ∈ actions, a.leaves f) (hs : run r w actions = some w') : Orphan w' d f := by
  induction actions generalizing w with
  | nil => simp only [run, Option.some.injEq] at hs; subst hs; exact h
  | cons a rest ih =>
    simp only [run] at hs
    cases hstep : step r w a with
    | none => rw [hstep] at hs; cases hs
    | some next =>
      rw [hstep] at hs
      exact ih (orphan_step h (ha a (by simp)) hstep) (fun b hb => ha b (by simp [hb])) hs

end SharedSync.Replicas
