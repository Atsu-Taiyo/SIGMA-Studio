import { describe, expect, it } from "vitest";

import { applyStylePatchToSelected, applyStylePatchToShape, canShapeStyleFill, sharedFill } from "./style-patch";
import type { OverlayShape } from "./types";

/**
 * The toolbar used to show "the last value applied" rather than the selection's own fill, so
 * reopening the palette on a saved figure showed the wrong colour and a mixed selection showed one
 * arbitrary shape's value. `sharedFill` is what makes the toolbar read the document.
 */

function rectangle(props: Partial<Record<string, unknown>> = {}): OverlayShape {
  return {
    id: `shape_${Math.random().toString(36).slice(2)}`,
    type: "geo",
    x: 0,
    y: 0,
    props: {
      geo: "rectangle",
      w: 100,
      h: 60,
      fill: "solid",
      fillColor: "#ff0000",
      color: "#111827",
      labelColor: "#111827",
      dash: "solid",
      size: "m",
      ...props,
    },
  } as OverlayShape;
}

function sector(props: Partial<Record<string, unknown>> = {}): OverlayShape {
  return {
    id: "shape_sector",
    type: "arc",
    x: 0,
    y: 0,
    props: {
      kind: "sector",
      r: 40,
      startAngle: 0,
      endAngle: Math.PI / 2,
      fill: "solid",
      fillColor: "#ff0000",
      color: "#111827",
      dash: "solid",
      size: "m",
      ...props,
    },
  } as OverlayShape;
}

function closedPolyline(props: Partial<Record<string, unknown>> = {}): OverlayShape {
  return {
    id: "shape_closed",
    type: "line",
    x: 0,
    y: 0,
    props: {
      kind: "polyline",
      points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: 30 }],
      closed: true,
      fill: "solid",
      fillColor: "#ff0000",
      color: "#111827",
      labelColor: "#111827",
      dash: "solid",
      size: "m",
      ...props,
    },
  } as OverlayShape;
}

const textShape = {
  id: "shape_text",
  type: "text",
  x: 0,
  y: 0,
  props: { w: 100, h: 16, blocks: [], color: "#111827", size: "m" },
} as OverlayShape;

describe("sharedFill", () => {
  it("reports the shared colour and opacity when every shape agrees", () => {
    const shapes = [
      rectangle({ fillOpacity: 0.35 }),
      sector({ fillOpacity: 0.35 }),
      closedPolyline({ fillOpacity: 0.35 }),
    ];

    expect(sharedFill(shapes)).toEqual({ kind: "solid", fillColor: "#ff0000", fillOpacity: 0.35 });
  });

  it("treats an omitted opacity as fully opaque, so it matches an explicit 1", () => {
    expect(sharedFill([rectangle(), rectangle({ fillOpacity: 1 })]))
      .toEqual({ kind: "solid", fillColor: "#ff0000", fillOpacity: 1 });
  });

  it("keeps a fully transparent fill apart from no fill at all", () => {
    // The core of the feature: a 0% red rectangle still has a colour to reopen and edit, while an
    // unfilled one has none. Collapsing these would make 0% unreachable.
    expect(sharedFill([rectangle({ fillOpacity: 0 })]))
      .toEqual({ kind: "solid", fillColor: "#ff0000", fillOpacity: 0 });
    expect(sharedFill([rectangle({ fill: "none" })])).toEqual({ kind: "none" });
    expect(sharedFill([rectangle({ fillOpacity: 0 }), rectangle({ fill: "none" })]))
      .toEqual({ kind: "mixed" });
  });

  it("reports mixed when only the opacity differs", () => {
    expect(sharedFill([rectangle({ fillOpacity: 0.2 }), rectangle({ fillOpacity: 0.8 })]))
      .toEqual({ kind: "mixed" });
  });

  it("reports mixed when only the colour differs", () => {
    expect(sharedFill([rectangle(), rectangle({ fillColor: "#00ff00" })])).toEqual({ kind: "mixed" });
  });

  it("falls back to the stroke colour for a filled shape that stored no fill colour", () => {
    expect(sharedFill([rectangle({ fillColor: undefined, color: "#123456" })]))
      .toEqual({ kind: "solid", fillColor: "#123456", fillOpacity: 1 });
  });

  it("ignores shapes that cannot take a fill", () => {
    expect(sharedFill([sector({ kind: "arc" }), rectangle({ fillOpacity: 0.5 })]))
      .toEqual({ kind: "solid", fillColor: "#ff0000", fillOpacity: 0.5 });
    expect(sharedFill([textShape])).toEqual({ kind: "none" });
    expect(sharedFill([])).toEqual({ kind: "unavailable" });
  });

  it("reports mixed when a group member disagrees with the top-level selection", () => {
    // Confirming writes through groups, so the summary has to read the expanded set. Reading only
    // the top level would show one value for a mixed selection and then overwrite the member.
    const member = { ...rectangle({ fillOpacity: 0.2 }), id: "shape_member", parentId: "shape_group" } as OverlayShape;

    expect(sharedFill([rectangle({ fillOpacity: 1 }), member])).toEqual({ kind: "mixed" });
  });

  it("covers exactly the shapes the fill controls are enabled for", () => {
    // `canShapeStyleFill` decides whether the toolbar button is live; `sharedFill` decides what it
    // shows. If the two disagreed, an enabled button would report "unavailable".
    for (const shape of [textShape, rectangle(), sector(), closedPolyline()]) {
      expect(canShapeStyleFill(shape)).toBe(true);
      expect(sharedFill([shape]).kind).not.toBe("unavailable");
    }
    const openArc = sector({ kind: "arc" });
    const openPolyline = closedPolyline({ closed: false });
    for (const shape of [openArc, openPolyline]) {
      expect(canShapeStyleFill(shape)).toBe(false);
      expect(sharedFill([shape])).toEqual({ kind: "unavailable" });
    }
  });
});

