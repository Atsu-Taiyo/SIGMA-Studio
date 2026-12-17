import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SigmaDocFlowSurface } from "@/components/print/SigmaDocFlowSurface";
import { planFlowFigures } from "@/components/print/flow-figures";
import {
  normalizeOverlaySnapshot,
  type OverlayAnchor,
  type OverlayBounds,
  type OverlayShape,
  type SigmaBlock,
  type SigmaChartData,
  type SigmaDocument,
  type SigmaTableSpec,
} from "@/features/document";
import { moveShape, resolveShapesPosition, type MeasuredBlock } from "@/features/drawing";
import { exportOverlaySvg } from "@/features/rendering/adapters/svg";

import { connectedLine, shapeReferenceFieldsInOverlayModel } from "../../../tests/helpers/overlay-reference-fields";

/**
 * 流す形は段落ごとに図を分けて描く。図形どうしの参照は、紙面と同じ中身にならなければいけない。
 *
 * 参照の種類ごとに、参照先を「同じ段落」「別の段落」「ページ固定」に置いて、流す形の各図の SVG が
 * 紙面の SVG と同じ部品から成ることを確かめる。紙面は印刷と同じ経路 (正規化 → 段落の実測位置で
 * 座標を解く → 教材全体を `exportOverlaySvg`) で描き、比べる図の段落を原点に置くので、同じ図形は
 * 文字列として一致する。
 *
 * - `position`: 位置を引く参照。参照元は参照先と同じ図に入る (参照先がページ固定なら両方出さない)。
 * - `data`: 中身を引く参照。参照元は自分の段落の図に入り、参照先がどこにあっても同じ中身を描く。
 */
type Placement = "same" | "other" | "page";

interface ReferenceCase {
  direction: "position" | "data";
  /** `referrer` (参照元) と `target` (参照先) を含む図形。参照元の根は段落 p_a。 */
  build: (placement: Placement) => OverlayShape[];
}

const PLACEMENTS: readonly Placement[] = ["same", "other", "page"];

function connectionCase(field: "startConnection" | "endConnection"): ReferenceCase {
  return {
    direction: "data",
    build: (placement) => [
      textShape("target", "REF_TARGET_TEXT", placedAnchor(placement), 30, 20),
      connectedLine(field, placement === "other"),
    ],
  };
}

const REFERENCE_CASES = {
  startConnection: connectionCase("startConnection"),
  endConnection: connectionCase("endConnection"),
  "anchor.shapeId": {
    direction: "position",
    build: (placement) => [
      textShape("target", "TARGET_TEXT", placedAnchor(placement)),
      textShape("referrer", "LABEL_TEXT", { type: "shape", shapeId: "target", rx: 1, ry: 0, dx: 4, dy: -8 }),
    ],
  },
  parentId: {
    direction: "position",
    build: (placement) => [
      {
        id: "target",
        type: "group",
        x: 30,
        y: 20,
        rotation: 0,
        opacity: 0.5,
        anchor: placedAnchor(placement),
        props: { w: 170, h: 39 },
      } as OverlayShape,
      { ...textShape("referrer", "CHILD_ONE", undefined, 30, 20), parentId: "target" },
      { ...textShape("child_two", "CHILD_TWO", undefined, 80, 40), parentId: "target" },
    ],
  },
  axisLabelTextShapeIds: {
    direction: "data",
    build: (placement) => graphWithOwnedLabel(placement, { axisLabelTextShapeIds: { origin: "target" } }),
  },
  pointLabelTextShapeIdsByPointId: {
    direction: "data",
    build: (placement) => graphWithOwnedLabel(placement, { pointLabelTextShapeIdsByPointId: { point_1: "target" } }),
  },
  annotationTextShapeIdsByAnnotationId: {
    direction: "data",
    build: (placement) => graphWithOwnedLabel(placement, { annotationTextShapeIdsByAnnotationId: { annotation_1: "target" } }),
  },
  labelTextShapeIds: {
    direction: "data",
    build: (placement) => graphWithOwnedLabel(placement, { labelTextShapeIds: ["target"] }),
  },
  labelTextShapeIdsByCurveId: {
    direction: "data",
    build: (placement) => graphWithOwnedLabel(placement, { labelTextShapeIdsByCurveId: { curve_1: "target" } }),
  },
  sourceTableShapeId: {
    direction: "data",
    build: (placement) => [
      {
        id: "target",
        type: "tableShape",
        x: 0,
        y: 0,
        rotation: 0,
        anchor: placedAnchor(placement),
        props: { w: 200, h: 90, table: textTable([["", "Score"], ["CURRENT_ROW_A", "10"], ["CURRENT_ROW_B", "70"]]) },
      } as OverlayShape,
      {
        id: "referrer",
        type: "chartShape",
        x: 0,
        y: 0,
        rotation: 0,
        anchor: { type: "block", blockId: "p_a", dx: 20, dy: 140 },
        props: {
          w: 320,
          h: 200,
          spec: { version: 1, kind: "bar", orientation: "columns", headerRow: true, labelColumn: true, legend: true, seriesColors: {} },
          sourceTableShapeId: "target",
          dataSnapshot: STALE_SNAPSHOT,
        },
      } as OverlayShape,
    ],
  },
} satisfies Record<string, ReferenceCase>;

