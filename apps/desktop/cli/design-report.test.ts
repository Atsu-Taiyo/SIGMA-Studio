import { expect, it } from "vitest";
import type { SigmaBlock } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import type { SurfaceInspection } from "@/components/print/paged-render/inspect-surface";
import { designReport, type PageInk } from "./design-report";

const paragraph = (id: string, extra: object = {}) => ({ type: "paragraph", id, children: [{ type: "text", text: id }], ...extra }) as SigmaBlock;
const box = (id: string, ...blocks: SigmaBlock[]) => ({ type: "boxBlock", id, styleId: "itembox", title: [{ type: "text", text: "要点" }], blocks }) as SigmaBlock;
const line = (id: string, top: number, formula = 0) => ({ id, left: 80, right: 300, top, bottom: top + Math.max(20, formula), formula });
const run = (family: string, sizePt = 10.5, color = "rgb(17, 17, 17)") => ({ family, sizePt, color, characters: 10 });

function report(content: SigmaBlock[], ink: PageInk[], pageOf: Record<string, number[]>, issues: SurfaceInspection["issues"] = []) {
  const document = createBlankDocument("教材");
  document.content = content;
  const blocks = Object.entries(pageOf).flatMap(([id, pages]) => pages.map(page => ({ id, page })));
  return designReport(document, { blocks, shapes: [], issues } as unknown as SurfaceInspection, ink)!;
}

it("leaves a plain page alone, counting TeX's Latin face and Mincho as one", () => {
  const result = report([paragraph("a", { spaceAfterPx: 8 }), paragraph("b")],
    [{ runs: [run('KaTeX_Main, "Noto Serif JP", serif'), run('"Noto Serif JP", serif'), run('"M PLUS 1p", sans-serif', 12), { ...run("Helvetica"), characters: 0.2 }], lines: [line("a", 80), line("b", 120)] }],
    { a: [1], b: [1] });
  expect(result).toMatchObject({ fonts: [{ family: "Noto Serif JP", characters: 20 }, { family: "M PLUS 1p" }, { family: "Helvetica" }], sizesPt: [10.5, 12], colors: [], spacingsPx: [8], notes: [] });
});

it("names each thing past the guide's numbers, with its page and IDs", () => {
  const boxes = [box("b1", paragraph("in1")), box("b2", box("inner", paragraph("in2"))), box("b3", paragraph("in3"))];
  const spaced = [4, 8, 12, 30].map(space => paragraph(`s${space}`, { spaceAfterPx: space }));
  const result = report([...boxes, ...spaced, paragraph("fraction"), paragraph("next"), paragraph("last")], [
    { runs: [run("A"), run("B", 12), run("C", 14, "rgb(200, 0, 0)"), run("C", 16, "rgb(0, 0, 200)"), run("C", 18, "rgb(0, 120, 0)")],
      lines: [line("in1", 80), line("fraction", 200, 44), line("next", 246)] },
    { runs: [], lines: [line("last", 80)] },
  ], { b1: [1], in1: [1], b2: [1], inner: [1], in2: [1], b3: [1, 2], in3: [2], fraction: [1], next: [1], last: [2] },
    [{ code: "orphan-heading", page: 1, id: "h" }] as SurfaceInspection["issues"]);
  expect(result.notes.map(({ code, page, ids }) => [code, page, ids])).toEqual([
    ["fonts", undefined, undefined], ["sizes", undefined, undefined], ["colors", undefined, undefined],
    ["boxes", 1, ["b1", "b2", "inner", "b3"]], ["empty-page", 1, undefined], ["nested-box", undefined, ["inner"]],
    ["spacing", undefined, undefined], ["tight-formula", undefined, ["fraction"]],
    ["orphan-heading", 1, ["b3"]], ["orphan-heading", 1, ["h"]],
  ]);
  // The last page ends where the material does.
  expect(result.pages[1]!.emptyBottomPercent).toBeGreaterThan(80);
});
