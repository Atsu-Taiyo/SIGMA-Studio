import { describe, expect, it } from "vitest";

import type { OverlayAnchor, OverlayAsset, OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";

import { planFlowFigures } from "./flow-figures";

describe("planFlowFigures", () => {
  it("returns nothing for a document without overlay shapes", () => {
    const plan = planFlowFigures(createDocument([paragraph("p_text", "TEXT")], []));
    expect(plan.figures).toEqual([]);
    expect(plan.omittedShapeIds).toEqual([]);
  });

  it("replaces an empty slot paragraph and keeps shape-anchored labels in the same figure", () => {
    const plan = planFlowFigures(createDocument(
      [paragraph("p_lead", "LEAD"), paragraph("p_slot", " ")],
      [
        rectangle("shape_box", { type: "block", blockId: "p_slot", dx: 120, dy: 30 }, 200, 100),
        rectangle("shape_label", { type: "shape", shapeId: "shape_box", rx: 1, ry: 0, dx: 4, dy: -10 }, 40, 20),
      ],
    ));

    expect(plan.omittedShapeIds).toEqual([]);
    expect(plan.figures).toHaveLength(1);
    const [figure] = plan.figures;
    expect(figure).toMatchObject({ anchorBlockId: "p_slot", hostBlockId: "p_slot", placement: "replace" });
    expect(figure.shapes.map((shape) => shape.id)).toEqual(["shape_box", "shape_label"]);

    // 段落の左上を原点に解いた位置 (箱 (120, 30)、ラベル (324, 20)) で切り出し、図形は切り出した範囲の
    // 左上が (0, 0) になるようにずらして返す。ラベルは箱の右上に付いたまま。
    const box = figure.shapes.find((shape) => shape.id === "shape_box")!;
    const label = figure.shapes.find((shape) => shape.id === "shape_label")!;
    expect(box).toMatchObject({ x: 8, y: 18 });
    expect(label).toMatchObject({ x: 212, y: 8 });
    expect(figure.bounds).toEqual({ x: 112, y: 12, w: 260, h: 126 });
  });

  it("places figures before or after text paragraphs from the anchor", () => {
    const plan = planFlowFigures(createDocument(
      [paragraph("p_after", "AFTER"), paragraph("p_reserved", "RESERVED"), paragraph("p_above", "ABOVE")],
      [
        rectangle("shape_after", { type: "block", blockId: "p_after", dy: 24 }, 80, 40),
        rectangle("shape_reserved", { type: "block", blockId: "p_reserved", dy: 0, reserveSpace: true }, 80, 40),
        rectangle("shape_above", { type: "block", blockId: "p_above", dy: -60 }, 80, 40),
      ],
    ));

    expect(plan.figures.map(({ anchorBlockId, placement }) => [anchorBlockId, placement])).toEqual([
      ["p_after", "after"],
      ["p_reserved", "before"],
      ["p_above", "before"],
    ]);
  });

  it("hosts figures anchored inside lists, quotes and problems on the block that draws them", () => {
    const list: SigmaBlock = {
      type: "list",
      id: "list_host",
      listType: "bullet",
      items: [{
        type: "listItem",
        id: "li_one",
        children: [{ type: "text", text: "ITEM" }],
        continuations: [paragraph("li_one_more", "MORE")],
      }],
    };
    const quote: SigmaBlock = { type: "quote", id: "quote_host", blocks: [paragraph("quote_inner", "QUOTED")] };
    const problem: SigmaBlock = {
      type: "problem",
      id: "problem_host",
      tags: [],
      lead: [],
      prompt: [paragraph("p_prompt", "PROMPT")],
      hints: [],
      solution: [paragraph("p_solution", "SOLUTION")],
    };
    const plan = planFlowFigures(createDocument([list, quote, problem], [
      rectangle("shape_item", { type: "block", blockId: "li_one", dy: 10 }, 40, 20),
      rectangle("shape_continuation", { type: "block", blockId: "li_one_more", dy: 10 }, 40, 20),
      rectangle("shape_quote", { type: "block", blockId: "quote_inner", dy: 10 }, 40, 20),
      rectangle("shape_problem", { type: "block", blockId: "problem_host", dy: 10 }, 40, 20),
      rectangle("shape_solution", { type: "block", blockId: "p_solution", dy: 10 }, 40, 20),
    ]));

    expect(plan.omittedShapeIds).toEqual([]);
    expect(plan.figures.map(({ anchorBlockId, hostBlockId }) => [anchorBlockId, hostBlockId])).toEqual([
      ["li_one", "list_host"],
      ["li_one_more", "list_host"],
      ["quote_inner", "quote_host"],
      ["problem_host", "p_prompt"],
      ["p_solution", "p_solution"],
    ]);
    expect(plan.byHostBlockId.get("list_host")?.map((figure) => figure.anchorBlockId)).toEqual(["li_one", "li_one_more"]);
  });

  it("moves unanchored group children with their anchored group", () => {
    const plan = planFlowFigures(createDocument([paragraph("p_host", "HOST")], [
      {
        id: "group_root",
        type: "group",
        x: 500,
        y: 500,
        rotation: 0,
        anchor: { type: "block", blockId: "p_host", dx: 20, dy: 30 },
        props: { w: 100, h: 50 },
      },
      { ...rectangle("group_child_a", undefined, 40, 20, 500, 500), parentId: "group_root" },
      { ...rectangle("group_child_b", undefined, 40, 20, 560, 530), parentId: "group_root" },
    ]));

    // 段落からは (20, 30) と (80, 60) に解ける。切り出す範囲は子 A の左上から余白 8px 外から。
    const [figure] = plan.figures;
    const childA = figure.shapes.find((shape) => shape.id === "group_child_a")!;
    const childB = figure.shapes.find((shape) => shape.id === "group_child_b")!;
    expect(childA).toMatchObject({ x: 8, y: 8 });
    expect(childB).toMatchObject({ x: 68, y: 38 });
    expect(figure.bounds).toEqual({ x: 12, y: 22, w: 116, h: 66 });
  });

  it("omits shapes it cannot place in the flow and keeps only the assets a figure draws", () => {
    const document = createDocument([paragraph("p_host", "HOST")], [
      { id: "shape_image", type: "image", x: 0, y: 0, rotation: 0, anchor: { type: "block", blockId: "p_host", dy: 10 }, props: { assetId: "asset_used", w: 60, h: 40 } } as OverlayShape,
      rectangle("shape_page", { type: "page" }, 40, 20),
      rectangle("shape_unanchored", undefined, 40, 20),
      rectangle("shape_missing_block", { type: "block", blockId: "p_deleted", dy: 0 }, 40, 20),
    ]);
    document.pageLayout!.overlay!.overlaySnapshot!.assets = {
      asset_used: imageAsset("asset_used"),
      asset_unused: imageAsset("asset_unused"),
    };

    const plan = planFlowFigures(document);
    expect(plan.omittedShapeIds).toEqual(["shape_page", "shape_unanchored", "shape_missing_block"]);
    expect(plan.figures).toHaveLength(1);
    expect(Object.keys(plan.figures[0].assets)).toEqual(["asset_used"]);
  });
});

function imageAsset(id: string): OverlayAsset {
  return {
    id,
    type: "image",
    props: {
      w: 1,
      h: 1,
      name: `${id}.png`,
      isAnimated: false,
      mimeType: "image/png",
      src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      fileSize: 68,
    },
  };
}

function paragraph(id: string, text: string): Extract<SigmaBlock, { type: "paragraph" }> {
  return { type: "paragraph", id, children: [{ type: "text", text }] };
}

function rectangle(
  id: string,
  anchor: OverlayAnchor | undefined,
  w: number,
  h: number,
  x = 0,
  y = 0,
): OverlayShape {
  return {
    id,
    type: "geo",
    x,
    y,
    rotation: 0,
    ...(anchor ? { anchor } : {}),
    props: { w, h, geo: "rectangle", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" },
  } as OverlayShape;
}

function createDocument(content: SigmaBlock[], shapes: OverlayShape[]): SigmaDocument {
  return {
    version: "2.0",
    docId: "doc_flow_figures",
    metadata: { title: "Flow figures" },
    content,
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
      overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } },
    },
  } as SigmaDocument;
}
