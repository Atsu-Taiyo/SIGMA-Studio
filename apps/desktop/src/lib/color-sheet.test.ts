import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { INK_COLORS } from "@/components/editor/notebook/ink-preferences";
import { DEFAULT_SHEET } from "@/components/editor/notebook/sheet-preferences";
import {
  blend, contrast, over, parseColor, seenThrough, sheetLayers, sheetLook, throughSheet, type Color, type Sheet,
} from "./color-sheet";

const WHITE = parseColor("#ffffff");
/** As a sheet first comes. */
const DENSITY = DEFAULT_SHEET.density;
const RED: Sheet = { ink: "#ce4751", density: DENSITY };
const GREEN: Sheet = { ink: "#22836c", density: DENSITY };
const BLUE: Sheet = { ink: "#255fd7", density: DENSITY };
/** A highlighter is multiplied onto the page at 37 %. */
const marker = (hex: string) => over(parseColor(hex), 0.37, WHITE);

/** Red in what is brought in: printed and scanned pages, photographs of a notebook. */
const IMPORTED: Record<string, Color> = {
  "PDF red #ff0000": parseColor("#ff0000"),
  "PDF red #e60012": parseColor("#e60012"),
  "PDF red #d7000f": parseColor("#d7000f"),
  "PDF dark red #c00000": parseColor("#c00000"),
  "Scanned red on cream": parseColor("#d9443e"),
  "Photo red pen": parseColor("#c8403c"),
  "Photo red pen in shade": parseColor("#b0382f"),
  "Photo orange pen": parseColor("#e0782a"),
  "Photo pink marker": parseColor("#f2a3b8"),
  "Cream paper of a photo": parseColor("#f1ece0"),
  "Photo grey paper in shade": parseColor("#d4cfc7"),
  "Photo black pen": parseColor("#2b2b2e"),
  "Photo blue pen": parseColor("#2b4aa0"),
};

function samples(): [string, Color][] {
  return [
    ...INK_COLORS.pen.map(hex => ["pen " + hex, parseColor(hex)] as [string, Color]),
    ...INK_COLORS.highlighter.map(hex => ["marker " + hex, marker(hex)] as [string, Color]),
    ...Object.entries(IMPORTED),
  ];
}
const paperOf = (sheet: Sheet) => throughSheet(WHITE, sheetLayers(sheetLook(sheet)));
const seen = (sheet: Sheet, color: Color) => contrast(throughSheet(color, sheetLayers(sheetLook(sheet))), paperOf(sheet));

describe("the layers do what the sheet means", () => {
  it("match the closed form within a step of the screen", () => {
    for (const sheet of [RED, GREEN, BLUE, { ink: "#8a55bc", density: 0.4 }, { ink: "#d97b1f", density: 0.7 }]) {
      const look = sheetLook(sheet), layers = sheetLayers(look);
      for (let i = 0; i <= 255; i += 5) for (const base of [[i, 0, 0], [0, i, 0], [0, 0, i], [i, i, i], [i, 255 - i, 128]]) {
        const color = { r: base[0] / 255, g: base[1] / 255, b: base[2] / 255 };
        const screen = throughSheet(color, layers), meant = seenThrough(color, look);
        for (const k of ["r", "g", "b"] as const) expect(Math.abs(screen[k] - meant[k])).toBeLessThan(6 / 255);
      }
    }
  });
  it("leave the paper the sheet's color and black black", () => {
    for (const sheet of [RED, GREEN, BLUE]) {
      const look = sheetLook(sheet);
      expect(contrast(paperOf(sheet), look.tint)).toBeLessThan(1.02);
      expect(contrast(throughSheet(parseColor("#000000"), sheetLayers(look)), parseColor("#000000"))).toBe(1);
    }
  });
  it("keep the W3C blend modes", () => {
    const c = { r: 0.8, g: 0.3, b: 0.1 };
    expect(blend("multiply", c, { r: 0.5, g: 1, b: 0 })).toEqual({ r: 0.4, g: 0.3, b: 0 });
    expect(blend("color-dodge", c, { r: 0.5, g: 0.5, b: 1 })).toEqual({ r: 1, g: 0.6, b: 1 });
    expect(blend("color-burn", c, { r: 0.5, g: 0.5, b: 0.5 }).r).toBeCloseTo(0.6);
    const tinted = blend("color", c, { r: 1, g: 0, b: 0 });
    expect(0.3 * tinted.r + 0.59 * tinted.g + 0.11 * tinted.b).toBeCloseTo(0.3 * 0.8 + 0.59 * 0.3 + 0.11 * 0.1);
  });
});

