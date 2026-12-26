import { describe, expect, it } from "vitest";
import { analyzePageGeometry, countLineCrossings, findExpectedFrame, type PageGeometry, type PageGeometryText } from "./page-geometry";
import { diffPageGeometry } from "./page-geometry-diff";

/** 1mm = 5 画素の紙に、インクを置いていく。 */
const PX = 5;
class Sheet {
  readonly width: number;
  readonly height: number;
  readonly ink: Uint8Array;
  readonly texts: PageGeometryText[] = [];
  constructor(private readonly widthMm: number, private readonly heightMm: number) {
    this.width = widthMm * PX;
    this.height = heightMm * PX;
    this.ink = new Uint8Array(this.width * this.height);
  }
  fill(xMm: number, yMm: number, wMm: number, hMm: number): this {
    for (let y = Math.round(yMm * PX); y < Math.round((yMm + hMm) * PX); y += 1) {
      for (let x = Math.round(xMm * PX); x < Math.round((xMm + wMm) * PX); x += 1) this.ink[y * this.width + x] = 1;
    }
    return this;
  }
  /** 文字の行。字と字の間を空けて、線と見分けがつくようにする。 */
  text(xMm: number, yMm: number, wMm: number, text?: string): this {
    for (let x = xMm; x + 2.6 <= xMm + wMm; x += 3.6) this.fill(x, yMm, 2.6, 3);
    if (text) this.texts.push({ text, x: xMm * 96 / 25.4, y: (yMm + 3) * 96 / 25.4, w: wMm * 96 / 25.4, fontSizePx: 13 });
    return this;
  }
  paragraph(xMm: number, yMm: number, wMm: number, rows: number): this {
    for (let row = 0; row < rows; row += 1) this.text(xMm, yMm + row * 6, wMm);
    return this;
  }
  frame(xMm: number, yMm: number, wMm: number, hMm: number, line = 0.4): this {
    return this.fill(xMm, yMm, wMm, line).fill(xMm, yMm + hMm - line, wMm, line)
      .fill(xMm, yMm, line, hMm).fill(xMm + wMm - line, yMm, line, hMm);
  }
  dashedFrame(xMm: number, yMm: number, wMm: number, hMm: number): this {
    for (let x = xMm; x < xMm + wMm; x += 5) this.fill(x, yMm, Math.min(3, xMm + wMm - x), 0.4).fill(x, yMm + hMm, Math.min(3, xMm + wMm - x), 0.4);
    for (let y = yMm; y < yMm + hMm; y += 5) this.fill(xMm, y, 0.4, Math.min(3, yMm + hMm - y)).fill(xMm + wMm, y, 0.4, Math.min(3, yMm + hMm - y));
    return this;
  }
  measure(): PageGeometry {
    const result = analyzePageGeometry({
      ink: this.ink, width: this.width, height: this.height, texts: this.texts,
      widthPt: this.widthMm / 25.4 * 72, heightPt: this.heightMm / 25.4 * 72,
    });
    if (!result) throw new Error("the page could not be measured");
    return result;
  }
}

const cssPx = (mm: number) => mm * 96 / 25.4;
const near = (actual: number, expected: number, tolerance: number) => expect(Math.abs(actual - expected), `${actual} is not near ${expected}`).toBeLessThanOrEqual(tolerance);

