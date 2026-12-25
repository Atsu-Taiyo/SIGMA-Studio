import { describe, expect, it } from "vitest";
import { bringSheet, changeSheet, DEFAULT_SHEET, dragSheet, edgeAt, leaveSheet, MIN_SHEET, noteSheet, placeSheet, putAwaySheet, readSheetPreferences, takeOutSheet, type SheetPaper } from "./sheet-preferences";

/** Two pages, as large on the screen as on the paper, and half as large. A board has no edges. */
const pages: SheetPaper = { scale: 1, edges: { width: 794, height: 2270 } }, half: SheetPaper = { ...pages, scale: .5 }, board: SheetPaper = { scale: 1 };
const sight = { x: 0, y: 1000, width: 794, height: 900 };

describe("where the part sheet lies on the paper", () => {
  it("comes to the middle of what is seen, and leaves room beside it to scroll", () => {
    expect(bringSheet({ sight, paper: pages })).toEqual({ x: 117, y: 1330, width: 560, height: 240 });
    // As large on the screen when the paper is small there.
    expect(bringSheet({ sight: { x: -400, y: 0, width: 1600, height: 1800 }, paper: { scale: .5 } })).toEqual({ x: -160, y: 660, width: 1120, height: 480 });
    // A narrow window.
    expect(bringSheet({ sight: { x: 0, y: 0, width: 300, height: 600 }, paper: board })).toEqual({ x: 24, y: 180, width: 252, height: 240 });
  });
  it("stays where it was left as long as it is seen there, and else comes with its size", () => {
    const left = { x: 40, y: 1100, width: 300, height: 100 }, size = { width: left.width, height: left.height };
    expect(bringSheet({ left, size, sight, paper: pages })).toEqual(left);
    // 44 of it are enough to take hold of it, whatever the zoom.
    expect(bringSheet({ left: { ...left, y: 944 }, size, sight, paper: pages }).y).toBe(944);
    expect(bringSheet({ left: { ...left, y: 943 }, size, sight, paper: pages })).toEqual({ x: 247, y: 1400, ...size });
    // It comes no smaller than a finger can hold.
    expect(bringSheet({ left: { ...left, y: 944 }, size, sight, paper: half })).toEqual({ x: 247, y: 1378, width: 300, height: 2 * MIN_SHEET.height });
  });
  it("stays whole on the pages, also when they get fewer, and a board has no end", () => {
    const over = { x: 600, y: 2200, width: 400, height: 200 }, tall = { x: -9, y: 5, width: 900, height: 2000 };
    expect(placeSheet(over, pages)).toEqual({ x: 394, y: 2070, width: 400, height: 200 });
    expect(placeSheet(tall, { scale: 1, edges: { width: 794, height: 1123 } })).toEqual({ x: 0, y: 0, width: 794, height: 1123 });
    expect(placeSheet(over, board)).toEqual(over);
  });
});

