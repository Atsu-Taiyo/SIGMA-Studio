import type { SigmaBlock, SigmaDocument } from "@/features/document";
import { createBoxBlock } from "@/lib/box-blocks";

/**
 * 改ページの受入に使う教材。編集画面の検査 (`pagination-corpus.spec.ts`) と、公開ビューアの紙面が PDF と同じ
 * ページ割りになる検査 (`tests/public-browser/paper-pdf-parity.spec.ts`) が、同じものを読む。
 */
export const PAGE_WIDTH_MM = 180;
export const MARGIN_MM = 12;
export const COLUMN_GAP_MM = 8;

export const text = (id: string, value: string): SigmaBlock => ({ type: "paragraph", id, children: value ? [{ type: "text", text: value }] : [] });

export function corpusDocument(content: SigmaBlock[], heightMm: number, columnCount: number): SigmaDocument {
  return {
    version: "2.0", docId: "pagination_corpus", metadata: { title: "改ページ受入" },
    content,
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
    pageLayout: {
      preset: "custom", orientation: "portrait", pageSize: { widthMm: PAGE_WIDTH_MM, heightMm },
      marginsMm: { top: MARGIN_MM, right: MARGIN_MM, bottom: MARGIN_MM, left: MARGIN_MM },
      flow: { type: "columns", columnCount, columnGapMm: COLUMN_GAP_MM },
    },
  };
}

function problemScenario(filler: number): SigmaBlock[] {
  return [
    ...Array.from({ length: filler }, (_, index) => text(`fill_${index}`, index % 3 === 0 ? `本文${index}` : "")),
    {
      type: "problem", id: "problem", tags: [], lead: [],
      prompt: [text("prompt_a", "以下の問題の"), text("prompt_b", ""), text("prompt_c", "")],
      solution: [text("solution_a", "")], hints: [],
    } as SigmaBlock,
    text("after", "後続の本文"),
  ];
}

function framedScenario(filler: number): SigmaBlock[] {
  return [
    ...Array.from({ length: filler }, (_, index) => text(`fill_${index}`, `本文${index}`)),
    {
      type: "problem", id: "problem", tags: [], lead: [text("lead_a", "導入")],
      prompt: Array.from({ length: 6 }, (_, index) => text(`prompt_${index}`, `枠付き問題文の行${index}`)),
      solution: [], hints: [],
      frame: { enabled: true, styleId: "doublebox" },
    } as SigmaBlock,
    text("after", "後続の本文"),
  ];
}

function quoteScenario(filler: number): SigmaBlock[] {
  return [
    ...Array.from({ length: filler }, (_, index) => text(`fill_${index}`, `本文${index}`)),
    { type: "quote", id: "quote", blocks: Array.from({ length: 14 }, (_, index) => text(`q_${index}`, index % 3 === 2 ? "" : "あ")) } as SigmaBlock,
    text("after", "後続の本文"),
  ];
}

function boxScenario(filler: number): SigmaBlock[] {
  return [
    ...Array.from({ length: filler }, (_, index) => text(`fill_${index}`, `本文${index}`)),
    { ...createBoxBlock("fancybox", "", { id: "box", bodyId: "box_0" }), blocks: Array.from({ length: 8 }, (_, index) => text(`box_${index}`, `箱の中の行${index}`)) } as SigmaBlock,
    text("after", "後続の本文"),
  ];
}

function fullSpanScenario(filler: number): SigmaBlock[] {
  return [
    ...Array.from({ length: filler }, (_, index) => text(`fill_${index}`, `本文${index}`)),
    {
      type: "problem", id: "problem", tags: [], lead: [text("lead_a", "導入")],
      prompt: Array.from({ length: 5 }, (_, index) => text(`prompt_${index}`, `全幅の問題文の行${index}`)),
      solution: [], hints: [],
      areaLayout: { prompt: { columnSpan: "full" } },
    } as SigmaBlock,
    ...Array.from({ length: 8 }, (_, index) => text(`tail_${index}`, `後続${index}`)),
  ];
}

