import { expect, it } from "vitest";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { checkMolecule } from "@/features/chemistry/check-molecule";
import { diagram, hydride, ring } from "@/features/chemistry/structures";
import type { ChemicalStructureSpec } from "@/features/document";
import { isOverlayShape } from "@/features/document";
import { methanol } from "../../../../tests/helpers/chemistry";
import { addAtom, additionPoint, changeCharge, cycleBond, cycleDots, deletePart } from "./structure-edits";

function valid(spec: ChemicalStructureSpec) {
  expect(isOverlayShape({ ...methanol, props: { ...methanol.props, spec } })).toBe(true);
}

it("adds OH outside all six benzene vertices and preserves the original", () => {
  const benzene = ring();
  for (const atom of benzene.nodes) {
    const point = additionPoint(benzene, atom);
    expect(Math.hypot(point.x - 60, point.y - 84)).toBeGreaterThan(95);
    const phenol = addAtom(benzene, atom, "OH");
    expect(checkMolecule(phenol, "C6H6O")).toEqual([]);
    expect(phenol.bonds.at(-1)).toMatchObject({ from: atom.key, to: phenol.nodes[6].key, order: 1 });
    expect(deletePart(phenol, phenol.nodes[6].key).bonds).toEqual(benzene.bonds);
  }
  expect(benzene).toEqual(ring());
});

it("keeps the ion charge outside ammonia's fourth hydrogen and removes neutral brackets", () => {
  const nh3 = hydride("N", 3);
  const nh4 = addAtom(nh3, nh3.nodes[0], "H");
  const atom = nh4.nodes[0];
  expect(nh4.nodes[4]).toMatchObject({ x: atom.x, y: atom.y - 54 });
  const ammonium = changeCharge(nh4, atom, 1, true);
  expect(checkMolecule(ammonium, "NH4", 1)).toEqual([]);
  expect(ammonium.nodes.some(n => n.charge)).toBe(false);
  const bracket = ammonium.brackets![0];
  for (const n of ammonium.nodes) {
    expect(n.x).toBeGreaterThan(bracket.x);
    expect(n.y).toBeGreaterThan(bracket.y);
    expect(n.x).toBeLessThan(bracket.x + bracket.width);
    expect(n.y).toBeLessThan(bracket.y + bracket.height);
  }
  const twice = changeCharge(ammonium, atom, 1, true);
  expect(twice.brackets).toMatchObject([{ charge: 2 }]);
  expect(changeCharge(ammonium, atom, -1, true)).toEqual(nh4);
  const minus = changeCharge(nh4, atom, -1, false);
  expect(minus.nodes[0].charge).toBe(-1);
  expect(changeCharge(minus, minus.nodes[0], 1, false)).toEqual(nh4);
});

it("cycles all four sides of water and hydroxide without introducing duplicate electron pairs", () => {
  for (const spec of [hydride("O", 2, true), hydride("O", 1, true, -1)]) {
    let next = spec;
    for (const side of ["top", "bottom", "left", "right"] as const) {
      for (const count of [0, 1, 2]) {
        next = cycleDots(next, next.nodes[0], side);
        expect(next.nodes[0].electrons?.[side] ?? 0).toBe(count);
        valid(next);
      }
    }
    expect(next).toEqual(spec);
  }
});

it("cycles ring strokes without persisting invalid inset values and deletes incident bonds only", () => {
  const start = ring();
  let next = start;
  for (const order of [3, 1, 2]) {
    next = cycleBond(next, "b0", start);
    expect(next.bonds[0].order).toBe(order);
    valid(next);
  }
  expect(next).toEqual(start);
  expect(deletePart(start, "b0").nodes).toEqual(start.nodes);
  expect(deletePart(start, "a0").bonds).toHaveLength(4);
  const single = diagram(60, 60, [["Na", 30, 30]]);
  expect(deletePart(single, "a0")).toBe(single);
});

it("round-trips edited specs through file parsing, shared updates, reload and undo", () => {
  const nh3 = hydride("N", 3);
  const nh4 = addAtom(nh3, nh3.nodes[0], "H");
  const before = [ring(), nh3, hydride("O", 2, true)];
  const after = [addAtom(before[0], before[0].nodes[0], "OH"), changeCharge(nh4, nh4.nodes[0], 1, true),
    cycleDots(before[2], before[2].nodes[0], "top")];
  const document = createBlankDocument();
  const shapes = (specs: ChemicalStructureSpec[]) => specs.map((spec, i) => ({
    ...methanol, id: "test_" + i, x: 30 + i * 190, props: { w: 170, h: 180, spec },
  }));
  document.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: shapes(before) } };
  const author = new SharedDocument();
  author.initialize(JSON.parse(JSON.stringify(document)), { sharedDocumentId: "chem", epoch: 1 });
  const peer = new SharedDocument(author.snapshot());
  const history = author.createUndoManager();
  const sync = (expected: ChemicalStructureSpec[]) => {
    const update = author.difference(peer.vector());
    peer.prepareUpdate(update, value => { parseSigmaDocument(value); }).destroy();
    peer.applyUpdate(update);
    const reopened = new SharedDocument(peer.snapshot());
    try {
      const parsed = parseSigmaDocument(reopened.project());
      expect(parsed.pageLayout!.overlay!.overlaySnapshot!.shapes).toEqual(shapes(expected));
    } finally { reopened.destroy(); }
  };
  try {
    document.pageLayout!.overlay!.overlaySnapshot!.shapes = shapes(after);
    author.change(author.project(), JSON.parse(JSON.stringify(document)));
    sync(after);
    history.undo();
    sync(before);
    history.redo();
    sync(after);
  } finally {
    history.destroy();
    author.destroy();
    peer.destroy();
  }
});

it("moves the coordinate origin for the whole reaction, with globally unique part keys", () => {
  const reaction: ChemicalStructureSpec = {
    ...diagram(400, 80, [["O", 20, 40], ["H", 74, 40], ["K", 350, 40]], [[0, 1]]),
    arrows: [{ key: "atom7", x: 150, endX: 240, y: 40, kind: "forward", above: "heat" }],
    pluses: [{ key: "bond7", x: 300, y: 40 }],
    brackets: [{ key: "ion", x: 330, y: 10, width: 45, height: 60, kind: "ion", charge: 1 }],
  };
  const result = addAtom(reaction, reaction.nodes[0], "H");
  valid(result);
  expect(result.arrows).toMatchObject([{ x: 204, endX: 294, above: "heat" }]);
  expect(result.pluses).toMatchObject([{ x: 354 }]);
  expect(result.brackets).toMatchObject([{ x: 384, charge: 1 }]);
  expect(result.nodes[3].x).toBe(20);
});
