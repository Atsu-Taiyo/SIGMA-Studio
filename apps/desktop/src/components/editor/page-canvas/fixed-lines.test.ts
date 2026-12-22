import { describe, expect, it } from "vitest";

import type { SigmaBlock } from "@/features/document";
import { resolveShapePosition, type MeasuredBlock } from "@/features/drawing";

import { collectFixedLines, withFixedLineAnchorTops } from "./fixed-lines";

const paragraph = (id: string, line?: { page: number; baselinePx: number }, length = id.length) => ({
  type: "paragraph", id, children: [{ type: "text", text: id }],
  ...(line ? { fixedLine: { length, lines: [{ start: 0, ...line }] } } : {}),
});
const spec = (page: number, baselinePx: number) => ({ lines: [{ page, baselinePx }] });

describe("fixed lines", () => {
  it("groups the fixed paragraphs of a problem under the problem id, and others under their own id", () => {
    const content = [
      paragraph("top", { page: 0, baselinePx: 20 }),
      { type: "problem", id: "q1", tags: [], lead: [], hints: [], solution: [], prompt: [paragraph("a", { page: 0, baselinePx: 50 }), paragraph("free")] },
    ] as unknown as SigmaBlock[];
    const lines = collectFixedLines(content);
    expect([...lines.keys()]).toEqual(["top", "a"]);
    expect(lines.get("top")!.group).toBe("top");
    expect(lines.get("a")!.group).toBe("q1");
  });

  it("does not read a fixed line whose recorded length no longer matches the text", () => {
    const content = [paragraph("edited", { page: 0, baselinePx: 20 }, 3)] as unknown as SigmaBlock[];
    expect(collectFixedLines(content).size).toBe(0);
  });

  it("hangs a figure anchored to a fixed paragraph from the fixed baseline, not the paragraph top", () => {
    const rects = new Map<string, MeasuredBlock>([["a", { id: "a", top: 1158 + 80, left: 30 }], ["b", { id: "b", top: 200, left: 30 }]]);
    const fixedLines = new Map([["a", spec(1, 120)]]);
    const anchored = withFixedLineAnchorTops(rects, fixedLines, { stride: 1158, contentTop: 40 });
    expect(anchored.get("a")!.anchorTop).toBe(1158 + 40 + 120);
    expect(anchored.get("b")!.anchorTop).toBeUndefined();
    const shape = { x: 0, y: 0, anchor: { type: "block" as const, blockId: "a", dx: 5, dy: -10 } };
    expect(resolveShapePosition(shape, anchored).y).toBe(1158 + 40 + 120 - 10);
  });

  it("keeps the paragraph top when the paragraph is not on its fixed page", () => {
    const rects = new Map<string, MeasuredBlock>([["a", { id: "a", top: 80 }]]);
    const anchored = withFixedLineAnchorTops(rects, new Map([["a", spec(1, 120)]]), { stride: 1158, contentTop: 40 });
    expect(anchored).toBe(rects);
  });
});
