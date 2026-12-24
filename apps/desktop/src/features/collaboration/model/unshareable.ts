import { ipcFailureReason } from "@/lib/ipc-failure-reason";

/** Why a material is not shared as it is. Neither a plan nor another try helps here, so the dialog says this instead of its start. */
export type UnshareableReason = "linkedMaterialsNotShareable" | "newerFormatNotShareable" | "tooLargeToShare" | "syncConflictNotShareable";

const REASONS: ReadonlyMap<string, UnshareableReason> = new Map([
  ["LINKED_MATERIALS_NOT_SHAREABLE", "linkedMaterialsNotShareable"],
  // 共有を始める前に、選んだ教材の版を接続先が受け付けるか確かめる。
  ["NEWER_FORMAT_NOT_SHAREABLE", "newerFormatNotShareable"],
  // How large one material may be. How many the free plan shares is `FREE_DOCUMENT_LIMIT` (`plan.ts`).
  ["DOCUMENT_LIMIT", "tooLargeToShare"],
  ["PAYLOAD_LIMIT", "tooLargeToShare"],
  // Only on iPhone and iPad (`NoteSharing.swift`): iCloud holds two versions of the note.
  ["NOTE_IN_CONFLICT", "syncConflictNotShareable"],
]);

/** The reason of a failed start of sharing, by its whole code: one code can be a part of another. */
export function unshareableReason(error: unknown): UnshareableReason | undefined {
  return REASONS.get(ipcFailureReason(error));
}
