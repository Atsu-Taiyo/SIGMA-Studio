import type { TextDiffMetrics } from "../electron/pdf-parity-metrics";
import type { BoxMeasurement, ContentItem, FramePiece, Side } from "./box-measure";

/**
 * The box detector's checks, on numbers read from the editor (`box-measure.ts`) and on page pictures
 * (the editor's and the saved PDF's, both in page-local CSS px). Each issue says how far it is off.
 *
 * Frames follow MISS.md: a frame cut by a page break is drawn piece by piece, and the edge at the cut
 * is not drawn. So the first piece carries the opening edge, the last piece the closing edge, and the
 * side lines run the full height of every piece, to the cut.
 */
export interface BoxIssue {
  rule: "frame-edge" | "content-overflow" | "content-overlap" | "pagination" | "pdf-parity" | "pdf-page-count";
  /** The kind within the rule; with the rule it decides whether two failures are the same bug. */
  kind: string;
  severity: "high" | "medium" | "low";
  page: number;
  rect?: { x: number; y: number; width: number; height: number };
  property: string;
  value: number;
  expected: number;
  deviation: number;
  unit: "px" | "ratio" | "count";
  detail: string;
  /** Which picture showed it. */
  surface: "editor" | "pdf" | "dom";
}

/** A page picture; `scale` is its pixels per CSS px (1 when absent). */
export interface Picture { width: number; height: number; rgba: Uint8ClampedArray | Uint8Array; scale?: number }

/**
 * The PDF's lines are looked for in a picture this many times finer than CSS px. The screen snaps a
 * 1px line to the pixel grid; the PDF keeps its true position, so at 1x a line at .5px is blurred over
 * two rows and, on a pale frame whose two sides differ in colour, comes out no darker than the darker
 * side: it cannot be told from no line. At 3x a 1px line fills at least two rows in its own colour.
 */
export const PDF_EDGE_SCALE = 3;

/** Share of a side's length that must show its line. Solid lines are nearly whole; a title tab or band can sit on the top edge. */
export const EDGE_COVERAGE = { solid: 0.9, top: 0.55, dashed: 0.3 } as const;
/** Lines within this of the edge's laid-out position count (anti-aliasing, sub-pixel borders). */
export const EDGE_BAND_PX = 2;
/** Overflow and overlap smaller than this are rounding, not a bug. */
export const LAYOUT_TOLERANCE_PX = 1;
/** Text glyph boxes of adjacent lines can touch by the font's ascent/descent; overlap past this is real. */
export const LINE_OVERLAP_PX = 3;

/**
 * A line pixel is darker (luminance, 0–255) than the paper beside the line by this much, or by half
 * the frame colour's own contrast when the frame is pale (a light grey border is only ~25 darker).
 */
export const INK_CONTRAST = 25;
const MIN_INK_CONTRAST = 8;
/**
 * The paper is the bright side of the samples beside the line, not their median: one side can sit
 * wholly on a neighbouring line (a doublebox's other line is 4–5px away), and a few more dark pixels
 * from a figure's border would then make the median the ink colour, so no line pixel reads as darker.
 */
const PAPER_QUANTILE = 0.75;

const parseColor = (value: string): [number, number, number] | null => {
  const match = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};

const luminanceAt = (picture: Picture, x: number, y: number): number | null => {
  const scale = picture.scale ?? 1;
  const px = Math.round(x * scale);
  const py = Math.round(y * scale);
  if (px < 0 || py < 0 || px >= picture.width || py >= picture.height) return null;
  const offset = (py * picture.width + px) * 4;
  return 0.2126 * picture.rgba[offset]! + 0.7152 * picture.rgba[offset + 1]! + 0.0722 * picture.rgba[offset + 2]!;
};

/**
 * Share of positions along a horizontal or vertical line where the line is drawn (within the band).
 * A position is drawn when a pixel in the band is darker than the paper by {@link INK_CONTRAST} (less
 * for a pale frame colour); the paper is the {@link PAPER_QUANTILE} of the samples just outside the
 * band on both sides. This takes the PDF's thin grey dashes (about 168) as well as dark lines.
 */
