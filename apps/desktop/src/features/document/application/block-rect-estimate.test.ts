import { describe, expect, it } from "vitest";

import {
  estimateBlockRects,
  TEXT_FLOW_BLOCK_ANCHOR_LEFT_OFFSET_PX,
} from "./block-rect-estimate";
import { getPageMetrics, PAGE_GAP_PX } from "./page-layout";
import { multiColumnMaterial } from "../../../../tests/helpers/multi-column-material";
import type { PageLayout, SigmaBlock, SigmaDocument } from "../model";

function paragraph(id: string, text: string): SigmaBlock {
  return { type: "paragraph", id, children: [{ type: "text", text }] };
}

function createDocument(content: SigmaBlock[], pageLayout?: PageLayout): SigmaDocument {
  return {
    version: "2.0",
    docId: "doc_block_rect",
    metadata: { title: "ブロック矩形推定" },
    content,
    outputProfiles: {
      student: { showSolutions: false, showHints: false },
      teacher: { showSolutions: true, showHints: true },
      answerBook: { onlySolutions: true, includeAnswers: true },
    },
    ...(pageLayout ? { pageLayout } : {}),
  };
}

describe("estimateBlockRects", () => {
  it("stacks single-column top-level blocks with monotonically increasing tops", () => {
    const rects = estimateBlockRects(createDocument([
      paragraph("p_1", "最初の段落"),
      paragraph("p_2", "2番目の段落"),
      paragraph("p_3", "3番目の段落"),
    ]));

    const tops = ["p_1", "p_2", "p_3"].map((id) => rects.get(id)?.top ?? Number.NaN);
    expect(tops[0]).toBeLessThan(tops[1]);
    expect(tops[1]).toBeLessThan(tops[2]);
  });

  it("offsets text-flow block lefts by the text-flow shell offset", () => {
    const rects = estimateBlockRects(createDocument([paragraph("p_1", "本文")]));
    const metrics = getPageMetrics();

    expect(rects.get("p_1")?.left).toBe(metrics.margins.leftPx + TEXT_FLOW_BLOCK_ANCHOR_LEFT_OFFSET_PX);
    // 文書の先頭の段落も、段落の上の余白 (2px) を取る。
    expect(rects.get("p_1")?.top).toBe(metrics.margins.topPx + 2);
    expect(rects.get("p_1")?.width).toBe(metrics.flow.columnWidthPx - 2 * TEXT_FLOW_BLOCK_ANCHOR_LEFT_OFFSET_PX);
    expect(rects.get("p_1")?.height).toBeGreaterThan(0);
  });

  it("gives each column its own left in a two-column layout", () => {
    const layout: PageLayout = {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 18, right: 17, bottom: 18, left: 17 },
      flow: { type: "columns", columnCount: 2, columnGapMm: 8 },
    };
    // 1段目を埋め切る分量のブロックを積み、2段目へ送る。
    const blocks = Array.from({ length: 80 }, (_, index) => (
      paragraph(`p_${index}`, `段組みテスト本文 ${index}`)
    ));
    const rects = estimateBlockRects(createDocument(blocks, layout));

    const lefts = [...new Set(blocks.map((block) => rects.get(block.id)?.left))];
    expect(lefts.length).toBeGreaterThan(1);
  });

  it("returns an empty map for a document without content", () => {
    expect(estimateBlockRects(createDocument([])).size).toBe(0);
  });

  it("does not offset non-text-flow top-level blocks", () => {
    const rects = estimateBlockRects(createDocument([{
      type: "problem",
      id: "prob_1",
      lead: [],
      prompt: [paragraph("prob_1_prompt", "問題文") as never],
      solution: [],
      hints: [],
    } as unknown as SigmaBlock]));
    const metrics = getPageMetrics();

    expect(rects.get("prob_1")?.left).toBe(metrics.margins.leftPx);
  });

  // AI挿入のアンカーは resolveOverlayInsertionTarget が問題エリアの子ブロックへ
  // 付け替える。DOM計測 (measureBlockTops) は [data-sigma-doc-id] を全部拾うので、
  // 推定側に子ブロックが無いと dx/dy が絶対座標のまま残り二重加算になる。
  it("estimates rects for problem area child blocks stacked inside the problem", () => {
    const rects = estimateBlockRects(createDocument([
      paragraph("p_before", "前の段落"),
      {
        type: "problem",
        id: "prob_1",
        lead: [paragraph("prob_1_lead", "リード文") as never],
        prompt: [paragraph("prob_1_prompt", "問題文") as never],
        solution: [paragraph("prob_1_solution", "解答") as never],
        hints: [paragraph("prob_1_hint", "ヒント") as never],
      } as unknown as SigmaBlock,
    ]));

    const problem = rects.get("prob_1")!;
    const lead = rects.get("prob_1_lead")!;
    const prompt = rects.get("prob_1_prompt")!;
    const solution = rects.get("prob_1_solution")!;
    const hint = rects.get("prob_1_hint")!;

    for (const rect of [lead, prompt, solution, hint]) {
      expect(rect).toBeDefined();
      expect(rect.left).toBe(problem.left + TEXT_FLOW_BLOCK_ANCHOR_LEFT_OFFSET_PX);
    }
    expect(lead.top).toBeCloseTo(problem.top + 2);
    expect(prompt.top).toBeGreaterThan(lead.top);
    // 紙面の並びは、導入文 → 問題文 → コメント → 解答。
    expect(hint.top).toBeGreaterThan(prompt.top);
    expect(solution.top).toBeGreaterThan(hint.top);
    expect(solution.top + solution.height).toBeLessThanOrEqual(problem.top + problem.height + 1);
  });

  it("estimates rects for boxBlock child blocks below the box padding", () => {
    const rects = estimateBlockRects(createDocument([{
      type: "boxBlock",
      id: "box_1",
      blocks: [paragraph("box_1_child", "枠内本文") as never],
    } as unknown as SigmaBlock]));

    const box = rects.get("box_1")!;
    const child = rects.get("box_1_child")!;

    expect(child).toBeDefined();
    expect(child.top).toBeGreaterThan(box.top);
    expect(child.top).toBeLessThan(box.top + box.height);
  });

  // 箇条書きはSigmaDoc上は1ブロックでも、DOMでは項目ごとに id が出る。図形は
  // そちらへ紐づくので、項目の矩形が無いと同じ二重加算が起きる。
  it("estimates rects for list items stacked inside their list", () => {
    const rects = estimateBlockRects(createDocument([{
      type: "list",
      id: "list_1",
      listType: "bullet",
      items: [
        { type: "listItem", id: "li_1", children: [{ type: "text", text: "1つめ" }] },
        { type: "listItem", id: "li_2", children: [{ type: "text", text: "2つめ" }] },
        {
          type: "listItem",
          id: "li_3",
          children: [{ type: "text", text: "3つめ" }],
          nested: [{
            type: "list",
            id: "list_nested",
            listType: "bullet",
            items: [{ type: "listItem", id: "li_3_1", children: [{ type: "text", text: "入れ子" }] }],
          }],
        },
      ],
    } as unknown as SigmaBlock]));

    const list = rects.get("list_1")!;
    const first = rects.get("li_1")!;
    const second = rects.get("li_2")!;
    const third = rects.get("li_3")!;
    const nested = rects.get("li_3_1")!;

    for (const rect of [first, second, third, nested]) {
      expect(rect).toBeDefined();
      expect(rect.left).toBeGreaterThan(list.left);
    }
    expect(first.top).toBeGreaterThanOrEqual(list.top);
    expect(second.top).toBeGreaterThan(first.top);
    expect(third.top).toBeGreaterThan(second.top);
    // 入れ子は親項目より内側かつ下、リストの高さには収まる。
    expect(nested.top).toBeGreaterThan(third.top);
    expect(nested.left).toBeGreaterThan(third.left);
    expect(rects.get("list_nested")).toBeDefined();
    expect(nested.top + nested.height).toBeLessThanOrEqual(list.top + list.height + 1);
  });

  it("keeps every nested block id resolvable so anchor deltas never stay absolute", () => {
    const rects = estimateBlockRects(createDocument([{
      type: "layoutSection",
      id: "sec_1",
      layout: { columnCount: 2 },
      children: [paragraph("sec_1_child", "段組み本文") as never],
    } as unknown as SigmaBlock]));

    expect(rects.has("sec_1_child")).toBe(true);
  });

  it("continues a paragraph in the next column line by line", () => {
    const layout: PageLayout = {
      preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 18, right: 17, bottom: 18, left: 17 }, flow: { type: "columns", columnCount: 2, columnGapMm: 8 },
    };
    const metrics = getPageMetrics(layout);
    const rects = estimateBlockRects(createDocument([paragraph("p_long", "あ".repeat(900)), paragraph("p_next", "次")], layout));
    const long = rects.get("p_long")!;
    const next = rects.get("p_next")!;

    expect(long.top + long.height).toBeLessThanOrEqual(metrics.margins.topPx + metrics.content.heightPx + 1);
    expect(long.lastPiece?.left).toBeGreaterThan(long.left + metrics.flow.columnWidthPx);
    expect(long.lastPiece?.top).toBe(metrics.margins.topPx);
    // 続きの後ろに次の段落が来る。長い段落を 1 段に押し込むと、次の段落は 1 段先へずれる。
    expect(next.left).toBe(long.lastPiece?.left);
    expect(next.top).toBeCloseTo(long.lastPiece!.top + long.lastPiece!.height + 2);
  });

  it("puts a paragraph with fixed lines where its page and column say", () => {
    const layout: PageLayout = {
      preset: "B4", orientation: "landscape", pageSize: { widthMm: 364, heightMm: 257 },
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 }, flow: { type: "columns", columnCount: 3, columnGapMm: 8 },
    };
    const metrics = getPageMetrics(layout);
    const rects = estimateBlockRects(createDocument([
      { type: "paragraph", id: "p_fixed", children: [{ type: "text", text: "固定" }], fixedLine: { length: 2, lines: [{ start: 0, page: 1, column: 2, baselinePx: 300 }] } },
    ], layout));
    const rect = rects.get("p_fixed")!;
    const pageTop = metrics.page.heightPx + PAGE_GAP_PX + metrics.margins.topPx;
    expect(rect.left).toBeCloseTo(metrics.margins.leftPx + 2 * (metrics.flow.columnWidthPx + metrics.flow.columnGapPx) + 2);
    expect(rect.top).toBeGreaterThan(pageTop + 270);
    expect(rect.top).toBeLessThan(pageTop + 300);
  });
});

