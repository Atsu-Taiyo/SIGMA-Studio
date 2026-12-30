import SharedSync.Theorems
import SharedSync.Fields
import SharedSync.ServerTime
import SharedSync.Contract

/-!
# 変更前の振る舞いでは崩れること

`Rules.before` (変更前) と `Rules.deviceOnly` (このリポジトリの変更だけ) について、具体的な
行動の列で一覧の更新日時が編集に追いつかないことを、カーネルの計算で確かめる (`decide`)。

後半は、端末とサーバーがずれる道筋。教材の中身 (`Replicas`)、古い版が知らない項目 (`Fields`)、サーバーが進める
更新日時 (`ServerTime`)、契約の一覧の外にあるコード (`Contract`)。
-/

namespace SharedSync

/-- 端末 `d` の一覧の更新日時が、`d` 自身の編集をすべて (一覧が見せる分で) 含むか。 -/
def ownEditsListed (w : World) (d : Nat) : Bool :=
  (w.devices d).journal.all (fun op => op.author != d || decide (minuteOf op.typedAt ≤ minuteOf (w.devices d).listed))

/-- 端末 `d` の一覧の更新日時が、サーバーが受け付けたすべての編集に `throttle` 以内で追いつくか。 -/
def acceptedEditsListed (r : Rules) (w : World) (d : Nat) : Bool :=
  w.log.all (fun a => decide (a.acceptedAt ≤ (w.devices d).listed + r.throttle))

/-- 2 分 (120000 ms) に端末 0 が打つ。 -/
def editAlone : List Action := [.tick 120000, .edit 0]

/-- 変更前: 自分で編集しても、自分の一覧の更新日時は動かない (オーナーの報告)。 -/
theorem before_misses_own_edit :
    (run Rules.before World.init editAlone).map (fun w => ownEditsListed w 0) = some false := by decide

/-- 変更後: 同じ列で、自分の編集は一覧の更新日時に入る。 -/
theorem deviceOnly_lists_own_edit :
    (run Rules.deviceOnly World.init editAlone).map (fun w => ownEditsListed w 0) = some true := by decide

/--
時刻 5 に端末 0 が打って送り、端末 1 は教材を開かないまま時刻 10 にカタログを読み、取り寄せる。
-/
def editElsewhere : List Action :=
  [.tick 5, .edit 0, .accept 0 0, .ack 0 0, .tick 10, .poll 1, .sync 1]

/-- 端末の変更だけでは、開いていない端末の一覧は相手の編集に追いつかない (サーバーの変更が要る)。 -/
theorem deviceOnly_misses_peer_edit :
    (run Rules.deviceOnly World.init editElsewhere).map (fun w => acceptedEditsListed Rules.deviceOnly w 1) = some false := by
  decide

/-- サーバーがカタログを進めれば、同じ列で追いつく。 -/
theorem fixed_lists_peer_edit :
    (run Rules.fixed World.init editElsewhere).map (fun w => acceptedEditsListed Rules.fixed w 1) = some true := by
  decide

/--
1 分 (60000 ms) と 10 ms 後に端末 0 が打ち、再起動する。保存は分が変わるときだけなので、再起動すると
メモリの時刻 (60010) は保存してあった時刻 (60000) に戻る。ミリ秒では戻るが、一覧が見せる分は変わらない。
-/
def editRestart : List Action := [.tick 60000, .edit 0, .tick 60010, .edit 0, .restart 0]

theorem restart_keeps_minute_only :
    (run Rules.deviceOnly World.init (editRestart.take 4)).map (fun w => (w.devices 0).listed) = some 60010 ∧
    (run Rules.deviceOnly World.init editRestart).map (fun w => (w.devices 0).listed) = some 60000 ∧
    (run Rules.deviceOnly World.init editRestart).map (fun w => ownEditsListed w 0) = some true := by decide

/-- 模型が許さない動き: 受け付けられていない編集を送信待ちから外すことはできない。 -/
theorem ack_needs_accept :
    (run Rules.fixed World.init [.tick 5, .edit 0, .ack 0 0]).isNone = true := by decide

/-! ## 端末だけで行う書式の掃除 (`patches/yjs@13.6.33.patch` で止めた) -/

namespace Replicas

/--
端末 1 が、端末 0 の書き込み (事実 0) を受け取った後、自分だけで書式の印を 1 つ消す (事実 7)。送信待ちは空なのに、
取り寄せても事実 7 はサーバーに無い。
-/
def cleanedAlone : List Action :=
  [.write 0 [0], .accept 0 0 [], .ack 0 0, .push 1 [0], .clean 1 [7], .sync 0, .sync 1]

theorem private_cleanup_drifts :
    (run Rules.before World.init cleanedAlone).map (fun w => ((w.devices 1).outbox, (w.devices 1).has.contains 7, w.server.contains 7, (w.devices 0).has.contains 7))
      = some ([], true, false, false) := by decide