describe("flow figures resolve shape references like the printed page", () => {
  it("covers every shape-to-shape reference in the overlay model", () => {
    // 図形の参照を足したらここに載せる。載せないと、その参照が流す形で紙面と同じになるかを誰も確かめない。
    expect(Object.keys(REFERENCE_CASES).sort()).toEqual(shapeReferenceFieldsInOverlayModel());
  });

  describe.each(Object.entries(REFERENCE_CASES))("%s", (_name, referenceCase: ReferenceCase) => {
    it.each(PLACEMENTS)("draws the same parts as print when the target is placed: %s", (placement) => {
      const document = createDocument(referenceCase.build(placement));
      const plan = planFlowFigures(document);
      const flowFigures = flowFigureSvgs(document);

      expect([...flowFigures.keys()].sort()).toEqual(plan.figures.map((figure) => figure.anchorBlockId).sort());
      for (const [anchorBlockId, svg] of flowFigures) {
        const figure = plan.figures.find((candidate) => candidate.anchorBlockId === anchorBlockId)!;
        const printed = new Set(svgParts(printedSvg(document, anchorBlockId, figure.bounds)));
        const parts = svgParts(svg);
        expect(parts.length).toBeGreaterThan(0);
        for (const part of parts) {
          expect(printed, `figure ${anchorBlockId}: ${part.slice(0, 160)}`).toContain(part);
        }
      }

      const figureOf = (shapeId: string) => plan.figures.find((figure) => figure.shapes.some((shape) => shape.id === shapeId));
      if (referenceCase.direction === "position") {
        // 位置の参照は参照先と同じ図に入る。参照先がページ固定なら置き場所が決まらないので両方出さない。
        if (placement === "page") {
          expect(plan.omittedShapeIds).toEqual(expect.arrayContaining(["referrer"]));
          expect(figureOf("referrer")).toBeUndefined();
        } else {
          expect(figureOf("referrer")?.anchorBlockId).toBe(placement === "same" ? "p_a" : "p_b");
          expect(figureOf("target")).toBeDefined();
          expect(figureOf("referrer")).toBe(figureOf("target"));
        }
      } else {
        // 中身の参照は、参照先がどこにあっても参照元の段落で描く。
        expect(figureOf("referrer")?.anchorBlockId).toBe("p_a");
        expect(plan.omittedShapeIds.includes("target")).toBe(placement === "page");
      }
    });
  });

  it("draws a chart from the current table even when the table sits in another paragraph", () => {
    for (const placement of PLACEMENTS) {
      const html = renderToStaticMarkup(
        <FlowSurface document={createDocument(REFERENCE_CASES.sourceTableShapeId.build(placement))} />,
      );
      expect(html, placement).toContain("CURRENT_ROW_A");
      expect(html, placement).not.toContain("STALE_ROW");
    }
  });
});

const STALE_SNAPSHOT: SigmaChartData = {
  labels: ["STALE_ROW_A", "STALE_ROW_B"],
  series: [{ id: "c2", name: "Score", values: [1, 2] }],
};

function placedAnchor(placement: Placement): OverlayAnchor {
  if (placement === "page") return { type: "page" };
  return { type: "block", blockId: placement === "same" ? "p_a" : "p_b", dx: 30, dy: 20 };
}

function graphWithOwnedLabel(placement: Placement, labels: Record<string, unknown>): OverlayShape[] {
  return [
    {
      id: "referrer",
      type: "graph2dShape",
      x: 0,
      y: 0,
      rotation: 0,
      anchor: { type: "block", blockId: "p_a", dx: 40, dy: 60 },
      props: {
        boundsMode: "plot",
        w: 200,
        h: 150,
        spec: {
          kind: "cartesian",
          title: "",
          width: 200,
          height: 150,
          viewBox: { xMin: "-2", xMax: "2", yMin: "-1", yMax: "4" },
          axes: { grid: false, showX: true, showY: true, showTicks: true, xTickStep: "1", yTickStep: "1" },
          curves: [{ id: "curve_1", expr: "x^2", mode: "yOfX", color: "#111111" }],
        },
        ...labels,
      },
    } as OverlayShape,
    textShape("target", "OWNED_LABEL", placedAnchor(placement)),
  ];
}

