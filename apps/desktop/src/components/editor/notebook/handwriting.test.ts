// @vitest-environment happy-dom
import { createElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { createInkLine } from "@/lib/notebook-ink";
import type { ResolvedOverlayView } from "../overlay-canvas/view-cache";
import { findWritten, firstWritten, writtenLines, type WrittenSheet } from "./handwriting";
import { usePublishPageView } from "./page-view";

/** A sheet on which each letter was written with two strokes: `a0` and `a1` for the first one. */
const sheet = (text: string, name = "s"): WrittenSheet => {
  const letters = [...text].flatMap((letter, at) => letter === " " ? [] : [at, at]);
  return { text, strokes: letters.map((at, i) => `${name}${at}-${i % 2}`), at: letters };
};
const places = (found: ReturnType<typeof findWritten>, name = "s") => found.map(letters => letters.map(strokes => Number(strokes[0].slice(name.length).split("-")[0])));

describe("words which are written by hand", () => {
  it("are found with the strokes of their letters, however they are spaced, and in either case", () => {
    const written = sheet("AB = 25 と ab=2 5");
    expect(findWritten(written, "ab=25")).toEqual([
      [["s0-0", "s0-1"], ["s1-0", "s1-1"], ["s3-0", "s3-1"], ["s5-0", "s5-1"], ["s6-0", "s6-1"]],
      [["s10-0", "s10-1"], ["s11-0", "s11-1"], ["s12-0", "s12-1"], ["s13-0", "s13-1"], ["s15-0", "s15-1"]],
    ]);
    expect(places(findWritten(written, " ａｂ ＝ "))).toEqual([[0, 1, 3], [10, 11, 12]]);
    expect(places(findWritten(sheet("三角と三角"), "三角"))).toEqual([[0, 1], [3, 4]]);
    for (const none of ["", " ", "角三", "ab.25"]) expect(findWritten(written, none)).toEqual([]);
  });

  it("are looked for as they are typed: no letter has another meaning", () => {
    const signs = "f(x)=[a+b]*{2}^3|$?.\\";
    for (const sign of signs) expect(places(findWritten(sheet(signs), sign)).flat()).toContain(signs.indexOf(sign));
    expect(places(findWritten(sheet("f(x) = x"), "(x)="))).toEqual([[1, 2, 3, 5]]);
  });

  it("have no place where none of their strokes is known", () => {
    const written = { ...sheet("三角形"), at: [0, 0, 0, 0, -1, -1] };
    expect(findWritten(written, "角")).toEqual([]);
    // Only the letters which are known are marked.
    expect(places(findWritten(written, "三角"))).toEqual([[0]]);
  });

  it("have the place which the excerpt of the library shows: the first of them on the first sheet with one", () => {
    const sheets = [sheet("表紙", "a"), sheet("円の面積と三角", "b"), sheet("三角の面積", "c")];
    expect(firstWritten(sheets, "三角 面積")).toEqual([["b2-0", "b2-1"], ["b3-0", "b3-1"]]);
    expect(firstWritten(sheets, "表")).toEqual([["a0-0", "a0-1"]]);
    expect(firstWritten(sheets, "無い")).toBeUndefined();
    // Its own strokes were taken for those of the letter beside it.
    expect(firstWritten([{ text: "11 1", strokes: ["one", "two", "three"], at: [0, 0, 3] }], "1 1")).toEqual([["one", "two"]]);
    expect(firstWritten([{ text: "x12", strokes: ["one", "two"], at: [0, 1] }], "2")).toEqual([["two"]]);
    expect(firstWritten([{ text: "12", strokes: ["line"], at: [-1] }], "2")).toBeUndefined();
  });
});

it("lie in one area for each line in which they were written, wherever their strokes are now", () => {
  const canvas = document.createElement("div"), root = createRoot(document.createElement("div"));
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // From one corner to the other, with a pen which is 2 wide.
  const strokes = { a: [201, 11, 219, 29], b: [231, 15, 249, 16], c: [21, 51, 39, 69], d: [46, 49, 49, 71], e: [53, 61, 61, 61] };
  const view = { shapeById: new Map(Object.entries(strokes).map(([id, [x, y, right, bottom]]) => [id, createInkLine([{ x, y }, { x: right, y: bottom }], "pen", "#111111", 2)])) } as unknown as ResolvedOverlayView;
  function Paper() { usePublishPageView({ current: canvas }, view); return null; }
  act(() => root.render(createElement(Paper)));
  expect(writtenLines(canvas, [["a"], ["b"]])).toEqual([{ left: 196, top: 6, width: 58, height: 28 }]);
  // The word goes on in the line below. The letters there have several strokes, and one of them is gone.
  expect(writtenLines(canvas, [["a"], ["b"], ["c"], ["d", "e", "gone"]])).toEqual([
    { left: 196, top: 6, width: 58, height: 28 }, { left: 16, top: 44, width: 50, height: 32 }]);
  expect(writtenLines(canvas, [["gone"]])).toEqual([]);
  act(() => root.unmount());
});
