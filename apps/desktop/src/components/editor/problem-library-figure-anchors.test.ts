import { describe, expect, it } from "vitest";
import type { OverlayAnchor, OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { resolveShapesPosition, type MeasuredBlock } from "./overlay-canvas/anchor";
import type { BodyPageBand } from "./overlay-canvas/connect-unanchored-shapes";
import { connectLibraryFigures, hasUnconnectedFigures } from "./problem-library-figure-anchors";

// A4 の紙面 (1123px) + ページ間 36px、上余白 76px・本文域 971px。
const band: BodyPageBand = { pageStridePx: 1159, contentTopPx: 76, contentHeightPx: 971 };
const PAGE2 = 1159;
const page = { type: "page" } as const;

function rect(id: string, x: number, y: number, w: number, h: number, anchor?: OverlayAnchor, extra: Partial<OverlayShape> = {}): OverlayShape {
  return {
    id, type: "geo", x, y, ...(anchor ? { anchor } : {}), ...extra,
    props: { w, h, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
  } as OverlayShape;
}
function measured(id: string, top: number, lineCount: number, extra: Partial<MeasuredBlock> = {}): MeasuredBlock {
  return {
    id, top, left: 40, width: 600, height: lineCount * 20,
    lines: Array.from({ length: lineCount }, (_, index) => ({ index, top: top + index * 20, height: 20, left: 40, width: 600 })),
    ...extra,
  };
}
const paragraph = (id: string): SigmaBlock => ({ type: "paragraph", id, children: [{ type: "text", text: id }] });
function libraryDocument(shapes: OverlayShape[]): SigmaDocument {
  return parseSigmaDocument({
    version: "2.0", docId: "library_1", metadata: { title: "図のある問題" }, updatedAt: "2026-01-01T00:00:00.000Z",
    content: [{ type: "problem", id: "problem", tags: [], lead: [], hints: [], prompt: [paragraph("prompt_1"), paragraph("prompt_2")], solution: [paragraph("solution_1")] }],
    outputProfiles: {
      student: { showSolutions: false, showHints: false, includeAnswers: false },
      teacher: { showSolutions: true, showHints: true, includeAnswers: true },
      answerBook: { showSolutions: true, includeAnswers: true, onlySolutions: true },
    },
    pageLayout: { overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } } },
  });
}
// 問題文は 1 ページ目、解答は 2 ページ目。
const blocks = [measured("problem", 100, 40), measured("prompt_1", 100, 2), measured("prompt_2", 160, 2), measured("solution_1", PAGE2 + 100, 3)];
const shapesOf = (document: SigmaDocument) => document.pageLayout!.overlay!.overlaySnapshot!.shapes;
const positions = (shapes: OverlayShape[]) => Object.fromEntries(
  resolveShapesPosition(shapes, new Map(blocks.map((block) => [block.id, block]))).map((shape) => [shape.id, [shape.x, shape.y]]),
);

describe("library figures", () => {
  it("only needs measuring when a figure is still at page coordinates", () => {
    expect(hasUnconnectedFigures(libraryDocument([rect("a", 400, 120, 80, 30, page)]))).toBe(true);
    expect(hasUnconnectedFigures(libraryDocument([rect("a", 400, 120, 80, 30)]))).toBe(true);
    expect(hasUnconnectedFigures(libraryDocument([rect("a", 400, 120, 80, 30, { type: "block", blockId: "prompt_1", dy: 20 })]))).toBe(false);
    expect(hasUnconnectedFigures(libraryDocument([]))).toBe(false);
  });

  it("ties each figure to the text at its height on the source page, without moving it", () => {
    const source = libraryDocument([
      rect("beside_prompt", 400, 165, 80, 30, page),
      rect("in_solution", 400, PAGE2 + 125, 80, 30, page),
    ]);
    const shapes = shapesOf(connectLibraryFigures(source, blocks, band));
    expect(shapes[0].anchor).toMatchObject({ type: "block", blockId: "prompt_2" });
    expect(shapes[1].anchor).toMatchObject({ type: "block", blockId: "solution_1" });
    expect(positions(shapes)).toEqual({ beside_prompt: [400, 165], in_solution: [400, PAGE2 + 125] });
  });

  it("also ties figures the open-time repair would leave on the page, since another material has no such page", () => {
    const source = libraryDocument([
      rect("locked", 400, 165, 80, 30, page, { locked: true }),
      // A page with no body at all: the nearest text above it carries it.
      rect("stray", 400, PAGE2 * 3 + 300, 80, 30, page),
    ]);
    const shapes = shapesOf(connectLibraryFigures(source, blocks, band));
    expect(shapes[0].anchor).toEqual({ type: "block", blockId: "prompt_2", dy: 5, dx: 360 });
    expect(shapes[1].anchor).toMatchObject({ type: "block", blockId: "solution_1" });
    expect(positions(shapes)).toEqual({ locked: [400, 165], stray: [400, PAGE2 * 3 + 300] });
    expect(hasUnconnectedFigures({ ...source, pageLayout: { ...source.pageLayout!, overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } } } })).toBe(false);
  });

  it("never names a block the document does not contain", () => {
    const source = libraryDocument([rect("a", 400, 105, 80, 30, page)]);
    const withEditorOnly = [measured("editor_only", 100, 2, { derived: true }), measured("not_in_doc", 100, 2), ...blocks];
    const anchor = shapesOf(connectLibraryFigures(source, withEditorOnly, band))[0].anchor;
    expect(anchor).toMatchObject({ type: "block", blockId: "prompt_1" });
  });

  it("returns the document as is when nothing could be measured or nothing needs tying", () => {
    const source = libraryDocument([rect("a", 400, 105, 80, 30, page)]);
    expect(connectLibraryFigures(source, [], band)).toBe(source);
    const tied = libraryDocument([rect("a", 400, 105, 80, 30, { type: "block", blockId: "prompt_1", dy: 5, dx: 360 })]);
    expect(connectLibraryFigures(tied, blocks, band)).toBe(tied);
  });
});
