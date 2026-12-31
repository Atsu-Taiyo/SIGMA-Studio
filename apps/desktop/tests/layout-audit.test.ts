import { readFileSync } from "node:fs";
import path from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { checkOverflow, checkOverlap, coverage, EDGE_COVERAGE, setAsideCrossedText, type Picture } from "./layout-audit/box-checks";
import type { BoxMeasurement } from "./layout-audit/box-measure";
import { comparePageTextPositions, type EditorTextRun, type PdfTextItem } from "./electron/pdf-parity-metrics";
import { boxCaseArbitrary, manualBreakIds, shapeOf, toMaterial, type BoxCase } from "./layout-audit/box-case";
import { readScreenRules, REPO_ROOT } from "./layout-audit/design-rules";
import { findingId, mergeFindings, type Finding } from "./layout-audit/findings";

/** The pure parts of the layout audit (`tests/layout-audit/`); the detectors themselves run in the app. */
describe("the rules the screen detector reads", () => {
  it("comes from DESIGN.md and the lint rules, not from the detector", () => {
    const rules = readScreenRules();
    expect(rules.fontSizes).toEqual([10, 11, 12, 13, 14, 16, 18, 20, 22]);
    expect(rules.spacingTokens).toMatchObject({ xs: 4, sm: 8, md: 12, lg: 16, xl: 24 });
    expect(rules.buttonHeights).toEqual({ xs: 24, sm: 30, md: 34, lg: 40 });
    expect(rules.searchFieldHeights).toEqual({ sm: 34, md: 36, lg: 42 });
    expect(rules.dialogWidths).toEqual({ sm: 480, md: 640, lg: 840, xl: 1040 });
    expect(rules.iconSizes).toEqual([14, 16, 18]);
    expect(rules.emptyStateIconPx).toBe(24);
    expect(rules.spacingHairlinePx).toBe(2);
    expect(rules.opticalPx).toBe(2);
  });

  it("stops when DESIGN.md no longer says a number it reads", () => {
    const design = readFileSync(path.join(REPO_ROOT, "DESIGN.md"), "utf8");
    expect(() => readScreenRules(design.replace("高さは `sm` 30px", "高さは `small` 30px"))).toThrow(/Button heights/);
  });
});

describe("finding ids", () => {
  const finding = (where: string, value: number): Finding => ({
    id: findingId("screen", "font-size-scale", "div.panel > span"), detector: "screen", rule: "font-size-scale", severity: "low",
    summary: "", signature: "div.panel > span", source: "", occurrences: [{ where, title: where, measure: { property: "font-size", value, expected: [12], deviation: Math.abs(value - 12), unit: "px" } }],
  });

  it("are the same for the same rule and signature, whatever the run", () => {
    expect(findingId("screen", "overlap", "a > b")).toBe(findingId("screen", "overlap", "a > b"));
    expect(findingId("screen", "overlap", "a > b")).not.toBe(findingId("screen", "overlap", "a > c"));
    expect(findingId("box", "overlap", "a > b")).not.toBe(findingId("screen", "overlap", "a > b"));
  });

  it("merge one bug seen on several screens into one finding, worst first", () => {
    const merged = mergeFindings([finding("settings", 11.5), finding("editor", 15), finding("settings", 11.5)]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.occurrences.map((occurrence) => occurrence.where)).toEqual(["editor", "settings"]);
  });
});

describe("generated box materials", () => {
  it("are materials the app accepts", () => {
    fc.assert(fc.property(boxCaseArbitrary, (model) => {
      const material = toMaterial(model);
      expect(() => parseSigmaDocument(material)).not.toThrow();
      const ids = JSON.stringify(material).match(/"id":"[^"]+"/g) ?? [];
      expect(new Set(ids).size).toBe(ids.length);
    }), { numRuns: 200, seed: 7 });
  });

  it("keep manual breaks on body blocks only and name them for the pagination audit", () => {
    const model: BoxCase = { pageHeightMm: 120, columns: 1, items: [
      { kind: "para", parts: [{ kind: "text", chars: 5 }] },
      { kind: "box", style: "fancybox", title: false, pageBreak: true, children: [{ kind: "para", parts: [{ kind: "frac" }] }] },
    ] };
    const material = toMaterial(model);
    expect(manualBreakIds(material)).toEqual([material.content[1]!.id]);
    expect(shapeOf(model)).toBe("1col[p(t),box:fancybox[p(f)]!]");
  });

  it("give the same material for the same model", () => {
    fc.assert(fc.property(boxCaseArbitrary, (model) => {
      expect(JSON.stringify(toMaterial(model))).toBe(JSON.stringify(toMaterial(structuredClone(model))));
    }), { numRuns: 50, seed: 11 });
  });
});

