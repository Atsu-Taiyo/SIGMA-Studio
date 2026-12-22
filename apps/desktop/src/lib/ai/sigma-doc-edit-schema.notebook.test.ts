import { describe, expect, it } from "vitest";
import { applySigmaDocMutationOp } from "@/lib/ai/sigma-doc-edit-schema";
import { createBlankDocument } from "@/lib/blank-document";
import { createTranslator } from "@/lib/i18n";
import { addInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import type { SigmaDocument } from "@/types/sigma-doc";

/** AI の本文・図形の操作は、2.1 の区間の開始と手書きの層を壊さない (docs/sigma-doc-schema.md「区間の操作」「手書き」)。 */
function note(): { document: SigmaDocument; layerId: string } {
  const blank = createBlankDocument();
  const sectioned = { ...blank, version: "2.1", content: [{ type: "pageSection", id: "page_section_a" }, ...blank.content] } as SigmaDocument;
  const document = addInkStrokes(sectioned, [createInkStroke([{ x: 1, y: 1 }, { x: 5, y: 5 }], "pen", "#000000", 2)]);
  const layerId = document.pageLayout!.overlay!.overlaySnapshot!.shapes.find((shape) => shape.type === "inkLayer")!.id;
  return { document, layerId };
}
const t = createTranslator("ja", "prompt");

describe("AI edits of a 2.1 note", () => {
  it("does not delete or move a section start as a body element", () => {
    const { document } = note();
    const message = t("validation.schema.pageSectionNotEditable");
    expect(() => applySigmaDocMutationOp(document, { operation: "deleteBlocks", summary: "消す", blockIds: ["page_section_a"] })).toThrow(message);
  });

  it.each([
    (id: string) => ({ operation: "deleteOverlayShapes", summary: "消す", shapeIds: [id] }),
    (id: string) => ({ operation: "updateOverlayShape", summary: "動かす", shapeId: id, patch: { x: 10 } }),
    (id: string) => ({ operation: "replaceOverlayShape", summary: "置き換える", shapeId: id, shapes: [{ id, type: "geo", x: 0, y: 0, props: { geo: "rectangle", w: 10, h: 10 } }] }),
  ])("refuses to change an ink layer as a shape (%#)", (operation) => {
    const { document, layerId } = note();
    expect(() => applySigmaDocMutationOp(document, operation(layerId))).toThrow(t("validation.schema.inkLayerNotEditable"));
  });

  it("does not take an ink layer as a new shape (the AI shapes do not include it)", () => {
    const { document } = note();
    expect(() => applySigmaDocMutationOp(document, {
      operation: "insertOverlayShape", summary: "足す",
      overlayShape: { id: "ink_layer_new", type: "inkLayer", x: 0, y: 0, props: { chunkId: "ink_chunk_new" } },
    })).toThrow("invalid_union");
  });
});