/** 枠付き問題 (解答の予約空白あり) → 全幅の問題 → 段に戻る後続。全幅の直前の段は左右を揃えて詰める。 */
function fullSpanAfterFrameScenario(filler: number): SigmaBlock[] {
  return [
    ...Array.from({ length: filler }, (_, index) => text(`fill_${index}`, `本文${index}`)),
    {
      type: "problem", id: "framed", tags: [], lead: [text("lead_a", "導入")],
      prompt: Array.from({ length: 6 }, (_, index) => text(`prompt_${index}`, `枠付き問題文の行${index}`)),
      solution: [text("solution_a", "解答")], hints: [],
      frame: { enabled: true, styleId: "doublebox" },
      areaLayout: { solution: { minHeightMm: 30 } },
    } as SigmaBlock,
    {
      type: "problem", id: "wide", tags: [], lead: [],
      prompt: Array.from({ length: 4 }, (_, index) => text(`wide_${index}`, `全幅の問題文の行${index}`)),
      solution: [], hints: [],
      areaLayout: { prompt: { columnSpan: "full" } },
    } as SigmaBlock,
    ...Array.from({ length: 16 }, (_, index) => text(`tail_${index}`, `後続${index}`)),
  ];
}

function localColumnsScenario(filler: number): SigmaBlock[] {
  const left = Array.from({ length: 12 }, (_, index) => text(`left_${index}`, `左の列${index}`));
  const right = Array.from({ length: 3 }, (_, index) => text(`right_${index}`, `右の列${index}`));
  return [
    ...Array.from({ length: filler }, (_, index) => text(`fill_${index}`, `本文${index}`)),
    {
      type: "layoutSection", id: "local", layout: { columnCount: 2, columnStartIds: ["left_0", "right_0"] },
      children: [...left, ...right],
    } as SigmaBlock,
    text("after", "後続の本文"),
  ];
}

function nestedScenario(filler: number): SigmaBlock[] {
  return [
    ...Array.from({ length: filler }, (_, index) => text(`fill_${index}`, `本文${index}`)),
    {
      ...createBoxBlock("fancybox", "", { id: "outer", bodyId: "o0" }),
      blocks: [
        text("o0", "外の箱"),
        { ...createBoxBlock("doublebox", "", { id: "inner", bodyId: "i0" }), blocks: Array.from({ length: 6 }, (_, index) => text(`i${index}`, `内の箱${index}`)) },
        { type: "quote", id: "nq", blocks: Array.from({ length: 4 }, (_, index) => text(`nq${index}`, index === 2 ? "" : `箱の中の引用${index}`)) },
        { type: "list", id: "nl", listType: "ordered", items: Array.from({ length: 4 }, (_, index) => ({ type: "listItem", id: `nli${index}`, children: [{ type: "text", text: `項目${index}` }] })) },
      ],
    } as SigmaBlock,
    { type: "codeBlock", id: "code", language: "text", children: [{ type: "text", text: "line1\n\nline3\nline4\n\nline6\nline7\nline8" }] } as SigmaBlock,
    text("after", "後続の本文"),
  ];
}

function breaksScenario(filler: number): SigmaBlock[] {
  return [
    ...Array.from({ length: filler }, (_, index) => text(`fill_${index}`, index % 2 ? "" : `本文${index}`)),
    { type: "paragraph", id: "forced", pagination: { break: true }, children: [{ type: "text", text: "改ページ後" }] } as SigmaBlock,
    {
      type: "problem", id: "problem", tags: [], lead: [],
      prompt: [text("p0", "問題文"), { type: "paragraph", id: "p1", pagination: { break: true }, children: [{ type: "text", text: "問題内の改ページ後" }] } as SigmaBlock],
      solution: [text("s0", "")], hints: [],
      areaLayout: { solution: { minHeightMm: 40 } },
    } as SigmaBlock,
    // 入れ物の中の区切り: 引用・箱はその位置で分割して次のページ (段) へ続く。
    {
      type: "quote", id: "break_quote",
      blocks: [text("bq0", "引用の前半"), { type: "paragraph", id: "bq1", pagination: { break: true }, children: [{ type: "text", text: "引用の後半" }] }, text("bq2", "引用の続き")],
    } as SigmaBlock,
    {
      ...createBoxBlock("fancybox", "", { id: "break_box", bodyId: "bb0" }),
      blocks: [text("bb0", "箱の前半"), { type: "paragraph", id: "bb1", pagination: { break: true }, children: [{ type: "text", text: "箱の後半" }] }, text("bb2", "箱の続き")],
    } as SigmaBlock,
    text("after", "後続の本文"),
  ];
}

export const SCENARIOS = {
  problem: problemScenario,
  framed: framedScenario,
  quote: quoteScenario,
  box: boxScenario,
  fullspan: fullSpanScenario,
  fullspanAfterFrame: fullSpanAfterFrameScenario,
  local: localColumnsScenario,
  nested: nestedScenario,
  breaks: breaksScenario,
} as const;

export const FILLERS = [7, 12, 17, 22];
export const PAGE_HEIGHTS_MM = [110, 150];