export function coverage(picture: Picture, line: { axis: "x" | "y"; at: number; from: number; to: number }, color?: [number, number, number] | null): number {
  const length = Math.floor(line.to - line.from);
  if (length < 2) return 1;
  const scale = picture.scale ?? 1;
  const point = (along: number, offset: number) => line.axis === "y" ? luminanceAt(picture, along, line.at + offset) : luminanceAt(picture, line.at + offset, along);
  const outside: number[] = [];
  for (let step = 0; step < length; step += 1) {
    for (const offset of [-EDGE_BAND_PX - 3, EDGE_BAND_PX + 3]) {
      const value = point(line.from + step + 0.5, offset);
      if (value !== null) outside.push(value);
    }
  }
  outside.sort((a, b) => a - b);
  const paper = outside.length ? outside[Math.floor((outside.length - 1) * PAPER_QUANTILE)]! : 255;
  const lineLuminance = color ? 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2] : 0;
  const contrast = Math.max(MIN_INK_CONTRAST, Math.min(INK_CONTRAST, (paper - lineLuminance) / 2));
  let hit = 0;
  for (let step = 0; step < length; step += 1) {
    for (let row = -EDGE_BAND_PX * scale; row <= EDGE_BAND_PX * scale; row += 1) {
      const value = point(line.from + step + 0.5, row / scale);
      if (value !== null && value <= paper - contrast) {
        hit += 1;
        break;
      }
    }
  }
  return hit / length;
}

const drawn = (side: Side) => side.width > 0 && side.style !== "none" && side.style !== "hidden";
/** Dashed and dotted lines, and 1px lines (the PDF draws them broken by anti-aliasing), need {@link EDGE_COVERAGE.dashed}. */
const needed = (side: Side, edge: "top" | "side") => side.style === "dashed" || side.style === "dotted" || side.width <= 1 ? EDGE_COVERAGE.dashed : edge === "top" ? EDGE_COVERAGE.top : EDGE_COVERAGE.solid;

/** Opening edge on the first piece, closing edge on the last, side lines the full height of every piece. */
export function checkFrameEdges(frames: readonly FramePiece[], pictures: ReadonlyMap<number, Picture>, surface: "editor" | "pdf"): BoxIssue[] {
  const issues: BoxIssue[] = [];
  for (const piece of frames) {
    const picture = pictures.get(piece.page);
    if (!picture) continue;
    const first = piece.top >= piece.visTop - 0.5;
    const last = piece.bottom <= piece.visBottom + 0.5;
    const inset = Math.max(piece.radius, 2) + EDGE_BAND_PX;
    const rect = { x: piece.left, y: piece.visTop, width: piece.right - piece.left, height: piece.visBottom - piece.visTop };
    const report = (kind: string, side: string, value: number, expected: number, detail: string) => issues.push({
      rule: "frame-edge", kind, severity: "high", page: piece.page, rect, property: `${side} line drawn`, value: Math.round(value * 1000) / 1000, expected,
      deviation: Math.round(Math.abs(expected - value) * 1000) / 1000, unit: "ratio", detail: `${piece.key}${piece.label ? ` 「${piece.label}」` : ""}: ${detail}`, surface,
    });
    const horizontal = (at: number, side: Side) => coverage(picture, { axis: "y", at: at + side.width / 2, from: piece.left + inset, to: piece.right - inset }, parseColor(side.color));
    const vertical = (at: number, side: Side) => coverage(picture, { axis: "x", at, from: piece.visTop + (first ? inset : 0), to: piece.visBottom - (last ? inset : 0) }, parseColor(side.color));

    if (first && drawn(piece.sides.top)) {
      const value = horizontal(piece.top, piece.sides.top);
      if (value < needed(piece.sides.top, "top")) report("opening-edge-missing", "top", value, needed(piece.sides.top, "top"), `the first piece has no top line (${Math.round(value * 100)}% drawn)`);
    }
    if (last && drawn(piece.sides.bottom)) {
      const value = horizontal(piece.bottom - piece.sides.bottom.width, piece.sides.bottom);
      if (value < needed(piece.sides.bottom, "side")) report("closing-edge-missing", "bottom", value, needed(piece.sides.bottom, "side"), `the last piece has no bottom line (${Math.round(value * 100)}% drawn)`);
    }
    for (const [name, at] of [["left", piece.left + piece.sides.left.width / 2], ["right", piece.right - piece.sides.right.width / 2]] as const) {
      const side = piece.sides[name];
      if (!drawn(side)) continue;
      const value = vertical(at, side);
      if (value < needed(side, "side")) {
        const missing = (1 - value) * (piece.visBottom - piece.visTop);
        report(first && last ? "side-gap" : "side-gap-at-cut", name, value, needed(side, "side"), `the ${name} line is missing for ${missing.toFixed(1)}px of ${(piece.visBottom - piece.visTop).toFixed(1)}px${first && last ? "" : " on a cut piece"}`);
      }
    }
  }
  return issues;
}

