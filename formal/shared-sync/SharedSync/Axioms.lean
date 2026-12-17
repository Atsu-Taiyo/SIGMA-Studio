import SharedSync.Theorems
import SharedSync.Bugs
import SharedSync.Progress

/-!
# 証明に穴が無いこと

定理ごとに、証明が頼る公理を固定する。`sorry` (証明を飛ばす) や `native_decide` (コンパイラを信じる)、
自分で足した公理を使うと、ここに出る公理が増え、`lake build` が失敗する。
頼ってよいのは Lean の標準の 3 つ (`propext`・`Classical.choice`・`Quot.sound`) だけ。
-/

namespace SharedSync

/-- info: 'SharedSync.reachable_inv' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms reachable_inv

/-- info: 'SharedSync.no_lost_edit' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms no_lost_edit

/-- info: 'SharedSync.own_edit_listed' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms own_edit_listed

/-- info: 'SharedSync.push_listed' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms push_listed

/-- info: 'SharedSync.poll_listed' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms poll_listed

/-- info: 'SharedSync.sync_converges' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in #print axioms sync_converges

/-- info: 'SharedSync.outbox_progress' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms outbox_progress

/-- info: 'SharedSync.accept_twice' depends on axioms: [propext] -/
#guard_msgs in #print axioms accept_twice

/-- info: 'SharedSync.before_misses_own_edit' depends on axioms: [propext] -/
#guard_msgs in #print axioms before_misses_own_edit

/-- info: 'SharedSync.deviceOnly_lists_own_edit' depends on axioms: [propext] -/
#guard_msgs in #print axioms deviceOnly_lists_own_edit

/-- info: 'SharedSync.deviceOnly_misses_peer_edit' depends on axioms: [propext] -/
#guard_msgs in #print axioms deviceOnly_misses_peer_edit

/-- info: 'SharedSync.fixed_lists_peer_edit' depends on axioms: [propext] -/
#guard_msgs in #print axioms fixed_lists_peer_edit

/-- info: 'SharedSync.ack_needs_accept' depends on axioms: [propext] -/
#guard_msgs in #print axioms ack_needs_accept

/-- info: 'SharedSync.reachable_unique' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms reachable_unique

/-- info: 'SharedSync.no_duplicate_edit' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms no_duplicate_edit

/-- info: 'SharedSync.listed_step_mono' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms listed_step_mono

/-- info: 'SharedSync.listed_never_back' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms listed_never_back

/-- info: 'SharedSync.restart_keeps' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms restart_keeps

/-- info: 'SharedSync.eventually_everywhere' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms eventually_everywhere

/-- info: 'SharedSync.restart_keeps_minute_only' depends on axioms: [propext] -/
#guard_msgs in #print axioms restart_keeps_minute_only

end SharedSync