describe("analyzePageGeometry", () => {
  it("measures a one-column portrait page and names its paper", () => {
    const page = new Sheet(210, 297).paragraph(20, 25, 170, 40).measure();
    expect(page.pageLayout).toMatchObject({ preset: "A4", orientation: "portrait" });
    expect(page.columnLayout).toEqual({ columnCount: 1 });
    near(page.pageLayout.marginsMm.left, 20, 1);
    near(page.pageLayout.marginsMm.top, 25, 1);
    expect(page.frames).toEqual([]);
  });

  it("finds two columns, the rule between them, and the frames of each", () => {
    const sheet = new Sheet(364, 257)
      .fill(181.8, 20, 0.4, 215)
      .paragraph(27, 60, 130, 28).paragraph(200, 60, 130, 28)
      .frame(27, 25, 135, 30).frame(200, 25, 135, 30, 1);
    const page = sheet.measure();
    expect(page.pageLayout).toMatchObject({ preset: "B4", orientation: "landscape" });
    expect(page.columnLayout).toMatchObject({ columnCount: 2, columnRule: { style: "solid" } });
    expect(page.frames.map((frame) => [frame.column, frame.style])).toEqual([[1, "solid"], [2, "solid"]]);
    near(page.frames[0]!.x, cssPx(27), 2);
    near(page.frames[0]!.w, cssPx(135), 3);
    near(page.frames[0]!.h, cssPx(30), 3);
    expect(page.frames[1]!.lineWidthPx).toBeGreaterThan(page.frames[0]!.lineWidthPx);
  });

  it("finds three columns without a rule", () => {
    const page = new Sheet(364, 257).paragraph(20, 20, 98, 35).paragraph(133, 20, 98, 35).paragraph(246, 20, 98, 35).measure();
    expect(page.columnLayout.columnCount).toBe(3);
    expect(page.columnLayout.columnRule).toBeUndefined();
    near(page.columnLayout.columnGapMm!, 15, 3);
  });

  it("reports custom paper in millimetres", () => {
    const page = new Sheet(200, 200).paragraph(20, 20, 160, 25).measure();
    expect(page.pageLayout.preset).toBe("custom");
    near(page.pageLayout.customSizeMm!.widthMm, 200, 0.2);
  });

  it("separates the running header with its rule and the page number from the body", () => {
    const page = new Sheet(210, 297)
      .text(20, 10, 40, "確認テスト").fill(20, 16, 170, 0.4)
      .paragraph(20, 25, 170, 35)
      .text(102, 280, 2.7, "1").measure();
    expect(page.header).toMatchObject({ text: "確認テスト", rule: { style: "solid" } });
    expect(page.footer?.text).toBe("1");
    expect(page.header?.rule?.insertShape).toMatchObject({ kind: "line" });
    expect(page.columnTopPx).toBeGreaterThan(cssPx(16));
    expect(page.columnBottomPx).toBeLessThan(cssPx(275));
  });

  it("follows the header rule past a frame that touches it", () => {
    const page = new Sheet(210, 297).text(20, 10, 40).fill(20, 16, 170, 0.4).frame(20, 16, 10, 8).paragraph(20, 28, 170, 30).measure();
    const rule = page.header!.rule!.insertShape as { start: { x: number }; end: { x: number } };
    near(rule.start.x, cssPx(20), 2);
    near(rule.end.x, cssPx(190), 2);
    expect(page.lines).toEqual([]);
  });

  it("does not take the bar of a wide fraction for a drawn rule", () => {
    const sheet = new Sheet(210, 297).paragraph(20, 20, 170, 6);
    // 分子は中央の1文字だけ、分母は線の幅いっぱい。
    sheet.fill(60, 80, 40, 0.3).fill(75, 76, 8, 3).text(60, 81, 40);
    sheet.fill(60, 120, 60, 0.4);
    expect(sheet.measure().lines).toHaveLength(1);
  });

  it("tells dashed and double frames, and a ruled table, apart", () => {
    const page = new Sheet(210, 297)
      .paragraph(20, 20, 170, 6)
      .dashedFrame(20, 65, 170, 40)
      .frame(20, 120, 170, 40).frame(21, 121, 168, 38)
      .frame(20, 180, 90, 30).fill(20, 195, 90, 0.4).fill(65, 180, 0.4, 30).measure();
    expect(page.frames.map((frame) => frame.style)).toEqual(["dashed", "double", "solid"]);
    expect(page.frames[2]!.grid).toEqual({ rows: 2, columns: 2 });
  });

  it("gives the tail tip of a callout relative to its box, as insert_shape takes it", () => {
    const sheet = new Sheet(210, 297).paragraph(20, 20, 170, 6).frame(100, 80, 60, 40);
    // 左の辺を口の幅だけ消し、先へ向かう2本の線を引く。
    for (let y = 95 * PX; y < 105 * PX; y += 1) for (let x = 100 * PX; x < 101 * PX; x += 1) sheet.ink[y * sheet.width + x] = 0;
    for (let step = 0; step <= 200; step += 1) {
      const t = step / 200;
      sheet.fill(100 - 30 * t, 95 + 5 * t, 0.4, 0.4).fill(100 - 30 * t, 105 - 5 * t, 0.4, 0.4);
    }
    sheet.text(104, 90, 40, "一行目").text(104, 98, 20, "二行目");
    const [callout] = sheet.measure().frames;
    expect(callout!.insertShape).toMatchObject({ kind: "callout", x: callout!.x, y: callout!.y, w: callout!.w, h: callout!.h, tailTip: callout!.tailTip, textAlign: "left", fontSize: 9.8 });
    near(callout!.tailTip!.x, cssPx(-30), 6);
    near(callout!.tailTip!.y, cssPx(20), 6);
  });

  it("turns a frame around text into a box block that keeps its place in the column", () => {
    const page = new Sheet(210, 297).paragraph(20, 20, 170, 6)
      .frame(20, 70, 170, 20).text(24, 75, 60)
      .frame(40, 110, 90, 20, 0.8).text(44, 116, 60).measure();
    expect(page.frames.map((frame) => frame.insertShape)).toEqual([undefined, undefined]);
    const [full, narrow] = page.frames.map((frame) => frame.boxBlock!);
    expect(full).toMatchObject({ type: "boxBlock", styleId: "fancybox", frame: { titleVisible: false, borderStyle: "solid" } });
    expect(full!.frame.marginPx).toMatchObject({ left: 0, right: 0 });
    // 下の枠との間は20mm。行の送りの空きぶんを引いて渡す。
    expect(full!.frame.marginPx.bottom).toBeLessThan(cssPx(20));
    near(narrow!.frame.marginPx.top!, cssPx(20), 6);
    expect(narrow!.frame.marginPx.bottom).toBe(0);
    near(narrow!.frame.marginPx.left, cssPx(20), 3);
    near(narrow!.frame.marginPx.right, cssPx(60), 5);
    near(narrow!.frame.paddingPx.left, cssPx(4), 4);
    expect(narrow!.frame.paddingPx.right).toBeLessThanOrEqual(narrow!.frame.paddingPx.left);
  });

  it("measures a nested box from the inside of the box around it", () => {
    const page = new Sheet(210, 297).paragraph(20, 20, 170, 6)
      .frame(20, 70, 170, 60).text(25, 75, 100)
      .frame(40, 90, 90, 20).text(44, 96, 60).measure();
    near(page.frames[1]!.boxBlock!.frame.marginPx.left, cssPx(15), 3);
  });

  it("draws a frame as a shape when it holds nothing or text runs beside it", () => {
    const page = new Sheet(210, 297).paragraph(20, 20, 170, 6)
      .frame(40, 70, 90, 20)
      .frame(20, 120, 60, 20).text(24, 126, 40).text(100, 126, 80).measure();
    expect(page.frames.map((frame) => [frame.boxBlock, frame.insertShape?.kind])).toEqual([[undefined, "rectangle"], [undefined, "rectangle"]]);
  });

  it("measures a blank page without inventing frames", () => {
    const page = new Sheet(210, 297).measure();
    expect(page).toMatchObject({ columnLayout: { columnCount: 1 }, frames: [], lines: [] });
  });
});