/** The kind of everything that comes from one formula wider than the line it sits on, a known limit. */
const WIDE_FORMULA = "formula-wider-than-column";

const overlapOf = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) => ({
  width: Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
  height: Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
});

/** Which piece of its frame an item belongs to, and how wide the line it sits on is. */
function linesOf(measurement: BoxMeasurement) {
  const pieces = new Map<string, FramePiece[]>();
  for (const piece of measurement.frames) pieces.set(`${piece.key}@${piece.page}`, [...(pieces.get(`${piece.key}@${piece.page}`) ?? []), piece]);
  const columnWidth = Math.min(...measurement.page.columns.map((column) => column.right - column.left));
  // A frame cut at a column's foot goes on in the next column, so two of its pieces can share the
  // line's height: the line belongs to the one it lies across most.
  const frameOf = (item: ContentItem) => {
    const key = item.frames.at(-1);
    const middle = item.y + item.height / 2;
    const across = (piece: FramePiece) => Math.min(item.x + item.width, piece.right) - Math.max(item.x, piece.left);
    const level = key ? (pieces.get(`${key}@${item.page}`) ?? []).filter((piece) => middle >= piece.visTop - 1 && middle <= piece.visBottom + 1) : [];
    return level.reduce<FramePiece | undefined>((best, piece) => (!best || across(piece) > across(best) ? piece : best), undefined);
  };
  // One formula wider than the line it sits on (its paragraph, inside a frame or a column) cannot fit
  // however it is laid out: the app does not break a formula. A known limit, kept apart and low until
  // the owner decides the rule. This is that line's width for such a formula, null for anything else.
  const tooNarrowFor = (item: ContentItem): number | null => {
    const frame = frameOf(item);
    const room = Math.min(item.room ?? Infinity, columnWidth, frame ? frame.right - frame.sides.right.width - frame.left - frame.sides.left.width : Infinity);
    return item.kind === "math" && item.width > room + LAYOUT_TOLERANCE_PX ? room : null;
  };
  return { frameOf, tooNarrowFor };
}

/**
 * Every line, formula and picture stays inside its frame's inner edges, its column and the page's text
 * area. A single formula wider than the line it sits on is reported apart (formula-wider-than-column, low).
 */
export function checkOverflow(measurement: BoxMeasurement): BoxIssue[] {
  const issues: BoxIssue[] = [];
  const { frameOf, tooNarrowFor } = linesOf(measurement);
  const { content, columns } = measurement.page;
  const push = (item: ContentItem, kind: string, value: number, expected: number, detail: string, severity: BoxIssue["severity"] = "high") => issues.push({
    rule: "content-overflow", kind: `${kind}:${item.kind}`, severity, page: item.page, rect: { x: item.x, y: item.y, width: item.width, height: item.height },
    property: kind, value: Math.round(value * 100) / 100, expected: Math.round(expected * 100) / 100, deviation: Math.round(Math.abs(value - expected) * 100) / 100, unit: "px", detail, surface: "dom",
  });
  for (const item of measurement.items) {
    const right = item.x + item.width;
    const frame = frameOf(item);
    const room = tooNarrowFor(item);
    if (room !== null) {
      push(item, WIDE_FORMULA, item.width, room, `one formula is ${item.width.toFixed(1)}px wide, ${(item.width - room).toFixed(1)}px wider than the ${room.toFixed(1)}px line it sits on`, "low");
      continue;
    }
    if (right > content.right + LAYOUT_TOLERANCE_PX) push(item, "past-page-right", right, content.right, `「${item.text}」 ends ${(right - content.right).toFixed(1)}px past the page's right margin`);
    if (item.x < content.left - LAYOUT_TOLERANCE_PX) push(item, "past-page-left", item.x, content.left, `「${item.text}」 starts ${(content.left - item.x).toFixed(1)}px left of the page's left margin`);
    if (columns.length > 1 && !item.frames.length) {
      const column = columns.find((candidate) => item.x >= candidate.left - LAYOUT_TOLERANCE_PX && item.x <= candidate.right);
      if (column && right > column.right + LAYOUT_TOLERANCE_PX && right <= content.right + LAYOUT_TOLERANCE_PX) push(item, "past-column", right, column.right, `「${item.text}」 runs ${(right - column.right).toFixed(1)}px into the column gap`);
    }
    if (!frame) continue;
    const key = frame.key;
    const innerLeft = frame.left + frame.sides.left.width;
    const innerRight = frame.right - frame.sides.right.width;
    if (right > innerRight + LAYOUT_TOLERANCE_PX) push(item, "past-frame-right", right, innerRight, `「${item.text}」 in ${key} crosses the frame's right line by ${(right - innerRight).toFixed(1)}px`);
    if (item.x < innerLeft - LAYOUT_TOLERANCE_PX) push(item, "past-frame-left", item.x, innerLeft, `「${item.text}」 in ${key} crosses the frame's left line by ${(innerLeft - item.x).toFixed(1)}px`);
  }
  return issues;
}

