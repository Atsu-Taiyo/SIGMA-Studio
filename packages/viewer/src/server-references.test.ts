import { describe, expect, it } from "vitest";

import { connectedLine, shapeReferenceFieldsInOverlayModel } from "../../../apps/desktop/tests/helpers/overlay-reference-fields";
import {
  renderSigmaDocHtml,
  type OverlayAnchor,
  type OverlayShape,
  type SigmaDocument,
  type SigmaDocViewerPart,
} from "./server";

/**
 * 公開 API `renderSigmaDocHtml` の、図形どうしの参照の回帰テスト。
 *
 * 描く図形は `visibleParts` と段落ごとの図で絞られるが、参照は絞る前の文書から引く。参照の種類ごとに、
 * 参照先を同じ段落・別の段落・ページ固定・解答の領域に置き、README の呼び方 (指定なし・["problem"]・
 * ["problem", "solution", "comments"]) で書き出す。どの組み合わせでも:
 * - 流す形の各図は、`visibleParts` を指定しない書き出しの同じ段落の図と同じ部品からできている
 *   (指定しない書き出しが紙面と同じになることは、アプリ側の `flow-figure-references.test.tsx` が確かめる)。
 * - グラフは今の表の値で描かれ、作ったときの控え (`dataSnapshot`) には戻らない。
 * - 見せない部分 (ページ固定・選ばなかった領域) にある参照先は HTML に出ない。
 */
type Placement = "same" | "other" | "page" | "solution";

interface ReferenceCase {
  /** `position`: 参照元は参照先と同じ所に描く。`data`: 参照元は段落 p_a に描き、参照先から中身を引く。 */
  direction: "position" | "data";
  /** 参照元と参照先を含む図形。参照先は `placement` に置く。 */
  build: (placement: Placement) => OverlayShape[];
  /** 参照元・参照先が HTML に出たかを見分ける文字。 */
  referrerMarker?: string;
  targetMarker: string;
}

const PLACEMENTS: readonly Placement[] = ["same", "other", "page", "solution"];
const README_CALLS: ReadonlyArray<{ name: string; visibleParts: SigmaDocViewerPart[] | undefined }> = [
  { name: "visibleParts unset", visibleParts: undefined },
  { name: 'visibleParts ["problem"]', visibleParts: ["problem"] },
  { name: 'visibleParts ["problem", "solution", "comments"]', visibleParts: ["problem", "solution", "comments"] },
];

function connectionCase(field: "startConnection" | "endConnection"): ReferenceCase {
  return {
    direction: "data",
    targetMarker: "REF_TARGET_TEXT",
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
    referrerMarker: "REF_LABEL_TEXT",
    targetMarker: "REF_TARGET_TEXT",
    build: (placement) => [
      textShape("target", "REF_TARGET_TEXT", placedAnchor(placement)),
      textShape("referrer", "REF_LABEL_TEXT", { type: "shape", shapeId: "target", rx: 1, ry: 0, dx: 4, dy: -8 }),
    ],
  },
  parentId: {
    direction: "position",
    referrerMarker: "REF_CHILD_ONE",
    targetMarker: "REF_CHILD_TWO",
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
      { ...textShape("referrer", "REF_CHILD_ONE", undefined, 30, 20), parentId: "target" } as OverlayShape,
      { ...textShape("child_two", "REF_CHILD_TWO", undefined, 80, 40), parentId: "target" } as OverlayShape,
    ],
  },
  axisLabelTextShapeIds: {
    direction: "data",
    targetMarker: "REF_OWNED_LABEL",
    build: (placement) => graphWithOwnedLabel(placement, { axisLabelTextShapeIds: { origin: "target" } }),
  },
  pointLabelTextShapeIdsByPointId: {
    direction: "data",
    targetMarker: "REF_OWNED_LABEL",
    build: (placement) => graphWithOwnedLabel(placement, { pointLabelTextShapeIdsByPointId: { point_1: "target" } }),
  },
  annotationTextShapeIdsByAnnotationId: {
    direction: "data",
    targetMarker: "REF_OWNED_LABEL",
    build: (placement) => graphWithOwnedLabel(placement, { annotationTextShapeIdsByAnnotationId: { annotation_1: "target" } }),
  },
  labelTextShapeIds: {
    direction: "data",
    targetMarker: "REF_OWNED_LABEL",
    build: (placement) => graphWithOwnedLabel(placement, { labelTextShapeIds: ["target"] }),
  },
  labelTextShapeIdsByCurveId: {
    direction: "data",
    targetMarker: "REF_OWNED_LABEL",
    build: (placement) => graphWithOwnedLabel(placement, { labelTextShapeIdsByCurveId: { curve_1: "target" } }),
  },
  sourceTableShapeId: {
    direction: "data",
    // 表の左上は集計に使わないので、表そのものが出たときだけ HTML に現れる。
    targetMarker: "REF_TABLE_CORNER",
    build: (placement) => chartWithTable(placedAnchor(placement)),
  },
} satisfies Record<string, ReferenceCase>;

