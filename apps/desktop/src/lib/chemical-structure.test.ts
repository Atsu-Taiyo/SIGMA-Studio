import { expect, it } from "vitest";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { isOverlayShape, normalizeOverlaySnapshot, type ChemicalStructureSpec, type OverlayChemicalStructureShape } from "@/features/document";
import { getShapeBounds, resizeBoxShape } from "@/features/drawing";
import { createBlankDocument } from "./blank-document";
import { cloneOverlayShapesForPaste, createOverlayClipboardPayload } from "./editor-clipboard";
import { parseSigmaDocument, recoverSigmaDocument } from "./sigma-doc-schema";

const spec = {
  version: 1, width: 500, height: 160,
  nodes: [
    { key: "c", label: "", x: 20, y: 40 },
    { key: "o", label: "O", x: 65, y: 40, charge: -1, electrons: { top: 2, bottom: 2, right: 1, left: 0 } },
    { key: "a", label: "CH3", x: 285, y: 40 },
    { key: "b", label: "OH", x: 350, y: 40 },
  ],
  bonds: [{ key: "co", from: "c", to: "o", order: 1 }],
  brackets: [
    { key: "ion", x: 260, y: 20, width: 55, height: 40, kind: "ion", charge: 2 },
    { key: "repeat", x: 330, y: 20, width: 45, height: 40, kind: "polymer", repeat: "n" },
  ],
  arrows: [{ key: "r", kind: "equilibrium", x: 130, endX: 210, y: 40, above: "濃硫酸", below: "加熱" }],
  pluses: [{ key: "plus", x: 320, y: 40 }],
} satisfies ChemicalStructureSpec;
const shape: OverlayChemicalStructureShape = {
  id: "diagram", type: "chemicalStructureShape", x: 10, y: 20, props: { w: 250, h: 80, spec },
};
const material = (shapes: unknown[]) => ({
  ...createBlankDocument("化学"),
  pageLayout: { preset: "A4", overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } },
});

it("keeps unknown v1 fields on recovery, resize, save and reload", () => {
  const extended = { ...spec, note: "v1", bonds: spec.bonds.map(b => ({ ...b, style: "wedge" as const })), nodes: spec.nodes.map(node => ({ ...node, future: { colorIndex: 3 } })) };
  const loaded = recoverSigmaDocument(material([{ ...shape, props: { ...shape.props, spec: extended } }]));
  if (!loaded.ok) throw new Error(loaded.error);
  expect(loaded.issues).toEqual([]);
  const snapshot = loaded.document.pageLayout!.overlay!.overlaySnapshot!;
  const bounds = { x: 105, y: 15, w: 750, h: 240 };
  snapshot.shapes = [resizeBoxShape(snapshot.shapes[0], bounds)];
  const saved = parseSigmaDocument(JSON.parse(JSON.stringify(loaded.document)));
  const [read] = normalizeOverlaySnapshot(saved.pageLayout?.overlay?.overlaySnapshot).shapes;
  expect(getShapeBounds(read)).toEqual(bounds);
  expect(read.props).toMatchObject({ spec: extended });
});

it("copies the graph with its own keys and keeps both diagrams through a shared edit and reload", () => {
  const [copy] = cloneOverlayShapesForPaste(createOverlayClipboardPayload([shape], {})).shapes;
  expect(copy.id).not.toBe(shape.id);
  expect(copy.props).toEqual(shape.props);
  const shared = new SharedDocument();
  const json = (value: unknown): ObjectValue => JSON.parse(JSON.stringify(value));
  shared.initialize(json(parseSigmaDocument(material([shape]))), { sharedDocumentId: "chem", epoch: 1 });
  const before = shared.project();
  const next = parseSigmaDocument(before);
  next.pageLayout!.overlay!.overlaySnapshot!.shapes.push(copy);
  shared.change(before, json(next));
  const receiver = new SharedDocument(shared.snapshot());
  try {
    const saved = parseSigmaDocument(receiver.project());
    expect(saved.pageLayout?.overlay?.overlaySnapshot?.shapes).toEqual([shape, copy]);
  } finally {
    shared.destroy();
    receiver.destroy();
  }
});

it("preserves manual group order and legacy labels through a document round trip", () => {
  const nodes = spec.nodes.map(node => {
    if (node.key === "a") return { ...node, label: "H3C", attachment: "last" };
    if (node.key === "b") return { ...node, label: "HO", attachment: "last", manualLabelOrder: true };
    return node;
  });
  const diagram = { ...shape, props: { ...shape.props, spec: { ...spec, nodes } } };
  const saved = parseSigmaDocument(JSON.parse(JSON.stringify(material([diagram]))));
  expect(saved.pageLayout?.overlay?.overlaySnapshot?.shapes).toEqual([diagram]);
});

it.each([1, 2, 3])("accepts bond order %i", order => {
  const bond = { ...spec.bonds[0], order, ...(order === 2 ? { inset: "left" } : {}) };
  expect(isOverlayShape({ ...shape, props: { ...shape.props, spec: { ...spec, bonds: [bond] } } })).toBe(true);
});

it.each([
  { version: 2 }, { width: 0 }, { height: Infinity }, { nodes: [] },
  { nodes: [{ ...spec.nodes[0], x: NaN }, spec.nodes[1]] },
  { nodes: [...spec.nodes, spec.nodes[0]] },
  { nodes: [{ ...spec.nodes[0], manualLabelOrder: "left" }, spec.nodes[1]] },
  { nodes: [spec.nodes[0], { ...spec.nodes[1], charge: 0.5 }] },
  { nodes: [spec.nodes[0], { ...spec.nodes[1], electrons: { left: 3 } }] },
  { bonds: [{ ...spec.bonds[0], to: "missing" }] },
  { bonds: [{ ...spec.bonds[0], to: "c" }] },
  { bonds: [{ ...spec.bonds[0], order: 4 }] },
  { bonds: [{ ...spec.bonds[0], inset: "left" }] },
  { bonds: [...spec.bonds, { key: "oc", from: "o", to: "c", order: 1 }] },
  { arrows: [{ ...spec.arrows[0], above: 1 }] },
  { brackets: [{ ...spec.brackets[0], charge: 0 }] },
  { brackets: [{ ...spec.brackets[1], repeat: "x" }] },
  { pluses: [{ key: "co", x: 0, y: 0 }] },
])("refuses malformed data %j", fields => {
  const bad = { ...shape, props: { ...shape.props, spec: { ...spec, ...fields } } };
  expect(isOverlayShape(bad)).toBe(false);
  expect(() => parseSigmaDocument(material([bad]))).toThrow();
});

it("syncs a 946 double bond retaining bold and the following edit", () => {
  const shared = new SharedDocument();
  const json = (value: unknown): ObjectValue => JSON.parse(JSON.stringify(value));
  const diagram = (order: 1 | 2, x: number): OverlayChemicalStructureShape => ({
    ...shape, x, props: { ...shape.props, spec: { ...spec, bonds: [{ ...spec.bonds[0], order, style: "bold" }] } },
  });
  try {
    shared.initialize(json(parseSigmaDocument(material([diagram(1, 10)]))), { sharedDocumentId: "chem", epoch: 1 });
    for (const x of [10, 30]) {
      const before = shared.project();
      const next = parseSigmaDocument(before);
      const edited = diagram(2, x);
      next.pageLayout!.overlay!.overlaySnapshot!.shapes = [edited];
      shared.change(before, json(next));
      expect(parseSigmaDocument(shared.project()).pageLayout?.overlay?.overlaySnapshot?.shapes).toEqual([edited]);
    }
  } finally {
    shared.destroy();
  }
});