/**
 * No two lines, formulas or pictures draw over each other on a page. Figures are not checked: the body
 * does not make room for a figure yet (reserveSpace has no effect on it), so a figure over text is expected.
 * Only what is drawn counts: the part of a line that is cut off at a side covers nothing. Where the overlap
 * is a formula's part past the line it is too wide for, it is that known limit (see {@link checkOverflow}),
 * reported apart and low; the same formula over a line in its own width is a fault like any other.
 */
export function checkOverlap(measurement: BoxMeasurement): BoxIssue[] {
  const issues: BoxIssue[] = [];
  const { tooNarrowFor } = linesOf(measurement);
  const shown = (item: ContentItem) => ({ ...item, ...item.shown });
  const isPastItsLine = (item: ContentItem, overlapX: number) => {
    const room = tooNarrowFor(item);
    return room !== null && overlapX >= item.x + room - LAYOUT_TOLERANCE_PX;
  };
  const byPage = new Map<number, ContentItem[]>();
  for (const item of measurement.items) byPage.set(item.page, [...(byPage.get(item.page) ?? []), item]);
  for (const [page, items] of byPage) {
    for (let index = 0; index < items.length; index += 1) {
      const a = items[index]!;
      for (let other = index + 1; other < items.length; other += 1) {
        const b = items[other]!;
        const [shownA, shownB] = [shown(a), shown(b)];
        const { width, height } = overlapOf(shownA, shownB);
        if (width <= LAYOUT_TOLERANCE_PX || height <= LINE_OVERLAP_PX) continue;
        const x = Math.max(shownA.x, shownB.x);
        const knownLimit = isPastItsLine(a, x) || isPastItsLine(b, x);
        const kinds = [a.kind, b.kind].sort().join("+");
        issues.push({
          rule: "content-overlap", kind: knownLimit ? `${WIDE_FORMULA}:${kinds}` : kinds, severity: knownLimit ? "low" : "high", page,
          rect: { x, y: Math.max(a.y, b.y), width, height },
          property: "overlap height", value: Math.round(height * 100) / 100, expected: 0, deviation: Math.round(height * 100) / 100, unit: "px",
          detail: `「${a.text}」 and 「${b.text}」 overlap by ${width.toFixed(1)}×${height.toFixed(1)}px`, surface: "dom",
        });
      }
    }
  }
  return issues;
}

/** The pagination audit's sentences (tests/e2e/pagination-audit.ts) as issues, with the number each one names. */
export function paginationIssues(violations: readonly string[]): BoxIssue[] {
  return violations.map((violation) => {
    const kind = /^(duplicated line|cut line|line outside page body|missing line|extra line|reading order|[a-z ]+?)(?= |:)/.exec(violation)?.[1] ?? "other";
    const visible = /visible ([\d.]+) of ([\d.]+)px/.exec(violation);
    const outside = /: ([\d.]+)-([\d.]+) \(body ([\d.]+)-([\d.]+)\)/.exec(violation);
    const page = Number(/page (\d+)/.exec(violation)?.[1] ?? 1) - 1;
    const deviation = visible ? Number(visible[2]) - Number(visible[1])
      : outside ? Math.max(Number(outside[4]) ? Number(outside[2]) - Number(outside[4]) : 0, Number(outside[3]) - Number(outside[1]))
        : 1;
    return {
      rule: "pagination", kind: kind.replace(/\s+/g, "-"), severity: "high", page, property: kind, value: Math.round(deviation * 100) / 100, expected: 0,
      deviation: Math.round(deviation * 100) / 100, unit: visible || outside ? "px" : "count", detail: violation, surface: "dom",
    } satisfies BoxIssue;
  });
}

