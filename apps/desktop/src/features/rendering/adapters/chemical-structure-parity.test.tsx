// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { OverlayShapeReadOnlyView } from "@/components/editor/overlay-canvas/shape-renderer";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { TEX_BODY_FONT_FAMILY, type ChemicalStructureSpec } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { chargedStructures } from "../../../../tests/helpers/charged-structures";
import { methanol } from "../../../../tests/helpers/chemistry";
import * as layout from "./chemical-structure-layout";
import { exportOverlaySvg } from "./svg";

const spec = methanol.props.spec;

function structure(markup: string) {
  const container = document.createElement("div");
  container.innerHTML = markup;
  return container.querySelector(".chemical-structure-svg")!;
}

it("uses the same SVG after sharing and for live and printed overlays", () => {
  const doc = createBlankDocument();
  doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, shapes: [methanol], assets: {} } };
  const shared = new SharedDocument();
  try {
    shared.initialize(JSON.parse(JSON.stringify(doc)), { sharedDocumentId: "chem", epoch: 1 });
    const [shape] = parseSigmaDocument(shared.project()).pageLayout!.overlay!.overlaySnapshot!.shapes;
    const editor = structure(renderToStaticMarkup(<OverlayShapeReadOnlyView assets={{}} shape={shape} />));
    expect(editor.textContent).toBe("H3COH");
    expect(editor.getAttribute("font-family")).toBe(TEX_BODY_FONT_FAMILY);
    expect(structure(exportOverlaySvg([shape], {})!).outerHTML).toBe(editor.outerHTML);
    const resized = structure(exportOverlaySvg([{ ...methanol, props: { spec, w: 400, h: 80 } }], {})!);
    expect(resized.innerHTML).toBe(editor.innerHTML);
    expect(resized.getAttribute("viewBox")).toBe(editor.getAttribute("viewBox"));
    expect(resized.getAttribute("preserveAspectRatio")).toBe("xMidYMid meet");
    expect(resized.getAttribute("width")).toBe("400");
  } finally {
    shared.destroy();
  }
});

it("keeps ion signs and electron positions identical after a shared update", () => {
  const doc = createBlankDocument();
  const source = new SharedDocument();
  source.initialize(JSON.parse(JSON.stringify(doc)), { sharedDocumentId: "ions", epoch: 1 });
  const peer = new SharedDocument(source.snapshot());
  try {
    const shapes = chargedStructures(doc.content[0].id);
    const before = source.project();
    doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, shapes, assets: {} } };
    source.change(before, JSON.parse(JSON.stringify(doc)));
    peer.applyUpdate(source.difference(peer.vector()));
    const received = parseSigmaDocument(peer.project()).pageLayout!.overlay!.overlaySnapshot!.shapes;
    expect(received).toEqual(shapes);
    for (const [i, shape] of received.entries()) {
      const original = structure(renderToStaticMarkup(<OverlayShapeReadOnlyView assets={{}} shape={shapes[i]} />));
      expect(original.querySelectorAll("circle")).toHaveLength(8);
      expect(original.textContent).toContain(i === 0 ? "+" : "−");
      expect(structure(exportOverlaySvg([shape], {})!).outerHTML).toBe(original.outerHTML);
    }
  } finally {
    source.destroy();
    peer.destroy();
  }
});

it("aligns H3C at carbon, lowers the digit and clears both ends of each stroke", () => {
  const { lines, labels } = layout.chemicalStructureLayout({
    ...spec, bonds: [{ ...spec.bonds[0], order: 3 }],
  });
  const [h, digit, carbon, oh] = labels;
  expect(carbon.x + carbon.width / 2).toBeCloseTo(spec.nodes[0].x);
  expect(digit.y).toBeGreaterThan(h.y);
  expect(digit.size).toBeLessThan(h.size);
  expect(lines.map(line => line.y1)).toEqual([25, 30, 35]);
  for (const line of lines) {
    expect(line.x1).toBeGreaterThan(carbon.x + carbon.width);
    expect(line.x2).toBeLessThan(oh.x);
  }
  const crowded = { ...spec, nodes: spec.nodes.map(node => ({ ...node, x: 50 })) };
  expect(layout.chemicalStructureLayout(crowded).lines).toEqual([]);
});

it("centres ordinary doubles and shortens only the inside stroke of a ring", () => {
  const double = { ...spec.bonds[0], order: 2 as const };
  const nodes = spec.nodes.map(node => ({ ...node, label: "" }));
  const { lines } = layout.chemicalStructureLayout({ ...spec, nodes, bonds: [double] });
  expect(lines.map(line => line.y1)).toEqual([27, 33]);
  for (const inset of ["right", "left"] as const) {
    const [outer, inner] = layout.chemicalStructureLayout({ ...spec, nodes, bonds: [{ ...double, inset }] }).lines;
    expect(outer).toEqual({ x1: 25, y1: 30, x2: 90, y2: 30 });
    expect(inner.x1).toBeGreaterThan(outer.x1);
    expect(inner.x2).toBeLessThan(outer.x2);
    expect(inner.y1).toBe(inset === "right" ? 37 : 23);
  }
});

