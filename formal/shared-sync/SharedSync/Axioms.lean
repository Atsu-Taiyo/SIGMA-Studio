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

/-- info: 'SharedSync.Replicas.reachable_inv' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Replicas.reachable_inv

/-- info: 'SharedSync.Replicas.idle_device_owes_nothing' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Replicas.idle_device_owes_nothing

/-- info: 'SharedSync.Replicas.idle_sync_agrees' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Replicas.idle_sync_agrees

/-- info: 'SharedSync.Replicas.idle_devices_agree' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Replicas.idle_devices_agree

/-- info: 'SharedSync.Replicas.server_grows' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Replicas.server_grows

/-- info: 'SharedSync.Replicas.can_settle' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Replicas.can_settle

/-- info: 'SharedSync.Replicas.orphan_forever' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Replicas.orphan_forever

/-- info: 'SharedSync.Replicas.private_cleanup_drifts' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Replicas.private_cleanup_drifts

/-- info: 'SharedSync.Replicas.private_cleanup_never_heals' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Replicas.private_cleanup_never_heals

/-- info: 'SharedSync.Replicas.fixed_never_cleans_alone' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Replicas.fixed_never_cleans_alone

/-- info: 'SharedSync.Fields.unseen_survives' depends on axioms: [propext, Classical.choice] -/
#guard_msgs in #print axioms Fields.unseen_survives

/-- info: 'SharedSync.Fields.removed_goes' depends on axioms: [propext, Classical.choice] -/
#guard_msgs in #print axioms Fields.removed_goes

/-- info: 'SharedSync.Fields.own_write_reads_back' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Fields.own_write_reads_back

/-- info: 'SharedSync.Fields.patch_keeps_margin' depends on axioms: [propext, Classical.choice] -/
#guard_msgs in #print axioms Fields.patch_keeps_margin

/-- info: 'SharedSync.Fields.whole_save_loses_margin' does not depend on any axioms -/
#guard_msgs in #print axioms Fields.whole_save_loses_margin

/-- info: 'SharedSync.Fields.whole_value_loses_unseen' does not depend on any axioms -/
#guard_msgs in #print axioms Fields.whole_value_loses_unseen

/-- info: 'SharedSync.ServerTime.server_time_covers_edits' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms ServerTime.server_time_covers_edits

/-- info: 'SharedSync.ServerTime.owed_edit_remembered' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms ServerTime.owed_edit_remembered

/-- info: 'SharedSync.ServerTime.alarm_catches_up' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms ServerTime.alarm_catches_up

/-- info: 'SharedSync.ServerTime.last_edit_time_lost' depends on axioms: [propext, Classical.choice] -/
#guard_msgs in #print axioms ServerTime.last_edit_time_lost

/-- info: 'SharedSync.ServerTime.lost_time_waits_for_edit' depends on axioms: [propext, Classical.choice] -/
#guard_msgs in #print axioms ServerTime.lost_time_waits_for_edit

/-- info: 'SharedSync.ServerTime.owed_time_catches_up' depends on axioms: [propext, Classical.choice] -/
#guard_msgs in #print axioms ServerTime.owed_time_catches_up

/-- info: 'SharedSync.Contract.matching_contract_same_code' depends on axioms: [propext] -/
#guard_msgs in #print axioms Contract.matching_contract_same_code

/-- info: 'SharedSync.Contract.idle_device_shows_server_document' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Contract.idle_device_shows_server_document

/-- info: 'SharedSync.Contract.barrel_outside_contract_drifts' does not depend on any axioms -/
#guard_msgs in #print axioms Contract.barrel_outside_contract_drifts

end SharedSync
