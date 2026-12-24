import { expect, test, type Page } from "@playwright/test";
import { normalizePageLayout } from "@/lib/page-layout";
import { sampleDocument } from "@/lib/sample-document";
import type { SigmaDocument } from "@/types/sigma-doc";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { readLocalColumns } from "./local-columns";
import { openEditor } from "./open-editor";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.clear());
});

test("renders a solution layout section as local columns", async ({ page }) => {
  test.setTimeout(60_000);

  await page.setViewportSize({ width: 1700, height: 1200 });
  await installDesktopRuntimeMock(page, createDoc());
  await openEditor(page);

  const section = page.locator('[data-problem-area="solution"][data-sigma-doc-id="solution_columns"]').first();
  await expect(section).toBeVisible();

  expect(await readLocalColumns(section)).toEqual([["ans_0", "ans_1", "ans_2", "ans_3"], ["ans_4", "ans_5", "ans_6", "ans_7"]]);
  await expect(page.locator('[data-problem-area="solution"] .with-area-column-flow')).toHaveCount(0);

  const promptSection = page.locator('[data-problem-area="prompt"][data-sigma-doc-id="prompt_columns"]').first();
  await expect(promptSection).toBeVisible();
  await expect(promptSection.locator(".layout-section-side-note")).toContainText("2段組");
  await expect(promptSection.locator(".problem-area-side-note")).toContainText("問1 問題文");
  expect(await readLocalColumns(promptSection)).toEqual([["prompt_col_1"], ["prompt_col_2"]]);

  const noteProof = await promptSection.evaluate((el) => {
    const areaNote = el.querySelector(".problem-area-side-note > span")?.getBoundingClientRect();
    const columnNote = el.querySelector(".layout-section-side-note > span")?.getBoundingClientRect();
    if (!areaNote || !columnNote) {
      return { hasBoth: false, overlaps: true };
    }
    return {
      hasBoth: true,
      overlaps: !(areaNote.bottom <= columnNote.top || columnNote.bottom <= areaNote.top || areaNote.right <= columnNote.left || columnNote.right <= areaNote.left),
    };
  });
  expect(noteProof).toEqual({ hasBoth: true, overlaps: false });
});

test("keeps problem layout section input stable while typing", async ({ page }) => {
  test.setTimeout(60_000);

  await page.setViewportSize({ width: 1700, height: 1200 });
  await installDesktopRuntimeMock(page, createDoc());
  await openEditor(page);

  const target = page.locator('[data-problem-area="solution"][data-sigma-doc-id="solution_columns"] [data-sigma-doc-id="ans_0"]').first();
  await expect(target).toBeVisible();

  const beforeIds = await readSolutionColumnChildIds(page);
  expect(beforeIds).toEqual(["ans_0", "ans_1", "ans_2", "ans_3", "ans_4", "ans_5", "ans_6", "ans_7"]);

  await target.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" TYPED_ONCE_12345", { delay: 10 });

  await expect.poll(() => readSolutionColumnTypingProof(page)).toEqual({
    childIds: beforeIds,
    typedOccurrences: 1,
  });

  const focusProof = await page.evaluate(() => {
    const selection = window.getSelection();
    const anchor = selection?.anchorNode;
    const anchorElement = anchor instanceof Element ? anchor : anchor?.parentElement;
    const blockElement = anchorElement?.closest("[data-sigma-doc-id]");
    return {
      activeEditable: Boolean(document.activeElement?.closest("[contenteditable='true']")),
      activeBlockId: blockElement?.getAttribute("data-sigma-doc-id") ?? null,
    };
  });
  expect(focusProof).toEqual({
    activeEditable: true,
    activeBlockId: "ans_0",
  });
});

