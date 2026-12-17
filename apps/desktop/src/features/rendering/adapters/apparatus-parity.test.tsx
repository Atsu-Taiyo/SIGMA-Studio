// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { OverlayShapeReadOnlyView } from "@/components/editor/overlay-canvas/shape-renderer";
import { apparatusKinds } from "@/features/document/apparatus-validation";
import { apparatusFixture as shape } from "../../../../tests/helpers/apparatus";
import { apparatusAnchor, apparatusRoute, liquidSurface } from "./apparatus-geometry";
import { exportOverlaySvg } from "./svg";

function diagram(markup: string) {
  const root = document.createElement("div");
  root.innerHTML = markup;
  return root.querySelector(".apparatus-svg")!;
}

it("shares one sanitized drawing between the canvas and the PDF/TeX serializer", () => {
  const editor = diagram(renderToStaticMarkup(<OverlayShapeReadOnlyView assets={{}} shape={shape} />));
  const output = diagram(exportOverlaySvg([shape], {})!);
  // Separate React roots give <defs> different prefixes. Check the actual references before normalizing them.
  const drawing = (svg: Element) => {
    for (const [, id] of svg.outerHTML.matchAll(/url\(#([^)]+)\)/gu)) expect(svg.querySelector(`[id="${id}"]`)).not.toBeNull();
    return svg.outerHTML.replace(/app-[\w-]+?-(?=\d+-[a-z])/gu, "app-");
  };
  expect(drawing(output)).toEqual(drawing(editor));
  expect(output.textContent).toContain("6 V");
  expect(output.querySelectorAll("polyline")).toHaveLength(2);
  expect(output.querySelectorAll("[data-apparatus-part] > g > circle")).toHaveLength(9);
  for (const kind of apparatusKinds) {
    const part = { ...shape.props.spec.parts[0], kind, label: "<script>", angle: 30, level: 50 };
    const spec = { ...shape.props.spec, parts: [part], connections: [] };
    const svg = diagram(exportOverlaySvg([{ ...shape, props: { ...shape.props, spec } }], {})!);
    expect(svg.querySelector("script")).toBeNull();
    expect(svg.textContent).toContain("<script>");
    expect(svg.outerHTML).not.toMatch(/NaN|Infinity/);
    expect(svg.querySelector("[data-apparatus-part] > g")?.querySelector("path, rect, ellipse"), kind).toBeTruthy();
  }
});

it("tracks the transformed anchor and keeps the liquid level horizontal", () => {
  const spec = structuredClone(shape.props.spec);
  const p = spec.parts[2];
  const map = new Map(spec.parts.map(item => [item.key, item]));
  const wire = spec.connections[0];
  expect(apparatusRoute(map, wire).at(-1)).toEqual({ x: 51, y: 58 });
  Object.assign(p, { x: 60, angle: 90, height: 80 });
  expect(apparatusAnchor(p, wire.to)).toEqual({ x: 113, y: 98 });
  expect(apparatusRoute(map, wire).at(-1)).toEqual({ x: 113, y: 98 });
  expect(liquidSurface(p, 100)).toBeCloseTo(27);
});
