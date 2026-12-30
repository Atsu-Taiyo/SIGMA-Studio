import { afterEach, describe, expect, it } from "vitest";

import { estimateBlockRects, type OverlayShape, type SigmaDocument } from "@/features/document";
import { resolveShapePosition } from "@/features/drawing";
import { multiColumnMaterial } from "../../../tests/helpers/multi-column-material";
import { resolveAiOverlayPlacement } from "./ai-overlay-placement";
import {
  forgetMeasuredBlockLayouts,
  getAiBlockRects,
  getAiPlacedOverlayShapes,
  rememberMeasuredBlockLayout,
  type BlockMeasurement,
} from "./measured-block-layout";

/** 推定とは段もページも違う実測。推定が混ざれば、数百 px 以上の差で分かる。 */
function shiftedMeasurement(document: SigmaDocument): BlockMeasurement[] {
  return [...estimateBlockRects(document).values()].map(({ id, left, top, width, height }) => ({
    id, left: left + 431, top: top + 1007, width, height,
  }));
}

function withShapes(document: SigmaDocument, shapes: OverlayShape[]): SigmaDocument {
  return { ...document, pageLayout: { ...document.pageLayout!, overlay: { ...document.pageLayout!.overlay, overlaySnapshot: { version: 1, shapes, assets: {} } } } } as SigmaDocument;
}

afterEach(() => forgetMeasuredBlockLayouts());

describe.each([
  { paper: "A4-portrait", columns: 2 },
  { paper: "B4-landscape", columns: 2 },
  { paper: "B4-landscape", columns: 3 },
] as const)("AI figure placement on $paper with $columns columns", (options) => {
  // 1 段目・途中の段・段の先頭・改段の後・2 ページ目以降。
  it.each(["p_0_a", "p_3_a", "p_6_s2", "p_7_free", "p_9_a", "p_12_free", "p_17_free", "p_23_s3"])(
    "draws a figure anchored to %s at the requested page coordinates",
    (anchorBlockId) => {
      const document = multiColumnMaterial(options);
      const measured = shiftedMeasurement(document);
      rememberMeasuredBlockLayout(document, measured);
      const block = measured.find(({ id }) => id === anchorBlockId)!;
      const requested = { x: block.left + 37, y: block.top + 52 };

      const { anchor } = resolveAiOverlayPlacement({ document, anchorBlockId, ...requested });

      expect(anchor.dx).toBeCloseTo(37);
      expect(anchor.dy).toBeCloseTo(52);
      const drawn = resolveShapePosition({ x: 0, y: 0, anchor }, new Map(measured.map((item) => [item.id, item])));
      expect(drawn.x).toBeCloseTo(requested.x);
      expect(drawn.y).toBeCloseTo(requested.y);
    },
  );
});

describe("getAiBlockRects", () => {
  const document = multiColumnMaterial({ paper: "B4-landscape", columns: 3 });

  it("estimates until the body has been measured, and says which it is", () => {
    expect(getAiBlockRects(document).get("p_0_a")?.measured).toBeUndefined();
    rememberMeasuredBlockLayout(document, shiftedMeasurement(document));
    expect(getAiBlockRects(document).get("p_0_a")?.measured).toBe(true);
  });

  it("keeps the measurement while only figures change, and drops it when the body or the paper does", () => {
    rememberMeasuredBlockLayout(document, shiftedMeasurement(document));
    const figure = { id: "s", type: "geo", x: 0, y: 0, props: { geo: "rectangle", w: 10, h: 10 } } as unknown as OverlayShape;
    expect(getAiBlockRects(structuredClone(withShapes(document, [figure]))).get("p_0_a")?.measured).toBe(true);

    expect(getAiBlockRects({ ...document, content: document.content.slice(1) }).get("p_0_a")?.measured).toBeUndefined();
    const narrower = { ...document.pageLayout!, flow: { ...document.pageLayout!.flow, columnCount: 2 } };
    expect(getAiBlockRects({ ...document, pageLayout: narrower }).get("p_0_a")?.measured).toBeUndefined();
  });

  it("fills in the estimate for a block the page did not report", () => {
    rememberMeasuredBlockLayout(document, shiftedMeasurement(document).filter(({ id }) => id !== "p_5_a"));
    expect(getAiBlockRects(document).get("p_5_a")).toEqual(estimateBlockRects(document).get("p_5_a"));
  });

  it("measures the distance of a split block from where its anchor hangs, not from the piece on view", () => {
    const first = { left: 59, top: 800, width: 397, height: 100 };
    const last = { left: 490, top: 57, width: 397, height: 60 };
    rememberMeasuredBlockLayout(document, [{ id: "p_7_free", left: 59, top: 790, width: 397, height: 160, pieces: { first, last } }]);

    expect(resolveAiOverlayPlacement({ document, anchorBlockId: "p_7_free", x: 500, y: 90 }).anchor).toMatchObject({ dx: 441, dy: -700 });
    // 下に置く図は、読者が見る最後の片の下に来る。
    const below = resolveAiOverlayPlacement({ document, anchorBlockId: "p_7_free", placement: { anchorBlockId: "p_7_free", position: "below", offsetY: 10 } });
    expect(below).toMatchObject({ x: 490, y: 127 });
  });
});

describe("getAiPlacedOverlayShapes", () => {
  it("answers where a figure is drawn, not the x and y last cached in the document", () => {
    const material = multiColumnMaterial({ paper: "B4-landscape", columns: 3 });
    const document = withShapes(material, [{
      id: "s", type: "geo", x: 1, y: -1136, rotation: 0, anchor: { type: "block", blockId: "p_9_a", dx: 5, dy: 6 },
      props: { w: 120, h: 80, geo: "rectangle", fill: "none", color: "#111827", labelColor: "#111827", dash: "solid", size: "m" },
    }]);
    expect(getAiPlacedOverlayShapes(document)[0]).toMatchObject({ x: 1, y: -1136 });

    rememberMeasuredBlockLayout(document, [{ id: "p_9_a", left: 59, top: 1110, width: 397, height: 43 }]);
    expect(getAiPlacedOverlayShapes(document)[0]).toMatchObject({ x: 64, y: 1116 });
  });
});