/-- そのずれは直らない: だれも同じ印を消さない限り、その後にどれだけ送っても、流しても、取り寄せても残る。 -/
theorem private_cleanup_never_heals {actions : List Action} {w w' : World}
    (hw : run Rules.before World.init cleanedAlone = some w) (ha : ∀ a ∈ actions, a.leaves 7)
    (hs : run Rules.before w actions = some w') : 7 ∈ (w'.devices 1).has ∧ 7 ∉ w'.server := by
  have orphan : Orphan w 1 7 := by
    change some _ = some w at hw
    cases hw
    refine ⟨by decide, by decide, ?_⟩
    intro e u hu
    exact absurd hu (by
      by_cases h1 : e = 1
      · subst h1; exact List.not_mem_nil
      · by_cases h0 : e = 0
        · subst h0; exact List.not_mem_nil
        · simp [World.set, World.init, h0, h1])
  have := orphan_forever orphan ha hs
  exact ⟨this.1, this.2.1⟩

/-- いまのアプリでは、この動きは起きない。 -/
theorem fixed_never_cleans_alone (w : World) (d : Nat) (removed : List Nat) : step Rules.fixed w (.clean d removed) = none := rfl

end Replicas

/-! ## 項目を知らない版の書き込み -/

namespace Fields

/-- 枠の設定の名前。 -/
def frame : Nat := 0
def paddingPx : Nat := 1
def marginPx : Nat := 2

/-- 共有の教材の枠。余白 (`marginPx`) は後から足した項目。 -/
def shared : Fields := .cons frame (.node (.cons paddingPx (.leaf 8) (.cons marginPx (.leaf 12) .nil))) .nil
/-- 余白を知らない版が読んだ枠と、内側の間隔だけを変えた枠。 -/
def oldRead : Fields := .cons frame (.node (.cons paddingPx (.leaf 8) .nil)) .nil
def oldWritten : Fields := .cons frame (.node (.cons paddingPx (.leaf 16) .nil)) .nil

/-- 違いだけを入れるので、古い版が書いても余白は残る。 -/
theorem patch_keeps_margin :
    (at_ [frame, marginPx] (.node (patch shared oldRead oldWritten))).map shape = some (some 12) ∧
    (at_ [frame, paddingPx] (.node (patch shared oldRead oldWritten))).map shape = some (some 16) := by decide

/-- 教材を丸ごと置き換える保存では、古い版が書くと余白が消える (iPad 版の手元の保存で起きた)。 -/
theorem whole_save_loses_margin : (at_ [frame, marginPx] (.node oldWritten)).isNone = true := by decide

/-- 中の項目ごとに入れず、値を丸ごと置き換える所 (`x`・`y` を持つ ID の無い値など) では、知らない項目が消える。 -/
def replaceValue (t a : Fields) (k : Nat) : Fields :=
  match a.get k with
  | some v => .cons k v (Fields.unnamed .nil (.cons k v .nil) t)
  | none => t

theorem whole_value_loses_unseen :
    (at_ [frame, marginPx] (.node shared)).isSome = true ∧
    (at_ [frame, marginPx] (.node (replaceValue shared oldWritten frame))).isNone = true := by decide

end Fields

/-! ## サーバーが進めそこねた更新日時 (共有サーバーに頼む変更) -/

namespace ServerTime

/-- 1 分に受け付けた最後の編集で、データベースの呼び出しが失敗する。 -/
def lastCallFails : List Action := [.tick 1, .edit, .fail]
/-- 呼び出しの途中で、部屋の処理が切れる。 -/
def lastCallCut : List Action := [.tick 1, .edit, .cut]

theorem last_edit_time_lost :
    (run Rules.now State.init lastCallFails).map (fun s => (s.call, s.edited, s.catalog)) = some (.none, 1, 0) ∧
    (run Rules.now State.init lastCallCut).map (fun s => (s.call, s.edited, s.catalog)) = some (.none, 1, 0) := by decide

/-- 次の編集が無い限り、どれだけ待っても、閉じている端末の一覧にその編集は出ない。 -/
theorem lost_time_waits_for_edit {actions : List Action} {s s' : State}
    (hs : run Rules.now State.init lastCallFails = some s) (noEdit : ∀ a ∈ actions, a ≠ .edit)
    (h : run Rules.now s actions = some s') : s'.catalog = 0 ∧ s'.edited = 1 := by
  have e : s = ⟨1, 1, 0, 1, .none, false, false⟩ := by
    have : run Rules.now State.init lastCallFails = some ⟨1, 1, 0, 1, .none, false, false⟩ := by decide
    rw [this] at hs; exact (Option.some.inj hs).symm
  subst e
  exact idle_waits_for_edit rfl noEdit h

/-- 印を残してタイマーで呼び直せば、同じ失敗の後にも追いつく。 -/
theorem owed_time_catches_up :
    (run Rules.asked State.init (lastCallFails ++ [.alarm, .record, .answer])).map (fun s => (s.owed, s.edited, s.catalog)) = some (false, 1, 1) := by decide

end ServerTime

/-! ## 契約の一覧に無いファイル (`server-contract.test.ts` で固定した) -/

namespace Contract

/-- 0 が 1 を読み込み、1 は名前を渡すだけで、端末では 2、サーバーの写しでは 3 へ渡す。 -/
def device : Program := fun f => if f = 0 then ⟨10, [1]⟩ else if f = 1 then ⟨11, [2]⟩ else ⟨20 + f, []⟩
def server : Program := fun f => if f = 0 then ⟨10, [1]⟩ else if f = 1 then ⟨11, [3]⟩ else ⟨20 + f, []⟩

/-- 契約 (0・2・3) の指紋はすべて一致するのに、実行されるコードが違う。 -/
theorem barrel_outside_contract_drifts :
    (∀ f ∈ [0, 2, 3], device f = server f) ∧ code device 3 0 ≠ code server 3 0 := by decide

end Contract

end SharedSync