/** `evaluatePageParity`'s failures as issues (thresholds: PAGE_PARITY_THRESHOLDS in pdf-parity-metrics.ts). */
export function parityIssues(failures: readonly string[], page: number): BoxIssue[] {
  return failures.map((failure) => {
    const measured = /([\d.]+)(?:px)? > ([\d.]+)/.exec(failure);
    const kind = /p95 text dx|p95 text dy|max char dx|max char dy|non-AA pixel diff ratio|region \[[a-z-]+\]|missing\/unmatched editor text|character count mismatch/.exec(failure)?.[0]?.replace(/[[\]]/g, "") ?? "other";
    const value = measured ? Number(measured[1]) : 1;
    const expected = measured ? Number(measured[2]) : 0;
    return {
      rule: "pdf-parity", kind: kind.replace(/[\s/]+/g, "-"), severity: kind.startsWith("region") || kind.startsWith("non-AA") ? "medium" : "high", page,
      property: kind, value, expected, deviation: Math.round((value - expected) * 1000) / 1000, unit: kind.includes("ratio") || kind.startsWith("region") ? "ratio" : kind.includes("text") || kind.includes("char d") ? "px" : "count",
      detail: failure, surface: "pdf",
    } satisfies BoxIssue;
  });
}

/**
 * Where a formula wider than its line is drawn over another line, its glyphs stand between that line's in
 * the PDF, and `comparePageTextPositions` finds neither as one string although both are drawn. Those
 * unmatched runs are the same known limit as the overlap (`overlaps`: this page's `checkOverlap` issues):
 * taken out of the comparison and reported low. A run with a character the PDF has too few of stays in.
 */
export function setAsideCrossedText(textDiff: TextDiffMetrics, overlaps: readonly BoxIssue[]): { textDiff: TextDiffMetrics; issues: BoxIssue[] } {
  const crossings = overlaps.filter((issue) => issue.kind.startsWith(`${WIDE_FORMULA}:`) && issue.rect);
  const lacking = new Set(textDiff.charCountMismatches.filter((entry) => entry.pdfCount < entry.editorCount).map((entry) => entry.char));
  const isCrossed = (run: TextDiffMetrics["unmatchedRuns"][number]) => !Array.from(run.str.replace(/\u2212/g, "-")).some((char) => lacking.has(char))
    && crossings.some((issue) => {
      const { width, height } = overlapOf({ x: run.x, y: run.top, width: run.width, height: run.height }, issue.rect!);
      return width > LAYOUT_TOLERANCE_PX && height > LAYOUT_TOLERANCE_PX;
    });
  const crossed = textDiff.unmatchedRuns.filter(isCrossed);
  if (!crossed.length) return { textDiff, issues: [] };
  const rest = textDiff.unmatchedRuns.filter((run) => !crossed.includes(run));
  const nameOf = (run: TextDiffMetrics["unmatchedRuns"][number]) => `${run.source}:${run.str.slice(0, 20)}`;
  const first = crossed[0]!;
  return {
    textDiff: { ...textDiff, unmatchedRuns: rest, unmatchedCount: rest.length, unmatchedSamples: rest.slice(0, 10).map(nameOf) },
    issues: [{
      rule: "pdf-parity", kind: `${WIDE_FORMULA}:unmatched-text`, severity: "low", page: textDiff.pageIndex,
      rect: { x: first.x, y: first.top, width: first.width, height: first.height },
      property: "unmatched text under a wide formula", value: crossed.length, expected: 0, deviation: crossed.length, unit: "count",
      detail: `a formula wider than its line is drawn over: ${crossed.slice(0, 10).map(nameOf).join(", ")}`, surface: "pdf",
    }],
  };
}