describe("diffPageGeometry", () => {
  const source = new Sheet(364, 257).fill(181.8, 20, 0.4, 215)
    .paragraph(27, 60, 130, 28).paragraph(200, 60, 130, 28).frame(27, 25, 135, 30).frame(200, 25, 135, 30).measure();

  it("says nothing about a page that matches", () => {
    expect(diffPageGeometry(source, source)).toEqual({});
  });

  it("names wrong paper, columns and missing frames", () => {
    const current = new Sheet(210, 297).paragraph(20, 25, 170, 40).measure();
    const diff = diffPageGeometry(source, current);
    expect(diff.paper).toEqual({ source: "B4 landscape", current: "A4 portrait" });
    expect(diff.columns?.current.columnCount).toBe(1);
    expect(diff.missingFrames).toHaveLength(2);
  });

  it("does not call a frame missing because text runs over its lines", () => {
    const expected = new Sheet(210, 297).paragraph(20, 20, 170, 6).frame(40, 120, 90, 30).measure().frames[0]!;
    // 5mm 下にずれ、上の辺と左の辺に文字が重なった枠。
    const sheet = new Sheet(210, 297).paragraph(20, 20, 170, 6).frame(40, 125, 90, 30).text(30, 124, 110).text(30, 135, 60);
    const page = { ink: sheet.ink, width: sheet.width, height: sheet.height, widthPt: 210 / 25.4 * 72 };
    const found = findExpectedFrame(page, expected);
    near(found!.y - expected.y, cssPx(5), 2);
    near(found!.w, expected.w, 2);
    const blank = new Sheet(210, 297).paragraph(20, 20, 170, 40);
    expect(findExpectedFrame({ ...page, ink: blank.ink }, expected)).toBeNull();
    const current = { ...source, frames: [] };
    expect(diffPageGeometry(source, current, { findFrame: (frame) => frame, isCrossed: () => false })).toEqual({});
    expect(diffPageGeometry(source, current, { findFrame: () => null, isCrossed: () => false }).missingFrames).toHaveLength(2);
  });

  it("reports a frame whose line runs through the text", () => {
    const clean = new Sheet(210, 297).paragraph(20, 20, 170, 6).frame(40, 120, 90, 30).text(44, 128, 60);
    const frame = clean.measure().frames[0]!;
    const page = (sheet: Sheet) => ({ ink: sheet.ink, width: sheet.width, height: sheet.height, widthPt: 210 / 25.4 * 72 });
    expect(countLineCrossings(page(clean), frame)).toBe(0);
    expect(countLineCrossings(page(new Sheet(210, 297).frame(40, 120, 90, 30).text(50, 118.6, 20)), frame)).toBe(5);
    expect(countLineCrossings(page(new Sheet(210, 297).frame(40, 120, 90, 30).text(39, 130, 20)), frame)).toBe(1);
    const diff = diffPageGeometry({ ...source, frames: [frame] }, { ...source, frames: [frame] }, { findFrame: () => null, isCrossed: () => true });
    expect(diff).toEqual({ crossedFrames: [{ current: expect.objectContaining({ x: frame.x, y: frame.y }) }] });
  });

  it("matches a frame that moved, and lists one that has no counterpart", () => {
    const [first, second] = source.frames;
    const current = { ...source, frames: [{ ...first!, y: first!.y + 40 }, second!, { ...second!, y: second!.y + 500 }] };
    const diff = diffPageGeometry(source, current);
    expect(diff.movedFrames).toHaveLength(1);
    expect(diff.movedFrames![0]!.current.y - diff.movedFrames![0]!.source.y).toBe(40);
    expect(diff.extraFrames).toHaveLength(1);
    expect(diff.missingFrames).toBeUndefined();
  });
});