it("keeps an atomic charge close unless the upper right dot needs clearance", () => {
  for (const right of [0, 1, 2] as const) {
    const { labels: [atom, charge], dots } = layout.chemicalStructureLayout({
      ...spec, nodes: [{ key: "ion", label: "Ca", x: 30, y: 30, charge: 2, electrons: { top: 2, right } }], bonds: [],
    });
    expect(charge.text).toBe("2+");
    expect(charge.x).toBeCloseTo(atom.x + atom.width);
    expect(charge.y).toBe(right === 2 ? 20 : 25);
    for (const dot of dots.filter(dot => dot.x > charge.x)) expect(charge.y).toBeLessThan(dot.y - dot.r);
  }
});

it("fits edge charges, paired and single dots, and treats reaction conditions as text", () => {
  const sample: ChemicalStructureSpec = {
    ...spec, nodes: [{ key: "a", label: "O", x: 0, y: 0, charge: -2,
      electrons: { top: 2, right: 1, bottom: 2, left: 0 } }], bonds: [],
    brackets: [{ key: "ion", kind: "ion", x: 0, y: 0, width: 120, height: 60, charge: 1 }],
    arrows: [{ key: "arrow", x: 25, endX: 105, y: 30, kind: "equilibrium", above: "濃硫酸", below: "<b>加熱</b>" }],
  };
  const { labels, dots, viewBox } = layout.chemicalStructureLayout(sample);
  expect(dots).toHaveLength(5);
  expect(dots.filter(dot => dot.y < 0)).toHaveLength(2);
  expect(labels[1]).toMatchObject({ text: "2−" });
  expect(labels[1].y).toBeLessThan(labels[0].y);
  expect(labels[2].x).toBeGreaterThan(120);
  const [x, y, w] = viewBox.split(" ").map(Number);
  expect(x).toBeLessThan(labels[0].x);
  expect(y).toBeLessThan(labels[1].y);
  expect(x + w).toBeGreaterThan(labels[2].x + labels[2].width);
  const svg = structure(exportOverlaySvg([{ ...methanol, props: { ...methanol.props, spec: sample } }], {})!);
  expect(svg.textContent).toContain("濃硫酸<b>加熱</b>");
  expect(svg.querySelector("b")).toBeNull();
});

it("reuses all 20 live and serialized drawings across text edits, invalidating only an edited spec", async () => {
  const shapes = Array.from({ length: 20 }, (_, i) => ({ ...structuredClone(methanol), id: "diagram_" + i }));
  const spy = vi.spyOn(layout, "chemicalStructureLayout");
  const root = createRoot(document.createElement("div"));
  async function draw(text: string) {
    await act(async () => root.render(<>
      <p>{text}</p>
      {shapes.map(shape => <OverlayShapeReadOnlyView key={shape.id} assets={{}} shape={{ ...shape }} />)}
    </>));
    expect(exportOverlaySvg([...shapes], {})?.match(/chemical-structure-svg/gu)).toHaveLength(20);
  }
  try {
    await draw("a");
    expect(spy).toHaveBeenCalledTimes(40);
    spy.mockClear();
    await draw("ab");
    await draw("abc");
    expect(spy).not.toHaveBeenCalled();
    shapes[0] = structuredClone(shapes[0]);
    shapes[0].props.spec.nodes[1].label = "Cl";
    await draw("abcd");
    expect(spy).toHaveBeenCalledTimes(2);
  } finally {
    spy.mockRestore();
    await act(async () => root.unmount());
  }
});

it.each(["wedge", "hashed", "bold"] as const)("exports the live %s geometry", style => {
  const molecule = { ...spec, bonds: spec.bonds.map(b => ({ ...b, style })) };
  const shape = { ...methanol, props: { ...methanol.props, spec: molecule } };
  const editor = structure(renderToStaticMarkup(<OverlayShapeReadOnlyView assets={{}} shape={shape} />));
  const svg = structure(exportOverlaySvg([shape], {})!);
  expect(svg.outerHTML).toBe(editor.outerHTML);
  if (style === "wedge") expect(svg.querySelector("polygon")).toBeTruthy();
  if (style === "hashed") expect(svg.querySelectorAll("line").length).toBeGreaterThan(2);
  if (style === "bold") expect(svg.querySelector('line[stroke-width="5"]')).toBeTruthy();
});
