import { describe, expect, it } from "vitest";

import { estimateInlineLines, estimateMathExtent } from "./inline-extent-estimate";

const heights = (children: Parameters<typeof estimateInlineLines>[0], width = 400) =>
  estimateInlineLines(children, width, { lineHeight: 1.78 }).map((line) => Math.round(line.heightPx * 10) / 10);

describe("estimateInlineLines", () => {
  it("wraps by the width the characters are drawn at, in the size they are set in", () => {
    const text = "あ".repeat(30);
    expect(heights([{ type: "text", text }])).toEqual([28.5, 28.5]);
    // 9pt = 12px: 30 字は 360px で 1 行に収まる。
    expect(heights([{ type: "text", text, fontSize: 9 }])).toEqual([21.4]);
    expect(heights([{ type: "text", text: "a".repeat(30) }])).toEqual([28.5]);
  });

  it("starts a new line at a line break and gives an empty paragraph one line", () => {
    expect(heights([{ type: "text", text: "一\n二" }])).toHaveLength(2);
    expect(heights([])).toEqual([28.5]);
  });

  it("makes only the line that holds a tall formula taller", () => {
    const lines = heights([
      { type: "mathInline", id: "m", tex: String.raw`\sum_{k=1}^{n} k`, display: "inline" },
      { type: "text", text: "あ".repeat(40) },
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBeGreaterThan(40);
    expect(lines[1]).toBe(28.5);
  });
});

describe("estimateMathExtent", () => {
  it("counts the glyphs a formula draws, not the length of its commands", () => {
    expect(estimateMathExtent(String.raw`\overrightarrow{AB}`).width).toBeCloseTo(estimateMathExtent("AB").width);
    expect(estimateMathExtent(String.raw`\frac{a}{b}`).width).toBeLessThan(1);
    expect(estimateMathExtent(String.raw`\mathrm{log}\, x`).width).toBeLessThan(3);
  });

  it("stacks the rows of cases and matrices", () => {
    const rows = estimateMathExtent(String.raw`\begin{cases}x=1\\y=2\end{cases}`);
    expect(rows.height).toBeCloseTo(3);
    expect(rows.width).toBeLessThan(5);
  });

  it.each(["", "{", "}", "\\", String.raw`\frac`, String.raw`\frac{a`, "x^", String.raw`\begin{cases}`, String.raw`\sqrt[3`, "a}b"])(
    "ends on a broken formula: %j",
    (tex) => {
      const { width, height } = estimateMathExtent(tex);
      expect(Number.isFinite(width) && width > 0).toBe(true);
      expect(height).toBeGreaterThanOrEqual(1);
    },
  );
});
