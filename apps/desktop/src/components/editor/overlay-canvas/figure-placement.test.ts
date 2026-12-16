import { describe, expect, it } from "vitest";
import { getPageMetrics, mmToPx, type OverlayGeoShape, type OverlayLineShape } from "@/features/document";
import { createTranslator } from "@/lib/i18n";
import { alignPlacement, changeLineEnd, changeSize, edgePosition, lineEnds, placementArea, placementBounds, selectionBox } from "./figure-placement";

const rectangle: OverlayGeoShape = {
  id: "frame", type: "geo", x: -20, y: -45,
  props: { w: 100, h: 20, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
};
const edges = { horizontal: "right", vertical: "bottom" } as const;

describe("page-relative placement", () => {
  it("keeps right and bottom distances when resizing and turning the frame", () => {
    const sized = changeSize(rectangle, { w: mmToPx(24.1), h: mmToPx(8) }, edges);
    const turned = changeSize(sized, { degrees: 90 }, edges);
    for (const shape of [sized, turned]) {
      const corner = edgePosition(placementBounds(shape), edges);
      expect(corner.x).toBeCloseTo(80);
      expect(corner.y).toBeCloseTo(-25);
    }
    expect(placementBounds(turned).h).toBeCloseTo(mmToPx(24.1));
    expect(rectangle.x).toBe(-20);
  });

  it("uses page, margin and selection coordinates even above the footer", () => {
    const metrics = getPageMetrics();
    const { page, margins } = placementArea(metrics, { x: -metrics.margins.leftPx, y: -mmToPx(284) });
    const left = alignPlacement([rectangle], page, "left")[0];
    expect(left.x).toBeCloseTo(-metrics.margins.leftPx);
    const bottom = alignPlacement([left], page, "bottom")[0];
    expect(bottom.y + 20).toBeCloseTo(mmToPx(13));
    const top = alignPlacement([bottom], margins, "top")[0];
    expect(top.y).toBeCloseTo(metrics.margins.topPx - mmToPx(284));
    const pair = [top, { ...rectangle, id: "right", x: 400 }];
    const aligned = alignPlacement(pair, selectionBox(pair), "center");
    expect(aligned[0].x).toBeCloseTo(aligned[1].x);
    expect(aligned[0].y).toBe(top.y);
  });

  it("holds the far end of a rotated and flipped line still", () => {
    const line: OverlayLineShape = { id: "line", type: "line", x: 20, y: 10, rotation: Math.PI / 6, flipX: true,
      props: { points: [{ x: 0, y: 5 }, { x: 30, y: 7 }], color: "black", size: "s", closed: false, dash: "solid" } };
    const before = lineEnds(line)!;
    const after = lineEnds(changeLineEnd(line, 0, { x: -20 }))!;
    expect(after[0].x).toBeCloseTo(-20);
    expect(after[0].y).toBeCloseTo(before[0].y);
    expect(after[1].x).toBeCloseTo(before[1].x);
    expect(after[1].y).toBeCloseTo(before[1].y);
  });

  it("labels the common editing scope in English", () => {
    const t = createTranslator("en", "shape");
    expect(t("placement.title")).toBe("Position and size");
    expect(t("placement.shared")).toContain("all pages");
  });
});