describe("renderSigmaDocHtml resolves shape references from the whole document", () => {
  it("draws a connected line at the resolved edge and preserves the same SVG without metadata", () => {
    const box: OverlayShape = {
      id: "box", type: "geo", anchor: placedAnchor("same"), x: 30, y: 20,
      props: { geo: "rectangle", w: 120, h: 80, fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
    };
    function draw(y: number, attached = false) {
      const line: OverlayShape = {
        id: "line", type: "line", x: 240, y: 110, anchor: { type: "block", blockId: "p_a", dx: 240, dy: 110 },
        props: {
          kind: "polyline", points: [{ x: 0, y: 0 }, { x: -90, y }], closed: false, dash: "solid", color: "black", size: "m",
          ...(attached ? { endConnection: { shapeId: "box", rx: 1, ry: 0.5 } } : {}),
        },
      };
      return flowFigureSvgs(renderSigmaDocHtml(createDocument([box, line])).html).get("p_a");
    }
    const attached = draw(0, true);
    expect(attached).toContain("<polyline");
    expect(attached).toBe(draw(-50));
    expect(attached).not.toBe(draw(0));
  });

  it("covers every shape-to-shape reference in the overlay model", () => {
    expect(Object.keys(REFERENCE_CASES).sort()).toEqual(shapeReferenceFieldsInOverlayModel());
  });

  describe.each(Object.entries(REFERENCE_CASES))("%s", (_name, referenceCase: ReferenceCase) => {
    describe.each(README_CALLS)("$name", ({ visibleParts }) => {
      it.each(PLACEMENTS)("draws what the whole document draws with the target placed: %s", (placement) => {
        const document = createDocument(referenceCase.build(placement));
        const { html } = renderSigmaDocHtml(document, { visibleParts });
        const targetShown = isPlacementShown(placement, visibleParts);

        const figures = flowFigureSvgs(html);
        const wholeFigures = flowFigureSvgs(renderSigmaDocHtml(document).html);
        for (const [anchorBlockId, svg] of figures) {
          const whole = new Set(svgParts(wholeFigures.get(anchorBlockId) ?? ""));
          const parts = svgParts(svg);
          expect(parts.length).toBeGreaterThan(0);
          for (const part of parts) {
            expect(whole, `figure ${anchorBlockId}: ${part.slice(0, 160)}`).toContain(part);
          }
        }

        expect(html.includes(referenceCase.targetMarker), "target in HTML").toBe(targetShown);
        if (referenceCase.direction === "position") {
          // 位置の参照は参照先と同じ所に描く。参照先が出ない所にあれば、参照元も出さない。
          expect(html.includes(referenceCase.referrerMarker!), "referrer in HTML").toBe(targetShown);
        } else {
          // 中身の参照は、参照先がどこにあっても参照元の段落で描く。
          expect(figures.has("p_a")).toBe(true);
        }
      });
    });
  });

  // README の「表示する部分」の呼び方そのままで、ページに固定した表を更新したあと。
  it.each(README_CALLS)("draws a chart from the updated page-fixed table: $name", ({ visibleParts }) => {
    const { html } = renderSigmaDocHtml(createDocument(chartWithTable({ type: "page" })), { visibleParts });

    const chartFigure = flowFigureSvgs(html).get("p_a") ?? "";
    expect(chartFigure).toContain("chart-shape-svg");
    expect(chartFigure).toContain("REF_CURRENT_ROW_A");
    expect(html).not.toContain("REF_STALE_ROW");
    // ページに固定した表は流す形に置けないので出さない (参照には使う)。
    expect(html).not.toContain("REF_TABLE_CORNER");
  });

  it("keeps a table in a hidden area out of the HTML while its chart reads it", () => {
    const { html } = renderSigmaDocHtml(createDocument(chartWithTable(placedAnchor("solution"))), { visibleParts: ["problem"] });

    expect(html).not.toContain("REF_TABLE_CORNER");
    expect(html).not.toContain("REF_SOLUTION");
    expect(flowFigureSvgs(html).get("p_a")).toContain("REF_CURRENT_ROW_A");
    expect(html).not.toContain("REF_STALE_ROW");
  });
});

function isPlacementShown(placement: Placement, visibleParts: readonly SigmaDocViewerPart[] | undefined): boolean {
  if (placement === "page") return false;
  if (placement === "solution") return visibleParts === undefined || visibleParts.includes("solution");
  return true;
}

function placedAnchor(placement: Placement): OverlayAnchor {
  if (placement === "page") return { type: "page" };
  const blockId = { same: "p_a", other: "p_b", solution: "p_s" }[placement];
  return { type: "block", blockId, dx: 30, dy: 20 };
}

function chartWithTable(tableAnchor: OverlayAnchor): OverlayShape[] {
  return [
    {
      id: "target",
      type: "tableShape",
      x: 30,
      y: 20,
      rotation: 0,
      anchor: tableAnchor,
      props: {
        w: 200,
        h: 90,
        table: textTable([
          ["REF_TABLE_CORNER", "Score"],
          ["REF_CURRENT_ROW_A", "10"],
          ["REF_CURRENT_ROW_B", "70"],
        ]),
      },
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
        spec: { version: 1, kind: "bar", orientation: "columns", headerRow: true, labelColumn: true, legend: false, seriesColors: {} },
        sourceTableShapeId: "target",
        // 表を更新する前に保存された集計。
        dataSnapshot: { labels: ["REF_STALE_ROW_A", "REF_STALE_ROW_B"], series: [{ id: "c2", name: "Score", values: [1, 2] }] },
      },
    } as OverlayShape,
  ];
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
    textShape("target", "REF_OWNED_LABEL", placedAnchor(placement), 30, 20),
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

function textTable(matrix: string[][]) {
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
  };
}