function textShape(id: string, text: string, anchor?: OverlayAnchor, x = 0, y = 0): OverlayShape {
  return {
    id,
    type: "text",
    x,
    y,
    rotation: 0,
    ...(anchor ? { anchor } : {}),
    props: {
      w: 120,
      h: 19,
      color: "#111111",
      size: "s",
      blocks: [{ type: "paragraph", id: `${id}_p`, children: [{ type: "text", text }] }],
    },
  } as OverlayShape;
}

function textTable(matrix: string[][]): SigmaTableSpec {
  const rowIds = matrix.map((_, index) => `r${index + 1}`);
  const columnIds = (matrix[0] ?? []).map((_, index) => `c${index + 1}`);
  return {
    version: 1,
    kind: "plain",
    columns: columnIds.map((id) => ({ id, width: { mode: "auto" } })),
    rows: rowIds.map((id) => ({ id, height: { mode: "auto" } })),
    cells: matrix.flatMap((row, rowIndex) => row.map((text, columnIndex) => ({
      id: `${rowIds[rowIndex]}-${columnIds[columnIndex]}`,
      rowId: rowIds[rowIndex],
      columnId: columnIds[columnIndex],
      content: [{ type: "paragraph", id: `${rowIds[rowIndex]}-${columnIds[columnIndex]}-p`, children: [{ type: "text", text }] }],
    }))),
    grid: { borderColor: "#111827", borderWidth: 1 },
    defaultCellStyle: {},
  } as SigmaTableSpec;
}

function createDocument(shapes: OverlayShape[]): SigmaDocument {
  const paragraph = (id: string, text: string): SigmaBlock => ({ type: "paragraph", id, children: [{ type: "text", text }] });
  return {
    version: "2.0",
    docId: "doc_flow_references",
    metadata: { title: "Flow references" },
    content: [paragraph("p_a", "ALPHA"), paragraph("p_b", "BETA")],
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

/** 流す形の HTML から、段落ごとの図の SVG を取り出す。 */
function flowFigureSvgs(document: SigmaDocument): Map<string, string> {
  const container = parseHtml(renderToStaticMarkup(<FlowSurface document={document} />));
  const figures = new Map<string, string>();
  for (const figure of Array.from(container.querySelectorAll("figure[data-sigma-doc-flow-figure]"))) {
    figures.set(figure.getAttribute("data-sigma-doc-flow-figure") ?? "", figure.innerHTML);
  }
  return figures;
}

/**
 * 印刷と同じ経路で描いた紙面の SVG。`originBlockId` の段落を原点に置き、ほかの段落は離して置く。
 * 流す形の図は切り出す範囲の左上を原点にした座標で描くので、解いた紙面の図形をまとめてその分ずらす。
 */
function printedSvg(document: SigmaDocument, originBlockId: string, figureBounds: OverlayBounds): string {
  const snapshot = normalizeOverlaySnapshot(document.pageLayout!.overlay!.overlaySnapshot);
  const blockRects = new Map<string, MeasuredBlock>(document.content.map((block, index) => [
    block.id,
    block.id === originBlockId ? { id: block.id, top: 0, left: 0 } : { id: block.id, top: 600 + index * 400, left: 0 },
  ]));
  return exportOverlaySvg(
    resolveShapesPosition(snapshot.shapes, blockRects).map((shape) => moveShape(shape, -figureBounds.x, -figureBounds.y)),
    snapshot.assets,
    { width: 4000, height: 4000, offsetX: -1500, offsetY: -1500 },
  ) ?? "";
}

/** SVG の直下の部品 (図形 1 つぶん) を、同じパーサで書き直した文字列にする。 */
function svgParts(svg: string): string[] {
  const root = parseHtml(svg).querySelector("svg");
  return root
    ? Array.from(root.children).filter((child) => child.tagName.toLowerCase() !== "defs").map((child) => child.outerHTML)
    : [];
}

/** 射影しない文書を描く流す形 (参照を引く範囲も同じ文書)。 */
function FlowSurface({ document }: { document: SigmaDocument }) {
  return <SigmaDocFlowSurface document={document} referenceDocument={document} />;
}

function parseHtml(markup: string) {
  const window = new Window();
  const container = window.document.createElement("div");
  container.innerHTML = markup;
  return container;
}
