import { expect, it } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import type { SigmaBlock } from "@/features/document";
import { textBlockComesFirst } from "./text-block-order";

const paragraph = (id: string): SigmaBlock => ({ type: "paragraph", id, children: [{ type: "text", text: id }] });

it("orders blocks the way the editor lays them out, inside problems, lists, boxes, quotes and columns", () => {
  const document = createBlankDocument();
  document.content = [
    paragraph("top"),
    {
      type: "problem", id: "problem",
      lead: [paragraph("lead")], prompt: [paragraph("prompt")], solution: [paragraph("solution")], hints: [paragraph("hint")],
    } as unknown as SigmaBlock,
    {
      type: "list", id: "list", listType: "bullet",
      items: [{ type: "listItem", id: "item", children: [], continuations: [{ type: "paragraph", id: "continued", children: [] }], nested: [{ type: "list", id: "inner", listType: "bullet", items: [{ type: "listItem", id: "innerItem", children: [] }] }] }],
    } as unknown as SigmaBlock,
    { type: "boxBlock", id: "box", blocks: [paragraph("boxed")] } as unknown as SigmaBlock,
    { type: "quote", id: "quote", blocks: [paragraph("quoted")] } as unknown as SigmaBlock,
    { type: "layoutSection", id: "columns", children: [paragraph("left"), paragraph("right")] } as unknown as SigmaBlock,
    paragraph("bottom"),
  ];
  const order = ["top", "lead", "prompt", "hint", "solution", "item", "continued", "innerItem", "boxed", "quoted", "left", "right", "bottom"];
  for (let index = 1; index < order.length; index += 1) {
    expect(textBlockComesFirst(document, order[index - 1]!, order[index]!)).toBe(true);
    expect(textBlockComesFirst(document, order[index]!, order[index - 1]!)).toBe(false);
  }
  // Hints come before the solution in the editor, unlike the page layout order.
  expect(textBlockComesFirst(document, "solution", "hint")).toBe(false);
  expect(textBlockComesFirst(document, "top", "missing")).toBeNull();
  expect(textBlockComesFirst(document, "missing", "top")).toBeNull();
});
