import { expect, test } from "@playwright/test";
import { normalizePageLayout } from "@/lib/page-layout";
import { sampleDocument } from "@/lib/sample-document";
import type { SigmaDocument } from "@/types/sigma-doc";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { readLocalColumns } from "./local-columns";
import { openEditor } from "./open-editor";

test("a solution's column section keeps each block in its saved column", async ({ page }) => {
  test.setTimeout(60_000);

  await installDesktopRuntimeMock(page, createSolutionLayoutSectionDocument());
  await openEditor(page);

  const section = page.locator('[data-problem-area="solution"][data-sigma-doc-id="solution_split_columns"]').first();
  await expect(section).toBeVisible();
  // 段の高さはそろえ直さない。短い段の下は空いたまま。
  expect(await readLocalColumns(section)).toEqual([
    ["ans_0", "ans_1", "ans_2", "ans_3"],
    Array.from({ length: 8 }, (_, index) => `ans_${index + 4}`),
  ]);

  const layout = await section.evaluate((element) => {
    const top = (id: string) => element.querySelector(`[data-sigma-doc-id="${id}"]`)!.getBoundingClientRect().top;
    const columns = Array.from(element.querySelectorAll(".layout-section-independent-column"), (column) => column.getBoundingClientRect());
    return {
      startsLevel: Math.abs(top("ans_0") - top("ans_4")) < 1,
      sideBySide: columns[0].right <= columns[1].left,
      widths: columns.map((column) => Math.round(column.width)),
      usesOldAreaColumns: Boolean(element.closest("[data-problem-area]")?.querySelector(".with-area-columns")),
    };
  });
  expect(layout).toMatchObject({ startsLevel: true, sideBySide: true, usesOldAreaColumns: false });
  expect(layout.widths[0]).toBe(layout.widths[1]);
});

function createSolutionLayoutSectionDocument(): SigmaDocument {
  const document = structuredClone(sampleDocument);
  document.docId = "doc_e2e_solution_layout_section_split";
  document.metadata = { title: "Solution layout section split E2E" };
  document.comments = [];
  document.content = [
    {
      type: "problem",
      id: "prob_answer_columns",
      tags: [],
      lead: [],
      prompt: [{ type: "paragraph", id: "prob_prompt", children: [{ type: "text", text: "問題文" }] }],
      answer: { type: "math", expected: "" },
      solution: [{
        type: "layoutSection",
        id: "solution_split_columns",
        layout: { columnCount: 2, columnGapMm: 8, columnStartIds: ["ans_0", "ans_4"] },
        children: Array.from({ length: 12 }, (_, index) => ({
          type: "paragraph" as const,
          id: `ans_${index}`,
          children: [{ type: "text" as const, text: `解答行 ${index}` }],
        })),
      }],
      hints: [],
      areaLayout: {
        solution: { minHeightMm: 60 },
      },
    },
  ];
  document.pageLayout = normalizePageLayout({
    ...document.pageLayout,
    flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
  });
  return document;
}
