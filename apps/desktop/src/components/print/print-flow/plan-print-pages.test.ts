import { describe, expect, it } from "vitest";

import type { RenderUnit } from "@/components/editor/page-canvas/types";
import { getDefaultPageLayout, getPageMetrics, type PageMetrics } from "@/features/document";
import type { ProbeNode, ProbeTree, ProbeUnit } from "@/features/rendering/core";

import { planPrintPages } from "./plan-print-pages";

const base = getPageMetrics(getDefaultPageLayout());

/** 高さ 120・余白 10 (1 ページに 20px の行が 5 つ)、本文の幅 200 の紙。 */
function paper(columnCount = 1): PageMetrics {
  return {
    ...base,
    page: { ...base.page, widthPx: 220, heightPx: 120 },
    margins: { ...base.margins, topPx: 10, leftPx: 10 },
    content: { ...base.content, widthPx: 200, heightPx: 100 },
    flow: { ...base.flow, columnCount, columnWidthPx: columnCount > 1 ? 90 : 200, columnGapPx: 20 },
  } as PageMetrics;
}

function node(id: string, top: number, lines: number, width = 200): ProbeNode {
  return {
    id,
    rect: { top, bottom: top + lines * 20, left: 10, width },
    ink: Array.from({ length: lines }, (_, line) => ({ kind: "text" as const, top: top + line * 20, bottom: top + (line + 1) * 20 })),
    chrome: [],
    breakBefore: false,
  };
}

function probe(id: string, nodes: ProbeNode[], extra: Partial<ProbeUnit> = {}): ProbeUnit {
  return {
    id,
    rect: { top: nodes[0].rect.top, bottom: nodes[nodes.length - 1].rect.bottom, left: 10, width: nodes[0].rect.width },
    span: "column",
    breakBefore: false,
    attachments: [],
    nodes,
    ...extra,
  };
}

const textUnit = (id: string) => ({ type: "textFlow", id, blocks: [] }) as RenderUnit;
const plan = (units: ProbeUnit[], renderUnits: RenderUnit[], metrics = paper()) => (
  planPrintPages({ units } satisfies ProbeTree, renderUnits, metrics)
);

describe("planPrintPages", () => {
  it("draws a block that fits once, at its place on the page", () => {
    const pages = plan([probe("u", [node("a", 10, 2), node("b", 50, 1)])], [textUnit("u")]);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject([
      { kind: "block", blockId: "a", x: 10, y: 10, width: 200, height: 40, sourceOffsetY: 0, split: false, columnLimit: null },
      { kind: "block", blockId: "b", x: 10, y: 50, height: 20, split: false },
    ]);
  });

  it("draws a split block once per page, each band starting where the last one ended", () => {
    const pages = plan([probe("u", [node("a", 10, 12)])], [textUnit("u")]);
    const pieces = pages.map((page) => page.filter((piece) => piece.kind === "block"));
    expect(pieces.map((page) => page.length)).toEqual([1, 1, 1]);
    expect(pieces.flat()).toMatchObject([
      { fragmentIndex: 0, y: 10, height: 100, sourceOffsetY: 0, split: true, endsBlock: false },
      { fragmentIndex: 1, y: 10, height: 100, sourceOffsetY: 100, split: true, endsBlock: false },
      { fragmentIndex: 2, y: 10, height: 40, sourceOffsetY: 200, split: true, endsBlock: true },
    ]);
  });

  it("still finds the band that ends a block when the bands round short of its height", () => {
    const tall = node("a", 10, 8);
    const pages = plan([probe("u", [{ ...tall, rect: { ...tall.rect, bottom: tall.rect.bottom + 0.03 } }])], [textUnit("u")]);
    expect(pages.flat()).toMatchObject([{ endsBlock: false }, { endsBlock: true }]);
  });

  it("continues in the next column of the same page, and limits only the columns that have a neighbour", () => {
    const pages = plan([probe("u", [node("a", 10, 8, 90)])], [textUnit("u")], paper(2));
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject([
      { x: 10, y: 10, height: 100, columnLimit: 100 },
      { x: 120, y: 10, height: 60, sourceOffsetY: 100, columnLimit: null },
    ]);
  });

  it("opens a split frame at the page break", () => {
    const frame = { key: "q:frame", first: true, last: true, top: 10, bottom: 170, borderLeft: 1, borderTop: 1 };
    const problem = { type: "problemArea", id: "u", area: "prompt", problem: { id: "q" }, blocks: [] } as unknown as RenderUnit;
    const pages = plan([probe("u", [node("a", 10, 8)], { frame })], [problem]);
    expect(pages).toHaveLength(2);
    expect(pages[0].find(({ kind }) => kind === "shell")).toMatchObject({ frameSplit: true });
    expect(pages.map((page) => page.filter(({ kind }) => kind === "frame"))).toMatchObject([
      [{ openTop: false, openBottom: true }],
      [{ openTop: true, openBottom: false }],
    ]);
  });

  it("starts a page at a manual break", () => {
    const pages = plan(
      [probe("u", [node("a", 10, 1), { ...node("b", 30, 1), breakBefore: true }])],
      [textUnit("u")],
    );
    expect(pages.map((page) => page.map((piece) => piece.kind === "block" && [piece.blockId, piece.y]))).toEqual([[["a", 10]], [["b", 10]]]);
  });

  it("keeps one page for an empty document", () => {
    expect(plan([], [])).toEqual([[]]);
  });
});
