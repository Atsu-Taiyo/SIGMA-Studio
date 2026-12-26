import { expect, test, type Page } from "@playwright/test";
import type { SigmaBlock, SigmaDocument } from "@/features/document";
import { createBoxBlock } from "@/lib/box-blocks";
import type { DesktopMcpEditProposalSummary } from "@/types/desktop";
import { installDesktopRuntimeMock, type DesktopRuntimeMockOptions } from "./desktop-runtime-mock";
import { COLUMN_GAP_MM, corpusDocument, FILLERS, MARGIN_MM, PAGE_HEIGHTS_MM, PAGE_WIDTH_MM, SCENARIOS, text } from "./pagination-corpus-scenarios";
import { auditPagination, findUnderfilledBreaks } from "./pagination-audit";

/**
 * Word と同じ改ページ (溢れた行だけを次のページ・段へ送る) の受入テスト。
 *
 * 問題・枠付き問題・最小高さ・引用 (空行入り)・箱・入れ子・リスト・コード・手動改ページ (入れ物の中を含む)・全幅・
 * 部分段組を、1 段組と段組、2 種類の用紙の高さで、ページ末尾に来る位置をずらしながら描き、
 * 実描画から次を検査する (`pagination-audit.ts`)。
 *
 * 1. ページ (段) の本文領域の下端をまたぐ行が無い。行が途中で切れていない。
 * 2. 次の領域の先頭の行は、前の領域の残りに入らない (手動改ページの直後を除く)。
 * 3. すべての行がちょうど 1 回表示される。
 *
 * 基準の自然配置は、同じ教材を 1 ページに収まる高さで (手動改ページを外して) 描いたもの。
 */

async function openDoc(page: Page, document: SigmaDocument, mockOptions: DesktopRuntimeMockOptions = {}) {
  // 全ページを描かせる (紙面は表示範囲だけ描かれる)。
  await page.setViewportSize({ width: 1500, height: 4000 });
  await installDesktopRuntimeMock(page, document, mockOptions);
  await page.goto("/");
  await expect(page.locator(".startup-splash")).toBeHidden();
  await page.evaluate(() => window.document.fonts.ready);
  let previous = "";
  let stable = 0;
  await expect.poll(async () => {
    const signature = await page.evaluate(() => {
      const canvas = window.document.querySelector<HTMLElement>(".page-canvas");
      const flow = window.document.querySelector<HTMLElement>(".page-flow");
      const displacements = Array.from(window.document.querySelectorAll("[data-flow-dy]"))
        .map((element) => element.getAttribute("data-flow-dy")).join(",");
      const extensions = window.document.querySelectorAll("[data-flow-extension-node-id], [data-flow-extension-replica]").length;
      return `${canvas?.dataset.pageCount}:${flow?.getBoundingClientRect().height}:${window.document.querySelectorAll(".editor-box-fragment-viewport").length}:${extensions}:${displacements}`;
    });
    stable = signature === previous ? stable + 1 : 0;
    previous = signature;
    return stable;
  }, { timeout: 20_000, intervals: [150] }).toBeGreaterThanOrEqual(3);
}

function breakIdsOf(content: readonly SigmaBlock[]): string[] {
  const ids: string[] = [];
  JSON.stringify(content, (_key, value) => {
    if (value && typeof value === "object" && value.pagination?.break === true && typeof value.id === "string") ids.push(value.id);
    return value;
  });
  return ids;
}

/** 同じ教材を、すべての用紙の高さで調べる。 */
async function auditScenario(
  page: Page,
  content: SigmaBlock[],
  columnCount: number,
  mockOptions: DesktopRuntimeMockOptions = {},
  afterOpen: (page: Page) => Promise<void> = async () => {},
  afterAudit: (page: Page) => Promise<void> = async () => {},
): Promise<string[]> {
  const columnGeometry = {
    marginLeftMm: MARGIN_MM,
    columnCount,
    columnWidthMm: (PAGE_WIDTH_MM - MARGIN_MM * 2 - COLUMN_GAP_MM * (columnCount - 1)) / columnCount,
    columnGapMm: COLUMN_GAP_MM,
  };
  const withoutBreaks = JSON.parse(JSON.stringify(content, (key, value) => (key === "pagination" ? undefined : value))) as SigmaBlock[];
  await openDoc(page, corpusDocument(withoutBreaks, 3000, columnCount), mockOptions);
  await afterOpen(page);
  const natural = await auditPagination(page, { marginTopMm: MARGIN_MM, marginBottomMm: MARGIN_MM, pageHeightMm: 3000, ...columnGeometry });
  const failures: string[] = [];
  for (const heightMm of PAGE_HEIGHTS_MM) {
    await openDoc(page, corpusDocument(content, heightMm, columnCount), mockOptions);
    await afterOpen(page);
    const paged = await auditPagination(page, {
      marginTopMm: MARGIN_MM, marginBottomMm: MARGIN_MM, pageHeightMm: heightMm, ...columnGeometry,
      manualBreakBlockIds: breakIdsOf(content),
    });
    const counters = await page.evaluate(() => window.__SIGMA_STUDIO_PERFORMANCE__?.counters ?? {});
    const violations = [...paged.violations, ...findUnderfilledBreaks(paged, natural)];
    // 閉ループの名残 (振動ガード) が発火していないこと。
    if (counters["PageCanvasEditor.paginationOscillation"]) violations.push("pagination oscillation guard fired");
    failures.push(...violations.map((violation) => `h=${heightMm}: ${violation}`));
    await afterAudit(page);
  }
  return failures;
}

