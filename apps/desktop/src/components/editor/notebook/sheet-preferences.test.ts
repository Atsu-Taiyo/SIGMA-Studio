import { describe, expect, it } from "vitest";
import { DEFAULT_SHEET, dragSheet, MIN_SHEET, placeSheet, readSheetPreferences } from "./sheet-preferences";

const screen = { left: 8, top: 90, right: 826, bottom: 1186 };
const inside = (r: { x: number; y: number; width: number; height: number }, b = screen) =>
  r.x >= b.left && r.y >= b.top && r.x + r.width <= b.right && r.y + r.height <= b.bottom;

describe("the part sheet", () => {
  it("starts in the middle and stays whole on the screen", () => {
    expect(inside(placeSheet(undefined, screen))).toBe(true);
    expect(inside(placeSheet({ x: -500, y: 5000, width: 300, height: 200 }, screen))).toBe(true);
    // Turned to landscape, a tall sheet shrinks to the screen.
    const turned = { left: 8, top: 90, right: 1202, bottom: 826 };
    expect(inside(placeSheet({ x: 20, y: 100, width: 700, height: 1000 }, turned), turned)).toBe(true);
  });
  it("moves by the grip and resizes by a corner, never below its smallest size", () => {
    const from = { x: 100, y: 300, width: 400, height: 200 };
    expect(dragSheet(from, "move", 30, -40, screen)).toEqual({ x: 130, y: 260, width: 400, height: 200 });
    expect(dragSheet(from, "se", 50, 20, screen)).toEqual({ x: 100, y: 300, width: 450, height: 220 });
    expect(dragSheet(from, "nw", 1000, 1000, screen)).toEqual({ x: 500 - MIN_SHEET.width, y: 500 - MIN_SHEET.height, ...MIN_SHEET });
    expect(inside(dragSheet(from, "ne", 5000, -5000, screen))).toBe(true);
  });
});

it("reads back only what makes sense", () => {
  expect(readSheetPreferences(null)).toEqual(DEFAULT_SHEET);
  expect(readSheetPreferences("{broken")).toEqual(DEFAULT_SHEET);
  expect(readSheetPreferences(JSON.stringify({ mode: "part", ink: "#22836C", density: 4, rect: { x: 1, y: 2, width: 300, height: 100 }, told: true })))
    .toEqual({ mode: "part", ink: "#22836c", density: 1, rect: { x: 1, y: 2, width: 300, height: 100 }, told: true });
  expect(readSheetPreferences(JSON.stringify({ mode: "x", ink: "red", rect: { x: "a" } }))).toEqual(DEFAULT_SHEET);
});