describe("applying a fill patch", () => {
  it("decorates a text box without changing its glyph colour, font or content", () => {
    const styled = applyStylePatchToShape(textShape, {
      fill: "solid", fillColor: "#ffffff", fillOpacity: 0.6,
      color: "#dc2626", dash: "dotted", size: "xl", strokeOpacity: 0.8,
    });
    expect(styled).toMatchObject({ type: "text", props: {
      color: "#111827", size: "m", blocks: [], w: 100, h: 16,
      fill: "solid", fillColor: "#ffffff", fillOpacity: 0.6,
      strokeColor: "#dc2626", dash: "dotted", strokeWidth: "xl", strokeOpacity: 0.8,
    } });
    expect(sharedFill([styled])).toEqual({ kind: "solid", fillColor: "#ffffff", fillOpacity: 0.6 });
  });
  it.each([
    ["geo", rectangle],
    ["sector", sector],
    ["closed line", closedPolyline],
  ])("writes a zero opacity onto a %s instead of dropping it", (_label, make) => {
    const patched = applyStylePatchToShape(make(), { fill: "solid", fillColor: "#0000ff", fillOpacity: 0 });

    expect(sharedFill([patched])).toEqual({ kind: "solid", fillColor: "#0000ff", fillOpacity: 0 });
  });

  it("keeps the stored opacity when a patch changes only the colour", () => {
    // The colour shortcuts and the palette swatches deliberately omit `fillOpacity` so that picking
    // a new colour does not silently reset a figure back to opaque.
    const patched = applyStylePatchToShape(rectangle({ fillOpacity: 0.4 }), { fill: "solid", fillColor: "#0000ff" });

    expect(sharedFill([patched])).toEqual({ kind: "solid", fillColor: "#0000ff", fillOpacity: 0.4 });
  });
});