for (const columnCount of [1, 2]) {
  for (const [name, build] of Object.entries(SCENARIOS)) {
    for (const filler of FILLERS) {
      test(`moves only overflowing lines: ${name}, ${columnCount} column(s), ${filler} lines above`, async ({ page }) => {
        expect(await auditScenario(page, build(filler), columnCount)).toEqual([]);
      });
    }
  }
}

/**
 * 本文ブロックの後ろに差し込まれる拡張ノード (AI の提案カード) も本文と同じ行として改ページする。
 * カードはページ下端に来ても行の間で切れ、続きは次のページ (段) に描かれる。対象の段落の位置を
 * ずらして、カードがページ (段) の境目をまたぐ配置を作る。
 */
function proposalCardScenario(filler: number): SigmaBlock[] {
  return [
    ...Array.from({ length: filler }, (_, index) => text(`fill_${index}`, `本文${index}`)),
    text("proposal_target", "提案の対象の段落"),
    ...Array.from({ length: 6 }, (_, index) => text(`tail_${index}`, `後続${index}`)),
  ];
}

const PROPOSAL_ROWS = 7;

/** 対象の段落の後ろに段落を連ねて挿入する提案 (カードの中身は挿入される行)。 */
function pendingInsertionProposal(targetId: string): DesktopMcpEditProposalSummary {
  const createdAt = "2026-01-01T00:00:00.000Z";
  return {
    proposalId: "proposal_corpus",
    fileId: "file_e2e_document",
    baseRevision: 1,
    baseDocId: "pagination_corpus",
    title: "改ページ受入の提案",
    summary: "提案カード",
    plan: ["段落を挿入する"],
    warnings: [],
    changedIds: [targetId],
    provider: "chatgpt",
    runId: "run_corpus",
    roomId: "room_corpus",
    draft: {
      summary: "提案カード",
      plan: ["段落を挿入する"],
      warnings: [],
      operations: Array.from({ length: PROPOSAL_ROWS }, (_, index) => ({
        operation: "insertAfter" as const,
        summary: "段落を挿入",
        targetId: index === 0 ? targetId : `proposal_row_${index - 1}`,
        insertedBlock: {
          id: `proposal_row_${index}`,
          type: "paragraph" as const,
          children: [{ type: "text" as const, text: `提案で足す行${index}` }],
        },
      })),
    },
    status: "pending",
    createdAt,
    updatedAt: createdAt,
  };
}

for (const columnCount of [1, 2]) {
  test(`moves only overflowing lines: proposal card at the page bottom, ${columnCount} column(s)`, async ({ page }) => {
    test.setTimeout(300_000);
    const mockOptions: DesktopRuntimeMockOptions = {
      ai: { enabled: true, initialProposals: [pendingInsertionProposal("proposal_target")] },
    };
    const waitForCard = async (current: Page) => {
      const card = current.locator('.page-flow [data-flow-extension-node-id^="extension:ai-proposal:proposal_target:"]');
      await expect(card).toHaveCount(1);
      await expect(card).toContainText(`提案で足す行${PROPOSAL_ROWS - 1}`);
    };
    const failures: string[] = [];
    let splitCards = 0;
    const countSplitCards = async (current: Page) => {
      splitCards += await current.locator("[data-flow-extension-replica]").count();
    };
    for (const filler of FILLERS) {
      const violations = await auditScenario(page, proposalCardScenario(filler), columnCount, mockOptions, waitForCard, countSplitCards);
      failures.push(...violations.map((violation) => `filler=${filler} ${violation}`));
    }
    expect(failures).toEqual([]);
    // 少なくとも 1 つの配置でカードがページ (段) の境目をまたぎ、続きが描かれている。
    expect(splitCards).toBeGreaterThan(0);
  });
}

test("columns use the same spacing as a single column", async ({ page }) => {
  const content: SigmaBlock[] = [
    text("p0", "本文の段落"),
    { type: "heading", id: "h0", level: 2, children: [{ type: "text", text: "見出し" }] } as SigmaBlock,
    text("p1", "見出しの後"),
    ...SCENARIOS.problem(0).slice(0, 1),
    { type: "quote", id: "quote", blocks: [text("q0", "引用0"), text("q1", "引用1")] } as SigmaBlock,
    { ...createBoxBlock("fancybox", "", { id: "box", bodyId: "b0" }), blocks: [text("b0", "箱0"), text("b1", "箱1")] } as SigmaBlock,
    text("after", "後続"),
  ];
  const tops: Record<number, Record<string, number>> = {};
  for (const columnCount of [1, 2]) {
    await openDoc(page, corpusDocument(content, 400, columnCount));
    const audit = await auditPagination(page, {
      marginTopMm: MARGIN_MM, marginBottomMm: MARGIN_MM, pageHeightMm: 400, marginLeftMm: MARGIN_MM, columnCount,
      columnWidthMm: (PAGE_WIDTH_MM - MARGIN_MM * 2 - COLUMN_GAP_MM * (columnCount - 1)) / columnCount, columnGapMm: COLUMN_GAP_MM,
    });
    tops[columnCount] = Object.fromEntries(audit.lines.map((line) => [line.key, line.top]));
  }
  for (const [key, top] of Object.entries(tops[1])) {
    expect(Math.abs((tops[2][key] ?? Number.NaN) - top), key).toBeLessThanOrEqual(0.5);
  }
});
