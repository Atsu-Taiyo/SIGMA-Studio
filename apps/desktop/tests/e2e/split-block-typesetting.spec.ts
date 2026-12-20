import { expect, test, type Page } from "@playwright/test";
import type { SigmaBlock, SigmaDocument } from "@/features/document";
import { createBoxBlock } from "@/lib/box-blocks";
import type { DesktopMcpEditProposalSummary } from "@/types/desktop";
import { installDesktopRuntimeMock, type DesktopRuntimeMockOptions } from "./desktop-runtime-mock";
import { auditPagination } from "./pagination-audit";

const PAGE_WIDTH_MM = 180;
const MARGIN_MM = 12;
const COLUMN_GAP_MM = 8;

const text = (id: string, value: string): SigmaBlock => ({ type: "paragraph", id, children: value ? [{ type: "text", text: value }] : [] });

function doc(content: SigmaBlock[], heightMm: number, columnCount: number): SigmaDocument {
  return {
    version: "2.0", docId: "split_block_typesetting", metadata: { title: "続きの組版" },
    content,
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
    pageLayout: {
      preset: "custom", orientation: "portrait", pageSize: { widthMm: PAGE_WIDTH_MM, heightMm },
      marginsMm: { top: MARGIN_MM, right: MARGIN_MM, bottom: MARGIN_MM, left: MARGIN_MM },
      flow: { type: "columns", columnCount, columnGapMm: COLUMN_GAP_MM },
    },
  };
}

/** 英語の教材と同じ、欧文を先頭に置いた書体の並び。既定の書体と行の高さが違う。 */
const PROBLEM_FONT = '"Times New Roman", Times, "Hiragino Mincho ProN", "Noto Serif JP", serif';
const LONG_SENTENCE = "ページの境目で折り返す行を作るために長く書いた文で、続きの行がどこから描かれるかを確かめる。";

const serifRun = (value: string) => ({ type: "text" as const, text: value, fontFamily: PROBLEM_FONT, fontSize: 10.5 });

/** 折り返す項目・数式の入った項目・1 行の項目を繰り返すリスト。 */
function listBlock(id: string, listType: "ordered" | "bullet", count: number, options: { math?: boolean; nested?: boolean } = {}): SigmaBlock {
  return {
    type: "list", id, listType,
    items: Array.from({ length: count }, (_, index) => ({
      type: "listItem", id: `${id}_${index}`,
      children: index % 3 === 0 ? [serifRun(`${index}${LONG_SENTENCE.repeat(3)}`)]
        : index % 3 === 1 && options.math
          ? [serifRun(`${index}の値は`), { type: "mathInline", id: `${id}_m${index}`, tex: "\\frac{a+b}{c}", display: "inline" }, serifRun(LONG_SENTENCE)]
          : [serifRun(`${index}項目`)],
      ...(options.nested ? { nested: [listBlock(`${id}_${index}_n`, "ordered", 2, { math: options.math })] } : {}),
    })),
  } as SigmaBlock;
}

