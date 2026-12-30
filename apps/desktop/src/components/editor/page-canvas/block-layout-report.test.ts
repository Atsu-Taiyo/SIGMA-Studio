import { describe, expect, it } from "vitest";

import type { MeasuredBlock } from "@/features/drawing";
import { reportBlockLayout } from "./block-layout-report";
import type { SplitBlockLayouts } from "./layout-snapshot";

const NOT_SPLIT: SplitBlockLayouts = { boxFragmentSourceLayouts: {}, boxBlockFragmentLayouts: {} };
const report = (blocks: MeasuredBlock[]) => reportBlockLayout(new Map(blocks.map((block) => [block.id, block])), NOT_SPLIT);

describe("reportBlockLayout", () => {
  it("reports where figures hang from each block of the document", () => {
    expect(report([{ id: "p", left: 490, top: 1149, width: 397, height: 85, anchorTop: 1140, containerId: "q" }]))
      .toEqual([{ id: "p", left: 490, top: 1149, width: 397, height: 85, anchorTop: 1140, containerId: "q" }]);
  });

  it("leaves out blocks the document does not hold or the page does not draw", () => {
    expect(report([
      { id: "placeholder", top: 1, derived: true },
      { id: "folded", top: 1, undrawn: true },
      { id: "p", top: 2 },
    ]).map(({ id }) => id)).toEqual(["p"]);
  });

  it("reports the first and the last piece of a block a column end cuts, and keeps where its anchor hangs", () => {
    const layouts = {
      boxFragmentSourceLayouts: { p: { origin: { x: 66, y: 890, width: 392 }, visibleHeight: 21 } },
      boxBlockFragmentLayouts: { p: [{ x: 492, y: 74, width: 392, height: 22, sourceOffsetY: 21 }] },
    } as unknown as SplitBlockLayouts;
    const [block] = reportBlockLayout(new Map([["p", { id: "p", left: 66, top: 890, width: 392, height: 43 }]]), layouts);

    expect(block).toMatchObject({ left: 66, top: 890, height: 43 });
    expect(block.pieces).toEqual({
      first: { left: 66, top: 890, width: 392, height: 21 },
      last: { left: 492, top: 74, width: 392, height: 22 },
    });
  });
});
