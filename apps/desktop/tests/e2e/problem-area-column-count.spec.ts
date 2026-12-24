import { expect, test } from "@playwright/test";
import { normalizePageLayout } from "@/lib/page-layout";
import { sampleDocument } from "@/lib/sample-document";
import type { SigmaDocument } from "@/types/sigma-doc";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { readLocalColumns } from "./local-columns";
import { openEditor } from "./open-editor";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.clear());
});

test("wraps part of a solution in a local column section", async ({ page }) => {
  test.setTimeout(60_000);

  await installDesktopRuntimeMock(page, createProblemSolutionDocument());
  await openEditor(page);

  const target = page.locator('[data-problem-area="solution"] [data-sigma-doc-id="solution_column_target"]').first();
  await expect(target).toBeVisible();

  await target.click();
  await expect(page.getByTestId("problem-area-column-count-solution-2")).toHaveCount(0);

  await target.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "問題操作" });
  await expect(menu.getByRole("menuitem", { name: "ここを段組にする", exact: true })).toBeVisible();
  await menu.getByRole("menuitem", { name: "ここを段組にする", exact: true }).hover();
  // サブメニューはメニューの外 (body) に開く。
  const submenu = page.locator(".page-context-menu-submenu-panel");
  await expect(submenu.getByRole("menuitem", { name: "4段組", exact: true })).toBeVisible();
  await submenu.getByRole("menuitem", { name: "2段組", exact: true }).click();

  const section = page.locator('[data-problem-area="solution"][data-sigma-doc-type="layoutSection"]').first();
  await expect(section).toBeVisible();
  // 選んだ段落が1段目に、書き足すための空の段落が2段目に入る。
  await expect.poll(async () => (await readLocalColumns(section)).map((column) => column.length)).toEqual([1, 1]);

  await expect.poll(() => page.evaluate(() => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    const document = raw ? JSON.parse(raw) as SigmaDocument : null;
    const problem = document?.content.find((block) => block.id === "problem_solution_columns");
    const solution = problem?.type === "problem" ? problem.solution : [];
    const layoutSection = solution.find((block) => block.type === "layoutSection");
    return {
      solutionTypes: solution.map((block) => block.type),
      columnCount: layoutSection?.type === "layoutSection" ? layoutSection.layout.columnCount : null,
      startsWithTarget: layoutSection?.type === "layoutSection"
        && layoutSection.children.length === 2
        && layoutSection.children[0].id === "solution_column_target"
        && layoutSection.layout.columnStartIds?.join() === layoutSection.children.map((child) => child.id).join(),
      addedText: layoutSection?.type === "layoutSection" && layoutSection.children[1]?.type === "paragraph"
        ? layoutSection.children[1].children.map((child) => (child.type === "text" ? child.text : child.type)).join("")
        : null,
    };
  })).toEqual({
    solutionTypes: ["paragraph", "layoutSection", "paragraph"],
    columnCount: 2,
    startsWithTarget: true,
    addedText: "",
  });
});

function createProblemSolutionDocument(): SigmaDocument {
  const document = structuredClone(sampleDocument);
  document.docId = "doc_e2e_problem_solution_local_columns";
  document.metadata = { title: "Problem solution local columns E2E" };
  document.comments = [];
  document.content = [
    {
      type: "problem",
      id: "problem_solution_columns",
      tags: [],
      lead: [],
      prompt: [{ type: "paragraph", id: "prompt", children: [{ type: "text", text: "問題文" }] }],
      solution: [
        { type: "paragraph", id: "solution_before", children: [{ type: "text", text: "前の解答。" }] },
        { type: "paragraph", id: "solution_column_target", children: [{ type: "text", text: "この解答だけを局所段組みにします。" }] },
        { type: "paragraph", id: "solution_after", children: [{ type: "text", text: "後の解答。" }] },
      ],
      hints: [],
    },
  ];
  document.pageLayout = normalizePageLayout({
    ...document.pageLayout,
    flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
  });
  return document;
}
