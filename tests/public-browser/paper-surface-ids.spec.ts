import { expect } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import { figureInkTest as test, INK, measureInk } from "./figure-ink.mjs";
import { bundleViewer, mountViewer, openViewerHost } from "./viewer-page.js";

/**
 * 同じ図形の id を持つ 2 つの教材を 1 つのページに紙面で並べても、SVG の id が重ならず、それぞれの矢印が自分の
 * 矢じりで描かれること。SVG の `url(#…)` は、ページで最初の同じ id を指す。
 *
 * 公開している viewer を React ごと 1 本の script に束ね、その script を 1 回だけ読み込んで 2 つ置く場合と、
 * 2 回読み込んで 1 つずつ置く場合 (束どうしは React の `useId` の数え方を分け合わない) を確かめる。
 */
let viewerScript: string;

test.beforeAll(async () => {
  viewerScript = await bundleViewer();
});

for (const scripts of [1, 2]) {
  test(`two viewers from ${scripts === 1 ? "one script" : "two scripts that each bring React"} keep their own arrowheads`, async ({ page }) => {
    await openViewerHost(page, '<div id="orange"></div><div id="blue"></div>');
    await page.addScriptTag({ content: viewerScript });
    await mountViewer(page, "orange", createArrowDocument(INK.curve.hex));
    if (scripts === 2) {
      await page.addScriptTag({ content: viewerScript });
    }
    await mountViewer(page, "blue", createArrowDocument(INK.frame.hex));

    const figures = await page.evaluate(() => Array.from(document.querySelectorAll("[data-sigma-viewer] svg"), (svg) => ({
      ids: Array.from(svg.querySelectorAll("[id]"), (element) => element.id),
      missing: Array.from(svg.querySelectorAll("[marker-end]"), (line) => line.getAttribute("marker-end")!.slice("url(#".length, -1))
        .filter((id) => document.getElementById(id)?.closest("svg") !== svg),
    })));
    const ids = figures.flatMap((figure) => figure.ids);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size, "every id is used once").toBe(ids.length);
    expect(figures.flatMap((figure) => figure.missing), "arrowheads taken from another figure").toEqual([]);

    const blue = await measureInk(page, await page.locator("#blue .print-a4-page").screenshot({ animations: "disabled", scale: "css" }));
    expect(blue.curve, "ink of the other viewer's arrowhead").toBeNull();
    expect(blue.frame, "arrow is drawn").not.toBeNull();
    // 線の太さは 2px。自分の矢じりも青で描かれている。
    expect(blue.frame!.bottom - blue.frame!.top, "arrowhead height").toBeGreaterThanOrEqual(6);
  });
}

function createArrowDocument(color: string): SigmaDocument {
  return {
    version: "2.0",
    docId: "doc_paper_surface_ids",
    metadata: { title: "Paper surface ids" },
    content: [{ type: "paragraph", id: "p_arrow", children: [{ type: "text", text: "矢印を固定した段落。" }] }],
    outputProfiles: {
      student: { showSolutions: false, showHints: false, includeAnswers: false },
      teacher: { showSolutions: true, showHints: true, includeAnswers: true },
      answerBook: { onlySolutions: true, showSolutions: true, showHints: false, includeAnswers: true },
    },
    pageLayout: {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      overlay: {
        overlaySnapshot: {
          version: 1,
          assets: {},
          shapes: [{
            id: "shape_arrow",
            type: "line",
            x: 0,
            y: 0,
            rotation: 0,
            anchor: { type: "block", blockId: "p_arrow", dx: 200, dy: 60 },
            props: {
              kind: "polyline",
              points: [{ x: 0, y: 0 }, { x: 160, y: 0 }],
              closed: false,
              arrowheadEnd: "triangle",
              color,
              dash: "solid",
              size: "m",
            },
          }],
        },
      },
    },
  } as unknown as SigmaDocument;
}
