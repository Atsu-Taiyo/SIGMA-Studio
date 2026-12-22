import { describe, expect, it } from "vitest";
import type { SigmaBlock } from "@/features/document";
import { followText } from "./text-positions";

const p = (id: string, text: string, ...more: object[]) => ({ type: "paragraph", id, children: [{ type: "text", text }, ...more] }) as SigmaBlock;
const at = (before: SigmaBlock[], after: SigmaBlock[], blockId: string, offset: number) => {
  const to = followText(before, after)({ blockId, offset });
  return to && [to.blockId, to.offset, ...(to.removed ? ["removed"] : [])];
};
const a = p("a", "はじめの段落"), b = p("b", "極限を調べて、式を確かめる"), c = p("c", "終わり");

describe("following a character through an edit", () => {
  it("goes to the new paragraph when the text before it is split off", () => {
    const after = [a, p("b", "極限を調べて、"), p("n", "式を確かめる"), c];
    expect(at([a, b, c], after, "b", 2)).toEqual(["b", 2]);
    expect(at([a, b, c], after, "b", 7)).toEqual(["n", 0]);
    expect(at([a, b, c], after, "b", 10)).toEqual(["n", 3]);
    expect(at([a, b, c], after, "c", 1)).toEqual(["c", 1]);
    // Undo joins them again.
    expect(at(after, [a, b, c], "n", 3)).toEqual(["b", 10]);
  });
  it("goes along when the editor keeps the old name on the second half", () => {
    const after = [a, p("n", "極限を調べて、"), p("b", "式を確かめる"), c];
    expect(at([a, b, c], after, "b", 2)).toEqual(["n", 2]);
    expect(at([a, b, c], after, "b", 10)).toEqual(["b", 3]);
  });
  it("joins the previous paragraph", () => {
    const after = [p("a", "はじめの段落極限を調べて、式を確かめる"), c];
    expect(at([a, b, c], after, "b", 0)).toEqual(["a", 6]);
    expect(at([a, b, c], after, "b", 10)).toEqual(["a", 16]);
    expect(at([a, b, c], after, "a", 3)).toEqual(["a", 3]);
  });
  it("moves with typed text, and with a block dragged elsewhere", () => {
    expect(at([a, b], [a, p("b", "まず極限を調べて、式を確かめる")], "b", 7)).toEqual(["b", 9]);
    expect(at([a, b, c], [b, a, c], "b", 7)).toEqual(["b", 7]);
    expect(at([a, b, c], [p("a", "はじめに段落"), p("b", "極限を調べ、式を確かめる"), c], "b", 9)).toEqual(["b", 8]);
  });
  it("settles where the text was removed", () => {
    expect(at([a, b], [a, p("b", "極限を確かめる")], "b", 5)).toEqual(["b", 3, "removed"]);
    expect(at([a, b, c], [a, c], "b", 5)).toEqual(["c", 0, "removed"]);
    expect(at([a, b], [a], "b", 5)).toEqual(["a", 6, "removed"]);
  });
  it("counts as the page does: no formulas, no hard breaks, list items and boxes included", () => {
    const list = (...items: string[]) => ({ type: "list", id: "l", listType: "bullet", items: items.map((text, i) => ({ type: "listItem", id: "i" + i, children: [{ type: "text", text }] })) }) as unknown as SigmaBlock;
    expect(at([p("b", "上の行\n下の行")], [p("b", "上の行\nさらに下の行")], "b", 4)).toEqual(["b", 7]);
    expect(at([list("一つ目の項目")], [list("一つ目", "の項目")], "i0", 4)).toEqual(["i1", 1]);
  });
});
