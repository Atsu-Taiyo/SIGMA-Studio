import SharedSync.Theorems

/-!
# 変更前の振る舞いでは崩れること

`Rules.before` (変更前) と `Rules.deviceOnly` (このリポジトリの変更だけ) について、具体的な
行動の列で一覧の更新日時が編集に追いつかないことを、カーネルの計算で確かめる (`decide`)。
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

end SharedSync
