import { expect, test } from "@playwright/test";
import { normalizePageLayout } from "@/lib/page-layout";
import { sampleDocument } from "@/lib/sample-document";
import type { SigmaDocument } from "@/types/sigma-doc";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { openEditor } from "./open-editor";
import { auditPagination } from "./pagination-audit";

const PAGE_WIDTH_MM = 210;
const PAGE_HEIGHT_MM = 140;
const MARGIN_MM = 18;
const COLUMN_GAP_MM = 8;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.clear());
});

test("flows a long solution through page columns and onto the next page", async ({ page }) => {
  await page.setViewportSize({ width: 1700, height: 1200 });
  await installDesktopRuntimeMock(page, createProblemColumnFlowDocument());
  await openEditor(page);

  await expect.poll(async () => page.locator(".page-column-guides span").count()).toBeGreaterThan(0);
  await expect.poll(async () => page.locator(".page-backdrop .a4-page-sheet").count()).toBeGreaterThan(1);
  const blocks = page.locator('.page-flow [data-problem-area="solution"] [data-sigma-doc-id^="solution_flow_"]');
  await expect(blocks).toHaveCount(12);
  await expect.poll(async () => page.locator('[data-problem-area="solution"] [data-flow-dy]').count()).toBeGreaterThan(0);
  // 段・ページへの配置は translate (レイアウトに影響しない変位)。絶対配置は使わない。
  expect(await blocks.evaluateAll((elements) => elements.filter((element) => getComputedStyle(element).position === "absolute").length)).toBe(0);

  // 段の終わりにかかる段落は行の間で分かれるので、段落の枠ではなく、見えている行の場所で確かめる。
  await expect(async () => {
    const { lines, violations } = await auditPagination(page, {
      marginTopMm: MARGIN_MM,
      marginBottomMm: MARGIN_MM,
      marginLeftMm: MARGIN_MM,
      pageHeightMm: PAGE_HEIGHT_MM,
      columnCount: 2,
      columnGapMm: COLUMN_GAP_MM,
      columnWidthMm: (PAGE_WIDTH_MM - MARGIN_MM * 2 - COLUMN_GAP_MM) / 2,
    });
    expect(violations).toEqual([]);
    const places = new Set(lines.filter((line) => line.blockId.startsWith("solution_flow_")).map((line) => `${line.page}-${line.column}`));
    expect([...places].sort()).toEqual(["0-0", "0-1", "1-0", "1-1"]);
  }).toPass({ timeout: 15_000 });

  // 「解答」の名札は1つだけで、最初の段に入った解答の左横に出る。
  const sideNote = page.locator('.page-flow [data-problem-area="solution"] > .problem-area-side-note');
  await expect(sideNote).toHaveCount(1);
  const [note, first, last] = await Promise.all([sideNote.locator("span").boundingBox(), blocks.first().boundingBox(), blocks.nth(2).boundingBox()]);
  expect(note!.x + note!.width).toBeLessThanOrEqual(first!.x);
  expect(first!.x - (note!.x + note!.width)).toBeLessThan(50);
  expect(note!.y).toBeGreaterThan(first!.y);
  expect(note!.y + note!.height).toBeLessThan(last!.y + last!.height);
});

function createProblemColumnFlowDocument(): SigmaDocument {
  const document = structuredClone(sampleDocument);
  document.docId = "doc_e2e_problem_page_column_flow";
  document.metadata = { title: "Problem page column flow E2E" };
  document.comments = [];
  document.content = [
    {
      type: "problem",
      id: "problem_column_flow",
      tags: [],
      lead: [],
      prompt: [{
        type: "paragraph",
        id: "problem_column_flow_prompt",
        children: [{
          type: "text",
          text: "問題文の末尾近くから解答が始まる配置を作ります。".repeat(2),
        }],
      }],
      answer: { type: "math", expected: "" },
      solution: Array.from({ length: 12 }, (_, index) => ({
        type: "paragraph" as const,
        id: `solution_flow_${index}`,
        children: [{
          type: "text" as const,
          text: `解答 ${index + 1}: 段から段、次ページへ順番に流れる説明です。`.repeat(2),
        }],
      })),
      hints: [],
    },
  ];
  document.pageLayout = normalizePageLayout({
    preset: "custom",
    pageSize: { widthMm: PAGE_WIDTH_MM, heightMm: PAGE_HEIGHT_MM },
    marginsMm: { top: MARGIN_MM, right: MARGIN_MM, bottom: MARGIN_MM, left: MARGIN_MM },
    flow: { type: "columns", columnCount: 2, columnGapMm: COLUMN_GAP_MM },
  });
  return document;
}
