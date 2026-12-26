/** 選択バーのフォントサイズ候補 (pt)。よく使う値だけ。ほかは − / ＋ で 1 pt ずつ。 */
export const FONT_SIZE_PRESETS = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72] as const;

/** 1 段 (±1pt) の刻み。本文・図形・上部ツールバーと同じ規則を共有する。 */
export { stepFontSize } from "@/features/document/font-size-step";

export { formatFontSize } from "../toolbar-formatting";
