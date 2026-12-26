import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { getModuleSpecifiers } from "../../../../tests/helpers/source-dependencies";

const sourceRoot = new URL("../../../", import.meta.url);
const viewerRoot = new URL("../../../../../../packages/viewer/src/", import.meta.url);
const read = (path: string, root = sourceRoot) => readFileSync(new URL(path, root), "utf8");

function sourceFiles(root: URL): string[] {
  return readdirSync(fileURLToPath(root), { recursive: true, encoding: "utf8" })
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => /\.tsx?$/.test(path) && !/\.(?:test|d)\.tsx?$/.test(path));
}

/**
 * ページ割りの計算は 1 つだけ。公開ビューアの紙面は以前、PDF と別の計算を持ち、枠・リスト・段組みの境目が
 * PDF と食い違う不具合を繰り返した。
 */
describe("one pagination for the editor, the PDF and the viewer's paper", () => {
  it("places lines only from the editor's measurement and the static paper", () => {
    const callers = [
      ...sourceFiles(sourceRoot).filter((path) => /\bplaceFlow\(/.test(read(path))),
      ...sourceFiles(viewerRoot).filter((path) => /\bplaceFlow\(/.test(read(path, viewerRoot))),
    ].filter((path) => path !== "features/rendering/core/pagination/place-flow.ts");
    expect(callers.sort()).toEqual([
      "components/editor/page-canvas/use-page-canvas-measurement.ts",
      "components/print/print-flow/plan-print-pages.ts",
    ]);
  });

  it("measures the static paper with the editor's probe and draws what the plan says", () => {
    const paper = read("components/print/PrintPreview.tsx");
    const probe = paper.indexOf("probeFlow(flow, {");
    const plan = paper.indexOf("planPrintPages(", probe);
    expect(probe).toBeGreaterThan(-1);
    expect(plan).toBeGreaterThan(probe);
    expect(paper).toContain("<PrintPagePieces");

    const planner = read("components/print/print-flow/plan-print-pages.ts");
    expect(planner).toMatch(/buildFlowModel\([\s\S]*placeFlow\([\s\S]*planFlowRender\(/);
  });

  it("keeps the static paper's plan free of the DOM and React", () => {
    const planner = read("components/print/print-flow/plan-print-pages.ts");
    expect(getModuleSpecifiers(planner).filter((specifier) => /^react|@tiptap|PageCanvasEditor/.test(specifier))).toEqual([]);
    expect(planner).not.toMatch(/\b(?:window|HTMLElement|getBoundingClientRect|getComputedStyle)\b|\bdocument\s*\./);
  });

  it("does not bring the viewer's old pagination back", () => {
    const old = /\b(?:paginateMeasuredPrintBlocks|isFlowBlockFragmentable|getMeasuredLineBreakOffsets|boxFragmentMinStartHeightPx)\b/;
    expect(sourceFiles(sourceRoot).filter((path) => old.test(read(path)))).toEqual([]);
    expect(sourceFiles(viewerRoot).filter((path) => old.test(read(path, viewerRoot)))).toEqual([]);
  });
});
