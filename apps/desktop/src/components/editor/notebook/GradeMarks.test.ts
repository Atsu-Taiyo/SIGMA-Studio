import { describe, expect, it } from "vitest";
import type { MeasuredBlock } from "@/features/drawing";
import { gradePlaces } from "./GradeMarks";
import type { NamedProblem } from "./grading";

/** A page of A4 with a margin of 64 px at its right, and what stands on it. */
const WIDTH = 794, STRIDE = 1155;
const problem = (id: string) => ({ node: { type: "problem", id }, name: id }) as unknown as NamedProblem;
const at = (id: string, top: number, more: Partial<MeasuredBlock> = {}): MeasuredBlock => ({ id, top, left: 64, width: 666, height: 40, ...more });
/** Two columns with 30 px between them. */
const left = { left: 64, width: 318 }, right = { left: 412, width: 318 };
const places = (ids: string[], blocks: MeasuredBlock[], more: Partial<Parameters<typeof gradePlaces>[2]> = {}) =>
  gradePlaces(ids.map(problem), blocks, { width: WIDTH, stride: STRIDE, scale: 1, ...more }).map(({ problem, left, top, form }) => [problem.node.id, form, left, top]);

describe("where the button of a problem lies", () => {
  it("is in the margin beside its first line, so far from the text on the screen at every zoom", () => {
    expect(places(["a", "b"], [at("a", 100), at("words", 140), at("b", 1300)])).toEqual([["a", "word", 734, 100], ["b", "word", 734, 1300]]);
    expect(places(["a"], [at("a", 100)], { scale: 2 })).toEqual([["a", "word", 732, 100]]);
  });
  it("is an icon in the middle where there is no room for its word: beside a paper which is drawn small, and between two columns", () => {
    expect(places(["a"], [at("a", 100)], { scale: .9 })).toEqual([["a", "icon", 762, 100]]);
    expect(places(["a", "b"], [at("a", 100, left), at("b", 100, right)])).toEqual([["a", "icon", 397, 100], ["b", "word", 734, 100]]);
  });
  it("has all the room up to the edge of the paper where nothing stands in the other column of its page", () => {
    expect(places(["a", "b"], [at("a", 100, left), at("b", STRIDE + 100, left), at("other", STRIDE + 700, right)])).toEqual([["a", "word", 386, 100], ["b", "icon", 397, STRIDE + 100]]);
  });
  it("keeps clear of a name which the editor shows between the columns, at the side where it is nearer", () => {
    const blocks = [at("a", 100, left), at("b", 100, right)], name = (top: number) => [{ left: 384, top, width: 26, height: 14 }];
    expect(places(["a"], blocks, { names: name(110) })).toEqual([["a", "icon", 397, 86]]);
    expect(places(["a"], blocks, { names: name(98) })).toEqual([["a", "icon", 397, 112]]);
    expect(places(["a"], blocks, { names: name(300) })).toEqual([["a", "icon", 397, 100]]);
    // Those of the other column are not in its way.
    expect(places(["a"], blocks, { names: [{ left: 740, top: 100, width: 40, height: 14 }] })).toEqual([["a", "icon", 397, 100]]);
  });
  it("is nowhere for a problem which is not drawn, nor on a paper which is too small to write on", () => {
    expect(places(["a", "gone"], [at("a", 100, { undrawn: true })])).toEqual([]);
    expect(places(["a"], [at("a", 100)], { scale: .3 })).toEqual([]);
  });
});