/** 問題 1 つの教材。問題文に段落 p_a・p_b、解答に p_s、コメントに p_h。 */
function createDocument(shapes: OverlayShape[]): SigmaDocument {
  const paragraph = (id: string, text: string) => ({ type: "paragraph", id, children: [{ type: "text", text }] });
  return {
    version: "2.0",
    docId: "doc_reference_matrix",
    metadata: { title: "Reference matrix" },
    content: [{
      type: "problem",
      id: "problem_refs",
      tags: [],
      lead: [],
      prompt: [paragraph("p_a", "REF_PROMPT_A"), paragraph("p_b", "REF_PROMPT_B")],
      hints: [paragraph("p_h", "REF_HINT")],
      solution: [paragraph("p_s", "REF_SOLUTION")],
    }],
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
  } as unknown as SigmaDocument;
}

/** 流す形の HTML から、段落ごとの図の SVG を取り出す。 */
function flowFigureSvgs(html: string): Map<string, string> {
  const container = parseHtml(html);
  const figures = new Map<string, string>();
  for (const figure of Array.from(container.querySelectorAll("figure[data-sigma-doc-flow-figure]"))) {
    figures.set(figure.getAttribute("data-sigma-doc-flow-figure") ?? "", figure.innerHTML);
  }
  return figures;
}

/** SVG の直下の部品 (図形 1 つぶん) を、同じパーサで書き直した文字列にする。 */
function svgParts(svg: string): string[] {
  const root = parseHtml(svg).querySelector("svg");
  return root
    ? Array.from(root.children).filter((child) => child.tagName.toLowerCase() !== "defs").map((child) => child.outerHTML)
    : [];
}

function parseHtml(markup: string): HTMLDivElement {
  const container = window.document.createElement("div");
  container.innerHTML = markup;
  return container;
}