test("offers the column actions, not a manual break, inside a solution's columns", async ({ page }) => {
  test.setTimeout(60_000);

  await page.setViewportSize({ width: 1700, height: 1200 });
  await installDesktopRuntimeMock(page, createDoc());
  await openEditor(page);

  const first = page.locator('[data-problem-area="solution"][data-sigma-doc-id="solution_columns"] [data-sigma-doc-id="ans_0"]').first();
  await expect(first).toBeVisible();
  await first.click({ button: "right", position: { x: 8, y: 8 } });

  // 段の所属は教材の columnStartIds が決めるので、複数段の段組の中には区切りを置けない。
  const menu = page.getByRole("menu", { name: "問題操作" });
  await expect(menu.getByRole("menuitem", { name: "段組を変更", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /改段|改ページ/u })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "段組を解除", exact: true }).click();

  // 解くと、中のブロックは元の順のまま解答へ戻る。
  await expect(page.locator('[data-problem-area="solution"] .layout-section-independent-columns')).toHaveCount(0);
  await expect.poll(() => readSolutionBlockIds(page)).toEqual(Array.from({ length: 8 }, (_, index) => `ans_${index}`));
});

async function readSolutionBlockIds(page: Page) {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    const document = raw ? JSON.parse(raw) : null;
    const problem = document?.content?.find((block: { id?: string }) => block.id === "prob_solution_layout_section");
    return problem?.solution?.map((block: { id?: string }) => block.id) ?? [];
  });
}

async function readSolutionColumnChildIds(page: Page) {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    const document = raw ? JSON.parse(raw) : null;
    const problem = document?.content?.find((block: { id?: string }) => block.id === "prob_solution_layout_section");
    const section = problem?.solution?.find((block: { id?: string }) => block.id === "solution_columns");
    return section?.children?.map((block: { id?: string }) => block.id) ?? [];
  });
}

async function readSolutionColumnTypingProof(page: Page) {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    const document = raw ? JSON.parse(raw) : null;
    const problem = document?.content?.find((block: { id?: string }) => block.id === "prob_solution_layout_section");
    const section = problem?.solution?.find((block: { id?: string }) => block.id === "solution_columns");
    const target = section?.children?.find((block: { id?: string }) => block.id === "ans_0");
    const text = target?.children?.map((node: { text?: string }) => node.text ?? "").join("") ?? "";
    return {
      childIds: section?.children?.map((block: { id?: string }) => block.id) ?? [],
      typedOccurrences: text.split("TYPED_ONCE_12345").length - 1,
    };
  });
}

function createDoc(): SigmaDocument {
  const document = structuredClone(sampleDocument);
  document.docId = "doc_e2e_solution_layout_section_columns";
  document.metadata = { title: "Solution layout section columns E2E" };
  document.comments = [];
  document.content = [
    {
      type: "problem",
      id: "prob_solution_layout_section",
      tags: [],
      lead: [{ type: "paragraph", id: "lead_1", children: [{ type: "text", text: "問1 次の問いに答えよ。" }] }],
      prompt: [{
        type: "layoutSection",
        id: "prompt_columns",
        layout: { columnCount: 2, columnGapMm: 8, columnStartIds: ["prompt_col_1", "prompt_col_2"] },
        children: [
          {
            type: "paragraph",
            id: "prompt_col_1",
            children: [{ type: "text", text: "問題文の一部を段組みにする。" }],
          },
          {
            type: "paragraph",
            id: "prompt_col_2",
            children: [{ type: "text", text: "ここから次の段へ送る。" }],
          },
        ],
      }],
      answer: { type: "math", expected: "" },
      solution: [{
        type: "layoutSection",
        id: "solution_columns",
        layout: { columnCount: 2, columnGapMm: 8, columnStartIds: ["ans_0", "ans_4"] },
        children: Array.from({ length: 8 }, (_, index) => ({
          type: "paragraph" as const,
          id: `ans_${index}`,
          children: [{ type: "text" as const, text: `解答行 ${index}：途中式や説明を書く。` }],
        })),
      }],
      hints: [],
    },
  ];
  document.pageLayout = normalizePageLayout({
    ...document.pageLayout,
    flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
  });
  return document;
}