describe("a hand on the part sheet", () => {
  const from = { x: 100, y: 300, width: 400, height: 200 };
  it("has hold of a corner, a side or the sheet itself, and of nothing beside it", () => {
    const at = (x: number, y: number, rect = from) => edgeAt(rect, { x, y }, 22);
    expect([at(300, 400), at(123, 323), at(121, 321), at(78, 278), at(499, 301), at(79, 500), at(521, 521)]).toEqual(["move", "move", "nw", "nw", "ne", "sw", "se"]);
    expect([at(300, 279), at(300, 521), at(101, 400), at(520, 400)]).toEqual(["n", "s", "w", "e"]);
    expect([at(77, 400), at(300, 523), at(77, 277)]).toEqual([undefined, undefined, undefined]);
    // The smallest one is not all sides.
    const small = { x: 0, y: 0, width: 60, height: 36 };
    expect([at(30, 18, small), at(16, 10, small), at(14, 8, small)]).toEqual(["move", "move", "nw"]);
  });
  it("moves it, or pulls its sides, and the others stay", () => {
    expect(dragSheet(from, "move", 30, -40, pages)).toEqual({ x: 130, y: 260, width: 400, height: 200 });
    expect(dragSheet(from, "se", 50, 20, pages)).toEqual({ x: 100, y: 300, width: 450, height: 220 });
    expect(dragSheet(from, "nw", 50, 20, pages)).toEqual({ x: 150, y: 320, width: 350, height: 180 });
    expect(dragSheet(from, "n", 50, 20, pages)).toEqual({ x: 100, y: 320, width: 400, height: 180 });
    expect(dragSheet(from, "e", 50, 20, pages)).toEqual({ x: 100, y: 300, width: 450, height: 200 });
  });
  it("never makes it smaller than a finger can hold, or larger than the pages", () => {
    expect(dragSheet(from, "nw", 1000, 1000, pages)).toEqual({ x: 500 - MIN_SHEET.width, y: 500 - MIN_SHEET.height, ...MIN_SHEET });
    // As small on the screen: twice that on paper which is half as large there.
    expect(dragSheet(from, "se", -1000, -1000, half)).toEqual({ ...from, width: 2 * MIN_SHEET.width, height: 2 * MIN_SHEET.height });
    // Already smaller, after the paper was zoomed out, it does not jump.
    const small = { x: 0, y: 0, width: 130, height: 80 };
    expect(dragSheet(small, "se", -10, -10, half)).toEqual(small);
    expect(dragSheet(from, "ne", 5000, -5000, pages)).toEqual({ x: 100, y: 0, width: 694, height: 500 });
    expect(dragSheet(from, "sw", -5000, 5000, pages)).toEqual({ x: 0, y: 300, width: 500, height: 1970 });
    expect(dragSheet(from, "move", 5000, 5000, pages)).toEqual({ x: 394, y: 2070, width: 400, height: 200 });
    expect(dragSheet(from, "nw", -5000, -5000, board)).toEqual({ x: -4900, y: -4700, width: 5400, height: 5200 });
  });
});

it("is out on one note and not on another, and comes back to its place there", () => {
  changeSheet({ mode: "part" });
  takeOutSheet("a", sight, pages);
  expect([noteSheet("a").out, noteSheet("b").out]).toEqual([true, false]);
  leaveSheet("a", { x: 10, y: 1500, width: 200, height: 90 });
  putAwaySheet("a");
  expect(noteSheet("a").out).toBe(false);
  takeOutSheet("a", sight, pages);
  expect(noteSheet("a")).toEqual({ out: true, rect: { x: 10, y: 1500, width: 200, height: 90 } });
  // The other note gets the size alone.
  takeOutSheet("b", sight, pages);
  expect(noteSheet("b")).toEqual({ out: true, rect: { x: 297, y: 1405, width: 200, height: 90 } });
  // Scrolled away meanwhile, it comes to what is seen.
  putAwaySheet("a");
  takeOutSheet("a", { ...sight, y: 0 }, pages);
  expect(noteSheet("a").rect).toEqual({ x: 297, y: 405, width: 200, height: 90 });
});

it("reads back only what makes sense", () => {
  expect(readSheetPreferences(null)).toEqual(DEFAULT_SHEET);
  expect(readSheetPreferences("{broken")).toEqual(DEFAULT_SHEET);
  const left = { note: "a", x: -1, y: 2, width: 300, height: 100 };
  expect(readSheetPreferences(JSON.stringify({ mode: "part", ink: "#22836C", density: 4, left, told: true })))
    .toEqual({ mode: "part", ink: "#22836c", density: 1, left, told: true });
  // A place on the screen, as it was kept before, says nothing about the paper.
  expect(readSheetPreferences(JSON.stringify({ mode: "x", ink: "red", rect: { x: 1, y: 2, width: 300, height: 100 }, left: { ...left, note: 1 } }))).toEqual(DEFAULT_SHEET);
});