describe("applyStylePatchToShape on solids", () => {
  function prism(props: Partial<Record<string, unknown>> = {}): OverlayShape {
    return rectangle({
      geo: "prism",
      baseSides: 3,
      fill: "none",
      dash: "solid",
      solidEdgeDash: ["solid", "solid", "solid", "solid", "solid", "solid", "dashed", "dashed", "dashed"],
      ...props,
    });
  }

  it("makes every edge the chosen line style when the whole solid takes a line style", () => {
    const styled = applyStylePatchToShape(prism(), { dash: "dotted" });
    expect(styled.type === "geo" && styled.props.dash).toBe("dotted");
    // 辺ごとの指定は捨てる。残すと、全体の線種を変えたのに一部の辺だけ変わらない。
    expect(styled.type === "geo" && styled.props.solidEdgeDash).toBeUndefined();
  });

  it("keeps the per-edge line styles when the patch does not touch the line style", () => {
    const shape = prism();
    const styled = applyStylePatchToShape(shape, { color: "#dc2626", size: "l" });
    expect(styled.type === "geo" && styled.props).toMatchObject({
      color: "#dc2626",
      size: "l",
      solidEdgeDash: shape.type === "geo" ? shape.props.solidEdgeDash : undefined,
    });
  });

  it("does not add edge styles to a plane shape", () => {
    const styled = applyStylePatchToShape(rectangle(), { dash: "dashed" });
    expect(styled.type === "geo" && styled.props).not.toHaveProperty("solidEdgeDash");
  });
});

describe("applyStylePatchToShape on solid line widths", () => {
  function prism(props: Partial<Record<string, unknown>> = {}): OverlayShape {
    return rectangle({ geo: "prism", baseSides: 3, fill: "none", size: "m", solidEdgeSize: ["s", "xl"], ...props });
  }

  it("makes every edge the chosen width when the whole solid takes a width, dropping the per-edge widths", () => {
    const styled = applyStylePatchToShape(prism(), { size: "l" });
    expect(styled.type === "geo" && styled.props.size).toBe("l");
    expect(styled.type === "geo" && styled.props.solidEdgeSize).toBeUndefined();
  });

  it("keeps the per-edge widths when the patch does not touch the width", () => {
    const styled = applyStylePatchToShape(prism(), { color: "#dc2626", dash: "dashed" });
    expect(styled.type === "geo" && styled.props.solidEdgeSize).toEqual(["s", "xl"]);
  });
});

describe("applyStylePatchToSelected on one edge of a solid", () => {
  const prism = (): OverlayShape => ({ ...rectangle({ geo: "prism", baseSides: 3, fill: "none", dash: "solid", size: "m" }), id: "solid" });

  it("gives the line style and the width to that edge only, and the color to the whole solid", () => {
    const styled = applyStylePatchToSelected(prism(), { dash: "dashed", size: "xl", color: "#dc2626" }, { shapeId: "solid", index: 4 });
    expect(styled.type === "geo" && styled.props).toMatchObject({
      dash: "solid", size: "m", color: "#dc2626",
      solidEdgeDash: ["solid", "solid", "solid", "solid", "dashed", "solid", "solid", "solid", "solid"],
      solidEdgeSize: ["m", "m", "m", "m", "xl", "m", "m", "m", "m"],
    });
  });

  it("styles the whole solid without an edge, and no other shape with the edge of a solid", () => {
    const whole = applyStylePatchToSelected(prism(), { dash: "dashed", size: "xl" });
    expect(whole).toEqual(applyStylePatchToShape(prism(), { dash: "dashed", size: "xl" }));
    const other = { ...rectangle(), id: "other" } as OverlayShape;
    expect(applyStylePatchToSelected(other, { dash: "dashed", fillColor: "#00ff00" }, { shapeId: "solid", index: 0 }))
      .toEqual(applyStylePatchToShape(other, { fillColor: "#00ff00" }));
  });
});

describe("saved custom dash", () => {
  it("keeps an imported pattern for other style edits and clears it when the user chooses a dash preset", () => {
    const imported = rectangle({ dash: "dashed", dashPattern: [0.625, 0.625] });
    const recolored = applyStylePatchToShape(imported, { color: "#123456" });
    expect(recolored.type === "geo" && recolored.props.dashPattern).toEqual([0.625, 0.625]);
    const restyled = applyStylePatchToShape(recolored, { dash: "dotted" });
    expect(restyled.type === "geo" && restyled.props.dashPattern).toBeUndefined();
    expect(restyled.type === "geo" && restyled.props.dash).toBe("dotted");
  });
});
