import { readFileSync } from "node:fs";
import path from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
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