describe("the box detector's checks", () => {
  const paper = (width: number, height: number): Picture => ({ width, height, rgba: new Uint8ClampedArray(width * height * 4).fill(255) });
  const paint = (picture: Picture, x: number, y: number, value: number) => {
    const offset = (y * picture.width + x) * 4;
    picture.rgba.set([value, value, value, 255], offset);
  };

  it("sees the PDF's thin grey dashes as a drawn line, and blank paper as none", () => {
    const picture = paper(100, 20);
    for (let x = 0; x < 100; x += 1) if (x % 6 < 3) paint(picture, x, 10, 168);
    expect(coverage(picture, { axis: "y", at: 10, from: 0, to: 100 })).toBeGreaterThanOrEqual(EDGE_COVERAGE.dashed);
    expect(coverage(paper(100, 20), { axis: "y", at: 10, from: 0, to: 100 })).toBe(0);
    // A pale frame (#e6e6e6 on white) is only 25 darker than the paper; anti-aliasing leaves 231.
    const pale = paper(100, 20);
    for (let x = 0; x < 100; x += 1) paint(pale, x, 10, 231);
    expect(coverage(pale, { axis: "y", at: 10, from: 0, to: 100 }, [230, 230, 230])).toBeGreaterThan(EDGE_COVERAGE.solid);
  });

  it("reads the paper beside a double frame's edge, not its other line", () => {
    // A doublebox's closing edge at y=20 with its inner line 5px inside, where the paper sample on
    // that side lands. A figure's dark border below adds a few more dark samples.
    const double = (outer: boolean) => {
      const picture = paper(100, 40);
      for (let x = 0; x < 100; x += 1) {
        paint(picture, x, 15, 17);
        if (outer) paint(picture, x, 20, 17);
      }
      for (let x = 40; x < 44; x += 1) paint(picture, x, 25, 17);
      return picture;
    };
    expect(coverage(double(true), { axis: "y", at: 20, from: 0, to: 100 }, [0, 0, 0])).toBeGreaterThan(EDGE_COVERAGE.solid);
    // Only the inner line drawn: the closing edge is still missing.
    expect(coverage(double(false), { axis: "y", at: 20, from: 0, to: 100 }, [0, 0, 0])).toBe(0);
  });

  it("keeps one formula wider than its column apart from overflow, as a low known limit", () => {
    const measurement: BoxMeasurement = {
      pageCount: 1, zoom: 1, frames: [],
      page: { width: 600, height: 800, content: { left: 50, right: 550, top: 50, bottom: 750 }, columns: [{ left: 50, right: 550 }] },
      items: [
        { kind: "math", page: 0, x: 60, y: 100, width: 700, height: 20, frames: [], blockId: "p", text: "math" },
        { kind: "text", page: 0, x: 60, y: 130, width: 520, height: 20, frames: [], blockId: "p", text: "文" },
        // Narrower than the column, wider than its indented line.
        { kind: "math", page: 0, x: 100, y: 160, width: 460, height: 20, frames: [], blockId: "li", text: "math", room: 440 },
      ],
    };
    const issues = checkOverflow(measurement);
    expect(issues.map((issue) => [issue.kind, issue.severity])).toEqual([["formula-wider-than-column:math", "low"], ["past-page-right:text", "high"], ["formula-wider-than-column:math", "low"]]);
    expect(issues[0]!.deviation).toBe(200);
  });

  it("measures a line against the piece of its frame in its own column when the frame continues in the next column", () => {
    // Two columns; a framed problem cut at the left column's foot goes on at the top of the right one,
    // so its two pieces on the page share the same y band (nightly B-content-overflow-96f937582e).
    const side = { width: 1, style: "solid", color: "rgb(0, 0, 0)" };
    const piece = (left: number, right: number) => ({
      key: "q1:prompt", label: "q1", page: 0, visTop: 60, visBottom: 300, top: 60, bottom: 300, left, right,
      sides: { top: side, right: side, bottom: side, left: side }, radius: 0,
    });
    const line = (x: number, width: number, text: string) => ({ kind: "text" as const, page: 0, x, y: 100, width, height: 20, frames: ["q1:prompt"], blockId: "p", text });
    const measurement = (items: BoxMeasurement["items"]): BoxMeasurement => ({
      pageCount: 1, zoom: 1, page: { width: 700, height: 400, content: { left: 50, right: 650, top: 50, bottom: 350 }, columns: [{ left: 50, right: 330 }, { left: 345, right: 650 }] },
      frames: [piece(50, 326.8), piece(348, 640)], items,
    });
    expect(checkOverflow(measurement([line(60, 250, "左の段の行"), line(360, 250, "右の段の行")]))).toEqual([]);
    // A line that really crosses its own piece's right line is still reported against that piece.
    const crossing = checkOverflow(measurement([line(360, 285, "はみ出す行")]));
    expect(crossing.map((issue) => [issue.kind, issue.value, issue.expected])).toEqual([["past-frame-right:text", 645, 639]]);
  });

  it("sets PDF text aside only where a formula wider than its column is drawn over it", () => {
    // A 300px formula from the left column (50–200) runs over the right column's line, which the PDF
    // writes in two pieces; the formula's glyph between them breaks the match (nightly B-pdf-parity-ef2a38f280).
    const measurement: BoxMeasurement = {
      pageCount: 1, zoom: 1, frames: [],
      page: { width: 450, height: 400, content: { left: 50, right: 400, top: 50, bottom: 350 }, columns: [{ left: 50, right: 200 }, { left: 250, right: 400 }] },
      items: [
        { kind: "math", page: 0, x: 50, y: 100, width: 300, height: 20, frames: [], blockId: "m", text: "math", room: 150 },
        { kind: "text", page: 0, x: 250, y: 100, width: 80, height: 20, frames: [], blockId: "t", text: "最大値と" },
        { kind: "text", page: 0, x: 250, y: 140, width: 80, height: 20, frames: [], blockId: "u", text: "軸を求め" },
      ],
    };
    const overlaps = checkOverlap(measurement);
    expect(overlaps.map((issue) => [issue.kind, issue.severity])).toEqual([["formula-wider-than-column:math+text", "low"]]);

    const run = (str: string, y: number): EditorTextRun => ({ pageIndex: 0, str, x: 250, top: y, bottom: y + 20, width: 80, height: 20, baselineY: y + 16, source: "body" });
    const item = (str: string, x: number, y: number): PdfTextItem => ({ pageIndex: 0, str, x, baselineY: y + 16, width: 20 * str.length, height: 16, fontName: "f" });
    const formula: EditorTextRun = { ...run("+", 100), x: 285, width: 10, source: "math" };
    const runs = [run("最大値と", 100), formula, run("軸を求め", 140)];
    const crossed = [item("最大", 250, 100), item("+", 285, 100), item("値と", 290, 100)];
    const drawn = comparePageTextPositions(0, runs, [...crossed, item("軸を求め", 250, 140)]);
    expect(drawn.unmatchedCount).toBe(1);
    const aside = setAsideCrossedText(drawn, overlaps);
    expect(aside.textDiff).toMatchObject({ unmatchedCount: 0, unmatchedSamples: [], charCountMismatches: [] });
    expect(aside.issues.map((issue) => [issue.rule, issue.kind, issue.severity, issue.value])).toEqual([["pdf-parity", "formula-wider-than-column:unmatched-text", "low", 1]]);

    // A line the formula does not cross, missing from the PDF, stays unmatched.
    const missing = setAsideCrossedText(comparePageTextPositions(0, runs, crossed), overlaps);
    expect(missing.textDiff).toMatchObject({ unmatchedCount: 1, unmatchedSamples: ["body:軸を求め"] });
    // So does crossed text the PDF really lacks.
    const lost = setAsideCrossedText(comparePageTextPositions(0, runs, [item("+", 285, 100), item("軸を求め", 250, 140)]), overlaps);
    expect(lost.textDiff).toMatchObject({ unmatchedCount: 1, unmatchedSamples: ["body:最大値と"] });
    expect(lost.issues).toEqual([]);
    // Without such a formula nothing is set aside.
    expect(setAsideCrossedText(drawn, [])).toEqual({ textDiff: drawn, issues: [] });
  });
});
