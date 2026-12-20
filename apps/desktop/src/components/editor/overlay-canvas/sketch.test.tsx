import legacyShapes from "./legacy-946-shapes.json";
import { isOverlayShape } from "@/features/document/overlay-validation";
import { changeOverlayShapeType } from "./shape-type-change";
import { cloneOverlayShapesForPaste, createOverlayClipboardPayload } from "@/lib/editor-clipboard";
import { styledGeoPath, sketchLine } from "@/features/rendering/adapters/react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { GeoSvgBody } from "./shape-renderer";
import { buildInsertShape } from "./shapes/create-shape";
import { applyStylePatchToShape } from "./style-patch";
import { normalizeStyleDefaults } from "@/features/drawing/shape-style-defaults";
import { normalizeOverlaySnapshot } from "@/features/document/overlay-snapshot";

it.each(["rectangle", "ellipse", "diamond", "triangle"] as const)("keeps %s strokes stable across reload and preserves old geometry", command => {
  const shape = buildInsertShape({ kind: "insert", command }, { x: 0, y: 0 }, { x: 120, y: 70 }, "example");
  if (shape?.type !== "geo") throw Error();
  const svg = (item: typeof shape) => renderToStaticMarkup(<GeoSvgBody shape={item} />);
  const styled = applyStylePatchToShape(shape, { roughness: 1 });
  if (styled.type !== "geo") throw Error();
  expect(svg(styled)).toContain("<path");
  const [copy] = normalizeOverlaySnapshot(JSON.parse(JSON.stringify({ version: 1, assets: {}, shapes: [styled] }))).shapes;
  if (copy.type !== "geo") throw Error();
  expect(svg(copy)).toBe(svg(styled));
  expect(svg({ ...copy, id: "another" })).not.toBe(svg(styled));
  expect(svg({ ...copy, props: { ...copy.props, roughness: 0 } })).toBe(svg(shape));
});

it.each(["rectangle", "diamond"] as const)("rounds and restores %s corners independently", command => {
  const shape = buildInsertShape({ kind: "insert", command }, { x: 0, y: 0 }, { x: 100, y: 60 }, "corners");
  if (shape?.type !== "geo") throw Error();
  const rounded = applyStylePatchToShape(shape, { rounded: true });
  const sharp = applyStylePatchToShape(rounded, { rounded: false });
  if (rounded.type !== "geo" || sharp.type !== "geo") throw Error();
  const svg = (item: typeof shape) => renderToStaticMarkup(<GeoSvgBody shape={item} />);
  expect(svg(rounded)).not.toBe(svg(shape));
  expect(svg(sharp)).toBe(svg(shape));
});

it("paints the outline once, even for a translucent dashed stroke", () => {
  const shape = buildInsertShape({ kind: "insert", command: "rectangle" }, { x: 0, y: 0 }, { x: 160, y: 80 }, "once");
  if (shape?.type !== "geo") throw Error();
  const styled = { ...shape, props: { ...shape.props, roughness: 1 as const, strokeOpacity: 0.4, dash: "dashed" as const } };
  expect(styledGeoPath(styled)?.match(/C/g)).toHaveLength(4);
  expect(renderToStaticMarkup(<GeoSvgBody shape={styled} />).match(/stroke-opacity="0.4"/g)).toHaveLength(1);
});

it("closes the light ellipse with matching tangent vectors", () => {
  const shape = buildInsertShape({ kind: "insert", command: "ellipse" }, { x: 0, y: 0 }, { x: 90, y: 50 }, "oval");
  if (shape?.type !== "geo") throw Error();
  shape.props.roughness = 1;
  const coords = styledGeoPath(shape)!.match(/-?[\d.]+/g)!.map(Number);
  for (const i of [0, 1]) {
    expect(coords.at(-2 + i)).toBe(coords[i]);
    expect(coords.at(-4 + i)! + coords[i+2]).toBeCloseTo(2 * coords[i], 2);
  }
});

it.each(["rectangle", "diamond"] as const)("draws a rounded %s with its four sides and four corners only", command => {
  const shape = buildInsertShape({ kind: "insert", command }, { x: 0, y: 0 }, { x: 160, y: 80 }, "seam");
  if (shape?.type !== "geo") throw Error();
  const styled = applyStylePatchToShape(applyStylePatchToShape(shape, { rounded: true }), { roughness: 1 });
  if (styled.type !== "geo") throw Error();
  expect(styledGeoPath(styled)?.match(/C/g)).toHaveLength(8);
});

it("knows only plain and sketched lines: any other level is refused and never becomes a default", () => {
  for (const command of ["rectangle", "line", "arrow"] as const) {
    const shape = buildInsertShape({ kind: "insert", command }, { x: 0, y: 0 }, { x: 100, y: 60 }, "levels");
    if (!shape) throw Error();
    const at = (roughness: unknown) => isOverlayShape({ ...shape, props: { ...shape.props, roughness } });
    expect([undefined, 0, 1].map(at)).toEqual([true, true, true]);
    expect([2, 3, 0.5, "1", null].map(at)).toEqual([false, false, false, false, false]);
  }
  expect(normalizeStyleDefaults({ roughness: 1 }).roughness).toBe(1);
  expect(normalizeStyleDefaults({ roughness: 2 }).roughness).toBeUndefined();
});

// Captured by running the actual v0.2026.946 commands below, with only ids replaced.
it("allows every recorded 946 shape through validation and reload", () => {
  for (const shape of legacyShapes) expect(isOverlayShape(shape)).toBe(true);
  const snapshot = normalizeOverlaySnapshot({ version: 1, assets: {}, shapes: legacyShapes });
  expect(snapshot.shapes.map(shape => shape.id)).toEqual(legacyShapes.map(shape => shape.id));
});

// Replay v0.2026.946 (05668db5) operations against a new client's shape. The old
// client copies unknown props verbatim, while its type picker rebuilds the props.
it("accepts old-client copies, restyles and type changes, including concurrent stale props", () => {
  const diamond = buildInsertShape({ kind: "insert", command: "diamond" }, { x: 0, y: 0 }, { x: 160, y: 100 }, "old");
  if (diamond?.type !== "geo") throw Error();
  Object.assign(diamond.props, { roughness: 1, roundedDiamond: true });
  const [copy] = cloneOverlayShapesForPaste(createOverlayClipboardPayload([diamond], {})).shapes;
  const edited = applyStylePatchToShape(copy, { dash: "dashed" });
  expect(edited.props).toMatchObject({ roughness: 1, roundedDiamond: true });
  const changes = (["rectangle", "ellipse", "sphere", "arrow", "freehand", "curve", "arc", "sector", "callout"] as const)
    .map(command => changeOverlayShapeType(edited, command)!);
  for (const item of [copy, edited, ...changes]) expect(isOverlayShape(item)).toBe(true);
  for (const item of changes) {
    const stale = { ...item, props: { ...item.props, roughness: 1, roundedDiamond: true } };
    expect(isOverlayShape(stale)).toBe(true);
    if (item.type === "geo" && item.props.geo === "sphere") {
      Object.assign(item.props, stale.props);
      expect(styledGeoPath(item)).toBeUndefined();
    }
    if (item.type === "line") {
      Object.assign(item.props, stale.props);
      expect(sketchLine(item, item.props.points)).toBeUndefined();
    }
  }
});
