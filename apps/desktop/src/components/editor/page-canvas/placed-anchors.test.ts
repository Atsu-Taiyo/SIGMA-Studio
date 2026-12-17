import { describe, expect, it } from "vitest";

import type { MeasuredBlock } from "@/features/drawing";
import type { BuiltUnit } from "@/features/rendering/core";

import { composeFlowMeasurement } from "./incremental-layout";
import { placeBlockAnchors } from "./placed-anchors";

const node = { id: "next", top: 857, bottom: 877, left: 59, width: 240, breakBefore: true };
const unit: BuiltUnit = {
  ...node, id: "body", itemKeys: [], ownLineKeys: [],
  nodes: [{ ...node, unitId: "body", lineKeys: [], columnKey: null }],
};
const built = { units: [unit] };
const plan = {
  unitDisplacements: { body: { dx: 100, dy: -700 } },
  nodeDisplacements: { next: { dx: 202, dy: -100 } },
};
const anchor = { type: "block", blockId: "next", dx: 0, dy: 33 } as const;

function measure(overrides?: Partial<MeasuredBlock>) {
  return composeFlowMeasurement([{
    unitId: unit.id,
    entries: [
      { block: { id: "before", top: 65, left: 59 }, isFlowUnit: true },
      { block: {
        id: "next", top: 87, left: 59, height: 20,
        lines: [{ index: 0, top: 89, left: 64, height: 18 }],
        ...overrides,
      }, isFlowUnit: true },
    ],
  }]);
}

describe("placeBlockAnchors", () => {
  it("applies both model translations to blocks and lines without changing cached DOM measurements", () => {
    const raw = measure();
    const placed = placeBlockAnchors(raw, built, plan, [{ anchor }, { anchor }]);
    expect(placed.rects.get("next")).toEqual({
      id: "next", top: 57, left: 361, height: 20,
      lines: [{ index: 0, top: 59, left: 366, height: 18 }],
    });
    expect(placed.extents.get("next")).toEqual({ top: 57, height: 20 });
    expect(placed.anchorable.map((block) => block.id)).toEqual(["next", "before"]);
    expect(placed.rects.get("before")).toBe(raw.rects.get("before"));
    expect(raw).toEqual(measure());
    expect(placeBlockAnchors(placed, built, plan, [{ anchor }])).toBe(placed);
  });

  it("projects different target blocks once each, including a shared target", () => {
    const raw = measure();
    const first = { ...unit.nodes[0], id: "before", top: 65 };
    const placed = placeBlockAnchors(raw, { units: [{ ...unit, nodes: [first, ...unit.nodes] }] }, {
      ...plan, nodeDisplacements: { ...plan.nodeDisplacements, before: { dx: -100, dy: 734 } },
    }, [{ anchor }, { anchor: { ...anchor, blockId: "before" } }, { anchor }]);
    expect(placed.rects.get("before")).toMatchObject({ left: 59, top: 99 });
    expect(placed.rects.get("next")).toMatchObject({ left: 361, top: 57 });
    expect(placed.anchorable.map((block) => block.id)).toEqual(["next", "before"]);
  });

  it("keeps the original view for absent, hidden, undrawn and incomplete targets", () => {
    const raw = measure();
    const undrawn = measure({ undrawn: true });
    expect(placeBlockAnchors(raw, built, plan, [])).toBe(raw);
    expect(placeBlockAnchors(raw, built, plan, [{ anchor: { type: "page" } }])).toBe(raw);
    expect(placeBlockAnchors(raw, built, plan, [{ anchor, hidden: true }])).toBe(raw);
    expect(placeBlockAnchors(raw, built, plan, [{ anchor: { ...anchor, blockId: "gone" } }])).toBe(raw);
    expect(placeBlockAnchors(undrawn, built, plan, [{ anchor }])).toBe(undrawn);
    expect(placeBlockAnchors(raw, built, { ...plan, nodeDisplacements: {} }, [{ anchor }])).toBe(raw);
  });
});
