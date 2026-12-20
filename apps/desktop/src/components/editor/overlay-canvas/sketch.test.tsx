import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { GeoSvgBody } from "./shape-renderer";
import { buildInsertShape } from "./shapes/create-shape";
import { applyStylePatchToShape } from "./style-patch";
import { normalizeOverlaySnapshot } from "@/features/document/overlay-snapshot";

it.each(["rectangle", "ellipse", "diamond", "triangle"] as const)("keeps %s strokes stable across reload and preserves old geometry", command => {
  const shape = buildInsertShape({ kind: "insert", command }, { x: 0, y: 0 }, { x: 120, y: 70 }, "example");
  if (shape?.type !== "geo") throw Error();
  const svg = (item: typeof shape) => renderToStaticMarkup(<GeoSvgBody shape={item} />);
  const styled = applyStylePatchToShape(shape, { roughness: 2 });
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
