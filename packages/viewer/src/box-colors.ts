import { isSafeCssColor, isSafeCssScalar } from "@sigma-studio/viewer-internal/css-safety";

import type { BoxDecorationSpec, BoxFrameSpec } from "./types.js";

/*
 * 枠の色。安全の検査 (`viewer-safety.ts`) と、読めない色を外す前処理が、同じ判定と同じ項目の一覧を使う。
 */

type ColorKey<T> = T extends unknown ? Extract<keyof T, "color" | `${string}Color`> : never;
type DecorationColorKey = ColorKey<BoxDecorationSpec>;

// `Record` にしておくと、型に色の項目が増えたときに、ここへ足すまで型検査が通らない。
const FRAME_COLORS: Record<ColorKey<BoxFrameSpec>, true> = {
  borderColor: true, backgroundColor: true, titleBackgroundColor: true, titleColor: true, bodyColor: true,
};
const DECORATION_COLORS: Record<DecorationColorKey, true> = {
  color: true, borderColor: true, backgroundColor: true, subtitleBackgroundColor: true, subtitleColor: true,
  ruleColor: true, guideColor: true, lineColor: true, bindingColor: true, ringColor: true,
};
export const BOX_FRAME_COLOR_KEYS = Object.keys(FRAME_COLORS) as ColorKey<BoxFrameSpec>[];
export const BOX_DECORATION_COLOR_KEYS = Object.keys(DECORATION_COLORS) as DecorationColorKey[];

/** アプリの枠 (`reference-book-box-styles.ts`) の見出しの帯が使う形だけ。ほかのグラデーションは通さない。 */
const TITLE_BAND_GRADIENT = /^linear-gradient\(90deg, #[\da-f]{6}, #[\da-f]{6}\)$/iu;

export function isSafeTitleGround(value: unknown): value is string {
  return isSafeCssColor(value) || (typeof value === "string" && TITLE_BAND_GRADIENT.test(value));
}

/**
 * 知らない形の色を枠から外した文書を返す。枠の飾り 1 つのために、文書ごと開けなくしない。外した所は、その枠の
 * 既定の色になる。宣言を抜け出す文字列や `url()` は外さずに残すので、後の安全の検査が今までどおり文書を断る。
 * 受け取った文書は書き換えない。
 */
export function dropUnknownBoxColors<T>(value: T): T {
  if (Array.isArray(value)) {
    const next = value.map(dropUnknownBoxColors);
    return next.some((item, index) => item !== value[index]) ? next as T : value;
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  let next: Record<string, unknown> = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(value)) {
    const cleaned = dropUnknownBoxColors(child);
    if (cleaned !== child) {
      next = { ...next, [key]: cleaned };
    }
  }
  if (next.type === "boxBlock" && next.frame) {
    const frame = cleanFrame(next.frame as BoxFrameSpec);
    return (frame === next.frame ? next : { ...next, frame }) as T;
  }
  return next as T;
}

function cleanFrame(frame: BoxFrameSpec): BoxFrameSpec {
  const dropped = new Set<string>(BOX_FRAME_COLOR_KEYS.filter((key) => (
    isUnknown(frame[key], key === "titleBackgroundColor")
  )));
  let titleGroundDropped = dropped.has("titleBackgroundColor");
  const decorations = frame.decorations?.flatMap((decoration) => {
    const ownsTitleGround = decoration.type === "titleBand" || decoration.type === "titleTab";
    const colors = decoration as Partial<Record<DecorationColorKey, string>>;
    const keys = new Set<string>(BOX_DECORATION_COLOR_KEYS.filter((key) => (
      isUnknown(colors[key], decoration.type === "titleBand" && key === "backgroundColor")
    )));
    if (keys.size === 0) return [decoration];
    if (ownsTitleGround && keys.has("backgroundColor")) titleGroundDropped = true;
    // 影だけは既定の色を持たない。
    if (decoration.type === "shadow") return [];
    if (keys.has("subtitleBackgroundColor")) keys.add("subtitleColor");
    return [omit(decoration, keys)];
  });
  // 地の色を外したら、その上の文字の色も外す。濃い地のための白い字が、白い地に残ると読めない。
  if (titleGroundDropped) dropped.add("titleColor");
  if (dropped.has("backgroundColor")) dropped.add("bodyColor").add("titleColor");

  const decorationsChanged = decorations?.some((decoration, index) => decoration !== frame.decorations![index])
    || decorations?.length !== frame.decorations?.length;
  if (dropped.size === 0 && !decorationsChanged) return frame;
  return { ...omit(frame, dropped), ...(decorations ? { decorations } : {}) };
}

/** 安全な文字列だが、色としては知らない形。 */
function isUnknown(value: unknown, titleGround: boolean): boolean {
  return isSafeCssScalar(value) && !(titleGround ? isSafeTitleGround(value) : isSafeCssColor(value));
}

function omit<T extends object>(value: T, keys: ReadonlySet<string>): T {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.has(key))) as T;
}
