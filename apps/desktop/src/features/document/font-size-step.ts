/**
 * The one rule for the font size − / ＋ step, shared by the body, text shapes and both toolbars.
 *
 * A step moves one size by 1 pt. Over a selection whose runs differ, each run takes its own step
 * (10 and 14 become 11 and 15), so the step keeps their difference instead of flattening it.
 * Typing a number is a different operation and still sets one size for everything.
 */
export const MIN_STEPPED_FONT_SIZE = 0.1;
/** The same upper bound the document validator accepts (`fontSizeRange`). */
export const MAX_STEPPED_FONT_SIZE = 512;
const FALLBACK_FONT_SIZE = 12;

export type FontSizeStepDirection = 1 | -1;

export function stepFontSize(current: number, direction: FontSizeStepDirection): number {
  const base = Number.isFinite(current) && current > 0 ? current : FALLBACK_FONT_SIZE;
  const next = Math.round((base + direction) * 1000) / 1000;
  return Math.min(MAX_STEPPED_FONT_SIZE, Math.max(MIN_STEPPED_FONT_SIZE, next));
}

/** `"1"` / `"-1"` as sent through the format event; anything else is not a step. */
export function parseFontSizeStepDirection(value: unknown): FontSizeStepDirection | null {
  const number = typeof value === "number" ? value : Number(value);
  return number === 1 || number === -1 ? number : null;
}
