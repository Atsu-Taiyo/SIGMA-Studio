import type { PageGeometry, PageGeometryFrame } from "./page-geometry";

type FrameShape = Pick<PageGeometryFrame, "x" | "y" | "w" | "h" | "style" | "lineWidthPx">;

/** 元のページと、いまの紙面の寸法の違い。無いものは、合っている。 */
export interface PageGeometryDiff {
  paper?: { source: string; current: string };
  marginsMm?: { source: PageGeometry["pageLayout"]["marginsMm"]; current: PageGeometry["pageLayout"]["marginsMm"] };
  columns?: { source: PageGeometry["columnLayout"]; current: PageGeometry["columnLayout"] };
  /** 元にある柱の下の線が、いまの紙面に無い。 */
  missingHeaderRule?: NonNullable<PageGeometry["header"]>["rule"];
  /** 元にあって、いまの紙面に見つからない枠。 */
  missingFrames?: PageGeometryFrame[];
  /** 対応する枠はあるが、位置・大きさ・線が違う。 */
  movedFrames?: Array<{ text?: string; source: FrameShape; current: FrameShape }>;
  /** 線が文字に重なっている枠。 */
  crossedFrames?: Array<{ text?: string; current: FrameShape }>;
  /** いまの紙面にだけある枠。 */
  extraFrames?: PageGeometryFrame[];
}

const MARGIN_TOLERANCE_MM = 3;
const GAP_TOLERANCE_MM = 3;
/** 上端は行の高さの積み重ねで動きやすい。横と大きさより広めに見る。 */
const FRAME_TOLERANCE_PX = { x: 12, y: 20, size: 16 };

/** いまの紙面の画素を直接確かめる手段。 */
export interface RenderedPageProbe {
  /** 測った枠の中に無かったとき、その場所に4辺の線があるかを探す。 */
  findFrame(frame: PageGeometryFrame): PageGeometryFrame | null;
  /** 枠の線が文字を貫いているか。 */
  isCrossed(frame: PageGeometryFrame): boolean;
}

export function diffPageGeometry(
  source: PageGeometry,
  current: PageGeometry,
  probe?: RenderedPageProbe,
): PageGeometryDiff {
  const diff: PageGeometryDiff = {};
  const paper = ({ pageLayout: layout }: PageGeometry) => [
    layout.preset, layout.orientation, layout.customSizeMm ? `${layout.customSizeMm.widthMm}x${layout.customSizeMm.heightMm}mm` : "",
  ].filter(Boolean).join(" ");
  if (paper(source) !== paper(current)) diff.paper = { source: paper(source), current: paper(current) };

  const sides = ["top", "right", "bottom", "left"] as const;
  const from = source.pageLayout.marginsMm;
  const to = current.pageLayout.marginsMm;
  // 下の空きは、本文の量で変わる。用紙の設定の違いとしては数えない。
  if (sides.some((side) => side !== "bottom" && Math.abs(from[side] - to[side]) > MARGIN_TOLERANCE_MM)) diff.marginsMm = { source: from, current: to };

  if (source.header?.rule && !current.header?.rule) diff.missingHeaderRule = source.header.rule;

  const a = source.columnLayout;
  const b = current.columnLayout;
  if (a.columnCount !== b.columnCount || Boolean(a.columnRule) !== Boolean(b.columnRule)
    || Math.abs((a.columnGapMm ?? 0) - (b.columnGapMm ?? 0)) > GAP_TOLERANCE_MM) diff.columns = { source: a, current: b };

  const rest = current.frames.filter((frame) => !isBoxedCharacter(frame));
  const missing: PageGeometryFrame[] = [];
  const moved: NonNullable<PageGeometryDiff["movedFrames"]> = [];
  const crossed: NonNullable<PageGeometryDiff["crossedFrames"]> = [];
  for (const frame of source.frames.filter((item) => !isBoxedCharacter(item))) {
    const distance = (other: PageGeometryFrame) => Math.abs(other.x - frame.x) + Math.abs(other.y - frame.y) + Math.abs(other.w - frame.w) + Math.abs(other.h - frame.h);
    const index = rest.reduce((best, other, candidate) => (best < 0 || distance(other) < distance(rest[best]!) ? candidate : best), -1);
    const match = index >= 0 ? rest[index]! : null;
    // 半分も重ならない枠は、別の枠。
    const measured = match && overlap(frame, match) >= 0.3 ? match : null;
    const counterpart = measured ?? probe?.findFrame(frame) ?? null;
    if (!counterpart) {
      missing.push(frame);
      continue;
    }
    if (measured) rest.splice(index, 1);
    if (probe?.isCrossed(counterpart)) crossed.push({ ...(frame.text ? { text: frame.text } : {}), current: shapeOf(counterpart) });
    if (Math.abs(counterpart.x - frame.x) > FRAME_TOLERANCE_PX.x || Math.abs(counterpart.y - frame.y) > FRAME_TOLERANCE_PX.y
      || Math.abs(counterpart.w - frame.w) > FRAME_TOLERANCE_PX.size || Math.abs(counterpart.h - frame.h) > FRAME_TOLERANCE_PX.size
      || Math.abs(counterpart.lineWidthPx - frame.lineWidthPx) > 1 || (counterpart.style !== frame.style && ![counterpart.style, frame.style].every((style) => style === "dashed" || style === "dotted"))) {
      moved.push({ ...(frame.text ? { text: frame.text } : {}), source: shapeOf(frame), current: shapeOf(counterpart) });
    }
  }
  if (missing.length > 0) diff.missingFrames = missing;
  if (moved.length > 0) diff.movedFrames = moved;
  if (crossed.length > 0) diff.crossedFrames = crossed;
  if (rest.length > 0) diff.extraFrames = rest;
  return diff;
}

/** 番号を囲む小さな枠。教材では囲み文字で作るので、枠の位置としては比べない (画像で見比べる)。 */
function isBoxedCharacter(frame: PageGeometryFrame): boolean {
  return !frame.tailTip && frame.w < 48 && frame.h < 48;
}

function shapeOf({ x, y, w, h, style, lineWidthPx }: PageGeometryFrame): FrameShape {
  return { x, y, w, h, style, lineWidthPx };
}

function overlap(a: PageGeometryFrame, b: PageGeometryFrame): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return w * h / Math.min(a.w * a.h, b.w * b.h);
}