async function openDoc(page: Page, document: SigmaDocument, mockOptions: DesktopRuntimeMockOptions = {}) {
  // 全ページを描かせる (紙面は表示範囲だけ描かれる)。
  await page.setViewportSize({ width: 1500, height: 8000 });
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

const PROPOSAL_ROWS = 7;

/** 対象の段落の後ろに段落を連ねて挿入する提案 (カードの中身は挿入される行)。 */
function pendingInsertionProposal(targetId: string): DesktopMcpEditProposalSummary {
  const createdAt = "2026-01-01T00:00:00.000Z";
  return {
    proposalId: "proposal_split",
    fileId: "file_e2e_document",
    baseRevision: 1,
    baseDocId: "split_block_typesetting",
    title: "続きの提案",
    summary: "提案カード",
    plan: ["段落を挿入する"],
    warnings: [],
    changedIds: [targetId],
    provider: "chatgpt",
    runId: "run_split",
    roomId: "room_split",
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

/**
 * 続きの複製は、正本と同じ条件で組む。組み方が少しでも違うと、正本で測った切れ目が複製の行の途中に
 * 当たり、行が上下に分かれて 2 ページに描かれる。すべての行の位置が正本と一致することを確かめる。
 */
async function replicaLineDrift(page: Page): Promise<Array<{ id: string; drift: number }>> {
  return page.evaluate(() => {
    const lineTops = (root: Element, top: number) => {
      const tops: number[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim() || node.parentElement?.closest(".katex-mathml, button, [data-editor-only]")) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) if (rect.height > 1) tops.push(rect.top - top);
      }
      return tops;
    };
    const pairs = [
      ...Array.from(document.querySelectorAll<HTMLElement>(".editor-box-fragment-viewport")).map((viewport) => {
        const id = viewport.dataset.boxSourceId ?? "";
        return {
          id,
          source: document.querySelector(`.page-flow [data-sigma-doc-id="${id}"]`)!,
          replica: viewport.querySelector(`[data-sigma-doc-id="${id}"]`)!,
        };
      }),
      // 差し込み (AI の提案カード) の続き。
      ...Array.from(document.querySelectorAll<HTMLElement>("[data-flow-extension-replica]")).map((viewport) => {
        const id = viewport.dataset.flowExtensionReplica ?? "";
        return {
          id: "card",
          source: document.querySelector(`.page-flow [data-flow-extension-node-id="${id}"]`)!,
          replica: viewport.firstElementChild!,
        };
      }),
    ];
    return pairs.map(({ id, source, replica }) => {
      const a = lineTops(source, source.getBoundingClientRect().top);
      const b = lineTops(replica, replica.getBoundingClientRect().top);
      const drift = a.length === b.length ? Math.max(0, ...a.map((top, index) => Math.abs(top - b[index]))) : Number.POSITIVE_INFINITY;
      return { id, drift };
    });
  });
}

for (const columnCount of [1, 2]) {
  test(`continuations are typeset exactly like their source, ${columnCount} column(s)`, async ({ page }) => {
    const document = doc([
      {
        type: "problem", id: "problem", tags: [], lead: [],
        fontFamily: PROBLEM_FONT,
        prompt: [listBlock("prompt_list", "bullet", 8, { math: true })],
        solution: [
          listBlock("solution_list", "ordered", 8, { math: true }),
          listBlock("nested_list", "ordered", 4, { math: true, nested: true }),
          { type: "paragraph", id: "solution_text", children: [serifRun(LONG_SENTENCE.repeat(14))] },
          { ...createBoxBlock("fancybox", "", { id: "solution_box", bodyId: "box_list" }), blocks: [listBlock("box_list", "ordered", 8, { math: true })] },
        ],
        hints: [],
      } as SigmaBlock,
      { type: "heading", id: "long_heading", level: 2, children: [{ type: "text", text: LONG_SENTENCE.repeat(8) }] } as SigmaBlock,
    ], 80, columnCount);
    document.metadata.headingNumbering = { enabled: true };
    await openDoc(page, document);
    const drifts = await replicaLineDrift(page);
    // どの種類のブロックも、実際に境目をまたいでいる。
    expect(new Set(drifts.map((item) => item.id))).toEqual(
      new Set(["prompt_list", "solution_list", "nested_list", "solution_text", "solution_box", "long_heading"]),
    );
    expect(drifts.filter((item) => item.drift > 0.5)).toEqual([]);
    // 行が途中で切れたり、上下に分かれて 2 か所に描かれたりしない。
    const audit = await auditPagination(page, {
      marginTopMm: MARGIN_MM, marginBottomMm: MARGIN_MM, pageHeightMm: 80, marginLeftMm: MARGIN_MM, columnCount,
      columnWidthMm: (PAGE_WIDTH_MM - MARGIN_MM * 2 - COLUMN_GAP_MM * (columnCount - 1)) / columnCount, columnGapMm: COLUMN_GAP_MM,
    });
    expect(audit.violations.filter((violation) => /^(cut|duplicated) line/.test(violation))).toEqual([]);
  });
}

test("a proposal card inside a problem continues in the problem's font", async ({ page }) => {
  const content: SigmaBlock[] = [{
    type: "problem", id: "problem", tags: [], lead: [], prompt: [], hints: [],
    fontFamily: PROBLEM_FONT,
    solution: [...Array.from({ length: 5 }, (_, index) => text(`fill_${index}`, `本文${index}`)), text("proposal_target", "提案の対象の段落")],
  } as SigmaBlock];
  await openDoc(page, doc(content, 90, 1), {
    ai: { enabled: true, initialProposals: [pendingInsertionProposal("proposal_target")] },
  });
  await expect(page.locator("[data-flow-extension-replica]")).not.toHaveCount(0);
  const drifts = await replicaLineDrift(page);
  expect(drifts.filter((item) => item.id === "card").length).toBeGreaterThan(0);
  expect(drifts.filter((item) => item.drift > 0.5)).toEqual([]);
});


test("an item split with Enter keeps its continuation in line with the source", async ({ page }) => {
  const list = listBlock("list", "ordered", 8, {}) as { items: { spaceAfterPx?: number }[] };
  for (const item of list.items) item.spaceAfterPx = 4;
  await openDoc(page, doc([list as unknown as SigmaBlock], 80, 1));
  const first = page.locator('.page-flow [data-sigma-doc-id="list"] li > p').first();
  await first.click({ position: { x: 80, y: 8 } });
  await page.keyboard.press("Enter");
  await expect(page.locator('.page-flow [data-sigma-doc-id="list"] > li')).toHaveCount(9);
  await expect(page.locator('.editor-box-fragment-viewport [data-sigma-doc-id="list"] > li').first()).toBeAttached();
  await expect.poll(async () => (await replicaLineDrift(page)).filter((item) => item.drift > 0.5)).toEqual([]);
  expect((await replicaLineDrift(page)).length).toBeGreaterThan(0);
});