describe("the red sheet", () => {
  it("hides every red, orange and pink of the app", () => {
    for (const hex of ["#ce4751", "#d97b1f", "#d6569b"]) expect(seen(RED, parseColor(hex)), hex).toBeLessThanOrEqual(1.1);
    for (const hex of ["#fc849e", "#f8994e", "#ffcb16"]) expect(seen(RED, marker(hex)), hex).toBeLessThanOrEqual(1.1);
  });
  it("keeps black, grey, blue and green readable", () => {
    for (const hex of ["#1e263b", "#7b8190", "#255fd7", "#22836c", "#2a9bc4"]) expect(seen(RED, parseColor(hex)), hex).toBeGreaterThanOrEqual(4.5);
  });
  it("hides red that is printed or photographed", () => {
    for (const name of ["PDF red #ff0000", "PDF red #e60012", "PDF red #d7000f", "Scanned red on cream", "Photo red pen", "Photo orange pen", "Photo pink marker"])
      expect(seen(RED, IMPORTED[name]), name).toBeLessThanOrEqual(1.1);
    for (const name of ["Photo black pen", "Photo blue pen"]) expect(seen(RED, IMPORTED[name]), name).toBeGreaterThanOrEqual(4.5);
  });
  it("hides red ink at every density, and keeps black readable", () => {
    for (const density of [0, 0.3, 0.6, 1]) {
      const sheet = { ...RED, density };
      expect(seen(sheet, parseColor("#ce4751"))).toBeLessThanOrEqual(1.1);
      expect(seen(sheet, parseColor("#1e263b"))).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("a sheet of another color hides ink of its own color", () => {
  it.each([["green", GREEN, "#22836c", ["#1e263b"]], ["blue", BLUE, "#255fd7", ["#1e263b", "#ce4751", "#22836c"]]] as const)(
    "%s", (_, sheet, hidden, kept) => {
      expect(seen(sheet, parseColor(hidden))).toBeLessThanOrEqual(1.1);
      for (const hex of kept) expect(seen(sheet, parseColor(hex)), hex).toBeGreaterThanOrEqual(4.5);
    });
  it("keeps black readable on the deepest sheet of every color", () => {
    for (const ink of INK_COLORS.pen.slice(1)) expect(seen({ ink, density: 1 }, parseColor("#1e263b")), ink).toBeGreaterThanOrEqual(4.5);
  });
  it("for any pen color chosen", () => {
    for (const ink of INK_COLORS.pen.slice(1)) expect(seen({ ink, density: 0.8 }, parseColor(ink)), ink).toBeLessThanOrEqual(1.1);
  });
});

// The table for the report: COLOR_SHEET_TABLE=path pnpm vitest run src/lib/color-sheet.test.ts
it.runIf(!!process.env.COLOR_SHEET_TABLE)("writes the contrast table", () => {
  const sheets = { red: RED, green: GREEN, blue: BLUE };
  const verdict = (c: number) => c <= 1.1 ? "消える" : c >= 4.5 ? "読める" : "中間";
  const rows = samples().map(([name, color]) => "| " + name + " | " + Object.values(sheets).map(sheet => {
    const c = seen(sheet, color);
    return c.toFixed(2) + " " + verdict(c);
  }).join(" | ") + " |");
  writeFileSync(process.env.COLOR_SHEET_TABLE!, ["| 色 | 赤シート | 緑シート | 青シート |", "|---|---|---|---|", ...rows].join("\n") + "\n");
});
