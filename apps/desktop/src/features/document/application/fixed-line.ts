import type { FixedLine } from "../model/blocks";

/**
 * 固定行 (`ParagraphNode.fixedLine`) の正規化。
 *
 * 固定行は「段落の 1 行目の基準線を、指定したページ・段の本文上端から `baselinePx` の位置に置く」
 * 組版の指定。行の位置を計算済みの紙面を、測って合わせる処理なしで計算どおりの位置に
 * 置くためのもの。ページ割りのエンジン (`features/rendering/core/pagination`) だけが読む。
 *
 * 壊れた値は issue を上げずに落とす (`spaceAfterPx` と同じ方針)。落とせば普通の段落に戻り、
 * 自然な流れで組まれるだけで、教材は開ける。
 */
export const FIXED_LINE_MAX_PAGE = 10_000;
export const FIXED_LINE_MAX_COLUMN = 16;
export const FIXED_LINE_MAX_BASELINE_PX = 20_000;

export function normalizeFixedLine(value: unknown): FixedLine | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const { page, column, baselinePx } = record;
  if (typeof page !== "number" || !Number.isInteger(page) || page < 0 || page > FIXED_LINE_MAX_PAGE) return undefined;
  const columnValue = column === undefined ? 0 : column;
  if (typeof columnValue !== "number" || !Number.isInteger(columnValue) || columnValue < 0 || columnValue > FIXED_LINE_MAX_COLUMN) {
    return undefined;
  }
  if (typeof baselinePx !== "number" || !Number.isFinite(baselinePx)
    || baselinePx < -FIXED_LINE_MAX_BASELINE_PX || baselinePx > FIXED_LINE_MAX_BASELINE_PX) {
    return undefined;
  }
  // 保存値を揃えて往復で揺れないようにする。置く位置は印刷の整数 px に寄せる (`snapFixedBaseline`) ので、
  // 指定は寄せ先を正しく選べる細かさ (1/1024 px) で持つ。1/64 px に丸めると、端数がちょうど 0.5 付近の
  // 行で遠い側へ寄り、指定から 0.5px を超えてずれる。
  const snapped = Math.round(baselinePx * 1024) / 1024;
  return columnValue === 0 ? { page, baselinePx: snapped } : { page, column: columnValue, baselinePx: snapped };
}

export function sameFixedLine(a: FixedLine | undefined, b: FixedLine | undefined): boolean {
  if (!a || !b) return a === b;
  return a.page === b.page && (a.column ?? 0) === (b.column ?? 0) && a.baselinePx === b.baselinePx;
}
