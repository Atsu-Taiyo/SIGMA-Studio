import { describe, expect, it } from "vitest";

import {
  isMultiEditorRunSelection,
  resolvePointerSelectionEnds,
  resolveRunEditorAtPoint,
  resolveRunSelectionRanges,
} from "./text-run-selection";

const editors = [
  { unitId: "a", docSize: 40 },
  { unitId: "b", docSize: 50 },
  { unitId: "c", docSize: 20 },
];

describe("resolveRunSelectionRanges", () => {
  it("stays inside one editor", () => {
    expect(resolveRunSelectionRanges(editors, { unitId: "b", pos: 4 }, { unitId: "b", pos: 12 })).toEqual([
      { unitId: "b", from: 4, to: 12 },
    ]);
    expect(isMultiEditorRunSelection([
      { unitId: "b", from: 4, to: 12 },
    ])).toBe(false);
  });

  it("fills intermediate editors when the caret crosses a chunk boundary", () => {
    expect(resolveRunSelectionRanges(editors, { unitId: "a", pos: 30 }, { unitId: "c", pos: 8 })).toEqual([
      { unitId: "a", from: 30, to: 40 },
      { unitId: "b", from: 0, to: 50 },
      { unitId: "c", from: 0, to: 8 },
    ]);
  });

  it("reverses anchor and head into document order", () => {
    expect(resolveRunSelectionRanges(editors, { unitId: "c", pos: 8 }, { unitId: "a", pos: 30 })).toEqual([
      { unitId: "a", from: 30, to: 40 },
      { unitId: "b", from: 0, to: 50 },
      { unitId: "c", from: 0, to: 8 },
    ]);
  });

  it("clamps positions onto the editor's doc", () => {
    expect(resolveRunSelectionRanges(editors, { unitId: "a", pos: -3 }, { unitId: "a", pos: 99 })).toEqual([
      { unitId: "a", from: 0, to: 40 },
    ]);
  });
});

describe("resolveRunEditorAtPoint", () => {
  const stacked = [
    { unitId: "a", rect: { left: 0, right: 100, top: 0, bottom: 40 } },
    { unitId: "b", rect: { left: 0, right: 100, top: 48, bottom: 90 } },
  ];

  it("hits the editor whose rectangle contains the point", () => {
    expect(resolveRunEditorAtPoint(stacked, 10, 10)).toBe("a");
    expect(resolveRunEditorAtPoint(stacked, 10, 60)).toBe("b");
  });

  it("picks the nearer editor when the pointer is in the seam between chunks", () => {
    expect(resolveRunEditorAtPoint(stacked, 10, 42)).toBe("a");
    expect(resolveRunEditorAtPoint(stacked, 10, 46)).toBe("b");
  });

  it("clamps onto the end editors outside the run", () => {
    expect(resolveRunEditorAtPoint(stacked, 10, -4)).toBe("a");
    expect(resolveRunEditorAtPoint(stacked, 10, 120)).toBe("b");
  });

  it("keeps the line's editor when dragging into either side margin", () => {
    for (const x of [-12, 112]) {
      expect(resolveRunEditorAtPoint(stacked, x, 20)).toBe("a");
      expect(resolveRunEditorAtPoint(stacked, x, 60)).toBe("b");
    }
  });

  it("picks the nearest column in a horizontal gap", () => {
    const columns = [
      { unitId: "a", rect: { left: 0, right: 100, top: 0, bottom: 90 } },
      { unitId: "b", rect: { left: 120, right: 220, top: 0, bottom: 90 } },
    ];
    expect(resolveRunEditorAtPoint(columns, 104, 20)).toBe("a");
    expect(resolveRunEditorAtPoint(columns, 116, 20)).toBe("b");
    expect(resolveRunEditorAtPoint(columns, -10, 20)).toBe("a");
    expect(resolveRunEditorAtPoint(columns, 230, 20)).toBe("b");
  });
});

describe("resolvePointerSelectionEnds", () => {
  const order = ["a", "b", "c"];
  const at = (unitId: string, from: number, to = from) => ({ unitId, from, to });

  it.each([
    ["two positions in one editor", at("a", 4), at("a", 9)],
    ["positions in different editors", at("a", 30), at("c", 2)],
    ["a formula at the start", at("a", 4, 5), at("a", 9)],
    ["a formula at the end", at("a", 4), at("a", 9, 10)],
    ["formulas at both ends", at("a", 4, 5), at("b", 9, 10)],
    ["two words (double click and drag)", at("a", 4, 9), at("a", 20, 26)],
    ["a formula and the position right after it", at("a", 4, 5), at("a", 5)],
    ["a formula and the position right before it", at("a", 4), at("a", 4, 5)],
  ])("covers the same range from either end: %s", (_label, first, last) => {
    const forward = resolvePointerSelectionEnds(order, first, last);
    const backward = resolvePointerSelectionEnds(order, last, first);
    expect(forward).toEqual({
      anchor: { unitId: first.unitId, pos: first.from },
      head: { unitId: last.unitId, pos: last.to },
    });
    expect(backward).toEqual({ anchor: forward.head, head: forward.anchor });
  });

  it("follows the pointer when both ends are the same formula", () => {
    const formula = at("a", 4, 5);
    expect(resolvePointerSelectionEnds(order, formula, formula, false))
      .toEqual({ anchor: { unitId: "a", pos: 4 }, head: { unitId: "a", pos: 5 } });
    expect(resolvePointerSelectionEnds(order, formula, formula, true))
      .toEqual({ anchor: { unitId: "a", pos: 5 }, head: { unitId: "a", pos: 4 } });
  });
});