/**
 * デスクトップ版の紙面 (`/measure-block-rects`) で測った、合成教材の `[left, top]`。推定が段とページを
 * 取り違えると、図形はその分だけ (数百〜数千 px) 離れて描かれる。
 */
const MEASURED: Array<{ paper: "B4-landscape" | "A4-portrait"; columns: 1 | 2 | 3; at: Record<string, [number, number]> }> = [
  { paper: "B4-landscape", columns: 3, at: { p_0_a: [59, 183], p_2_free: [59, 774], p_6_s2: [920, 57], p_7_free: [920, 379], p_9_a: [59, 1111], p_12_free: [490, 1149], p_14_a: [490, 1512], p_17_free: [59, 2071], p_20_b: [59, 2789], p_23_s3: [490, 2817] } },
  { paper: "B4-landscape", columns: 2, at: { p_0_a: [59, 183], p_2_free: [59, 774], p_6_s2: [59, 1064], p_7_free: [59, 1386], p_9_a: [705, 1111], p_12_free: [59, 2156], p_14_a: [59, 2498], p_17_free: [59, 3079], p_20_b: [59, 3775], p_23_s3: [705, 3782] } },
  { paper: "A4-portrait", columns: 2, at: { p_0_a: [59, 183], p_2_free: [59, 838], p_6_s2: [414, 918], p_7_free: [59, 1413], p_9_a: [414, 1262], p_12_free: [59, 2374], p_14_a: [59, 2758], p_17_free: [59, 3532], p_20_b: [59, 4314], p_23_s3: [414, 4276] } },
  { paper: "A4-portrait", columns: 1, at: { p_0_a: [59, 183], p_2_free: [59, 667], p_6_s2: [59, 1591], p_7_free: [59, 1849], p_9_a: [59, 2420], p_12_free: [59, 3127], p_14_a: [59, 3579], p_17_free: [59, 4691], p_20_b: [59, 5238], p_23_s3: [59, 6093] } },
];

describe("estimateBlockRects against the page the app lays out", () => {
  it.each(MEASURED)("$paper with $columns column(s): every block is in its column and on its page", ({ paper, columns, at }) => {
    const rects = estimateBlockRects(multiColumnMaterial({ paper, columns }));
    for (const [id, [left, top]] of Object.entries(at)) {
      const rect = rects.get(id)!;
      expect(Math.abs(rect.left - left), `${id} left ${rect.left}`).toBeLessThan(3);
      expect(Math.abs(rect.top - top), `${id} top ${rect.top}`).toBeLessThan(12);
    }
  });
});
