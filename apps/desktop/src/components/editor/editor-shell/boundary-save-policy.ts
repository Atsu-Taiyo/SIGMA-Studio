export type BoundarySaveSafety =
  | "safe"
  | "save-failed"
  | "dirty-skipped"
  | "dirty-unsaved";

/**
 * A boundary operation is safe only when no in-memory edits remain afterward.
 * Keeping skip classification here prevents close and document replacement from
 * silently assigning different meanings to the same successful-looking result.
 */
export function classifyBoundarySaveSafety(input: {
  saveOk: boolean;
  skipped: boolean;
  dirty: boolean;
}): BoundarySaveSafety {
  if (input.dirty) return input.skipped ? "dirty-skipped" : "dirty-unsaved";
  return input.saveOk ? "safe" : "save-failed";
}

/** 閉じる・切り替える前の保存を、続けて届く変更のためにやり直す上限。 */
const BOUNDARY_SAVE_ATTEMPTS = 4;

/**
 * 保存を待つ間に入った変更 (画像や文字枠の測り直し、直前の入力) も保存してから境界を越える。1回の保存で
 * 終えると、書き込みは失敗していないのに「未保存」が残り、閉じる処理が保存の失敗として止まる。
 * 保存に失敗したとき・見送ったとき・変更が続くときは、そのままの結果を返して呼び出し側の判定に任せる。
 */
export async function saveUntilClean<T extends { ok: boolean; skipped?: boolean }>(
  save: () => Promise<T>,
  isDirty: () => boolean,
): Promise<T> {
  let result = await save();
  for (let attempt = 1; attempt < BOUNDARY_SAVE_ATTEMPTS && result.ok && !result.skipped && isDirty(); attempt += 1) {
    result = await save();
  }
  return result;
}
