import { expect, it } from "vitest";
import { orientedGroup, orientGroups, swapGroupOrder } from "@/features/chemistry/group-orientation";
import { checkMolecule } from "@/features/chemistry/check-molecule";
import { chemicalStructureLayout } from "@/features/rendering/adapters";
import { endpoint, extend, paint, paste, ringAt, seed, transform } from "./structure-tools";

it("snaps to 15 degrees, preserves free endpoints and closes once", () => {
  const a = seed.nodes[0];
  const p = { x: 107, y: 44 };
  expect(endpoint(a, p, false)).toEqual({ x: 107, y: 40 });
  expect(endpoint(a, p, true)).toEqual(p);
  const chain = extend(seed, a, p, "C", "single");
  const branch = extend(chain, a, { x: 75, y: 105 }, "C", "single");
  const ring = extend(branch, branch.nodes[1], branch.nodes[2], "C", "single", branch.nodes[2].key);
  expect(ring.nodes).toHaveLength(3);
  expect(ring.bonds).toHaveLength(3);
  expect(extend(ring, ring.nodes[2], p, "C", "single", ring.nodes[1].key)).toBe(ring);
});

it("anchors the tip at from and removes stereo on multiple bonds", () => {
  const spec = extend(seed, seed.nodes[0], { x: 120, y: 40 }, "H", "wedge");
  const b = spec.bonds[0];
  const tip = Number(chemicalStructureLayout(spec).wedges[0].split(" ")[0]);
  const reversed = chemicalStructureLayout({ ...spec, bonds: [{ ...b, from: b.to, to: b.from }] });
  expect(Number(reversed.wedges[0].split(" ")[0])).toBeGreaterThan(tip);
  const { lines } = chemicalStructureLayout({ ...spec, bonds: [paint(b, "hashed")] });
  expect(lines.length).toBeGreaterThan(3);
  expect(Math.abs(lines[0].y2 - lines[0].y1)).toBeLessThan(Math.abs(lines.at(-1)!.y2 - lines.at(-1)!.y1));
  expect(paint(b, "double")).not.toHaveProperty("style");
  expect(checkMolecule({ ...spec, bonds: [{ ...b, order: 2 }] }, "CH")).not.toContainEqual(expect.objectContaining({ code: "structure" }));
});

it("fuses at a shared edge and remaps copied endpoints", () => {
  const ring = ringAt(seed, "start", "benzene");
  expect(ring.bonds.filter(b => b.order === 2)).toHaveLength(3);
  const fused = ringAt(ring, ring.bonds[0].key, "five");
  expect(fused.nodes).toHaveLength(9);
  expect(fused.bonds).toHaveLength(10);
  const copy = paste(ring, ring);
  const ids = copy.nodes.slice(6).map(n => n.key);
  expect(copy.bonds.slice(6).every(b => ids.includes(b.from) && ids.includes(b.to))).toBe(true);
  const reflected = transform(copy, ids, "leftRight");
  expect(reflected.nodes.slice(0, 6)).toEqual(ring.nodes);
  expect(reflected.bonds[6].inset).toBe("left");
});

it("preserves the old H3C spelling when a diagram is edited", () => {
  const center = seed.nodes[0];
  const left = extend(seed, center, { x: center.x - 66, y: center.y }, "H3C", "single");
  expect(left.nodes[1]).toMatchObject({ label: "H3C", attachment: "last" });
  const a = left.nodes[0];
  const spec = extend(left, a, { x: a.x + 66, y: a.y }, "COOH", "single");
  const [first, second] = chemicalStructureLayout(spec).lines;
  expect(first.x1 - first.x2).toBeCloseTo(second.x2 - second.x1);
});

it.each([
  ["OH", "HO"], ["NH2", "H2N"], ["COOH", "HOOC"], ["CH2OH", "HOCH2"], ["CHO", "OHC"],
])("orients %s at both ends and after rotation without reversing the wedge", (normal, left) => {
  const spec = extend(seed, seed.nodes[0], { x: -50, y: 40 }, normal, "wedge");
  const keys = spec.nodes.map(n => n.key);
  expect(spec.nodes[1]).toMatchObject({ label: left, attachment: "last" });
  const flipped = transform(spec, keys, "leftRight");
  expect(flipped.nodes[1].label).toBe(normal);
  expect(flipped.nodes[1].attachment).toBeUndefined();
  expect(flipped.bonds).toEqual(spec.bonds);
  expect(transform(flipped, keys, "leftRight").nodes).toEqual(spec.nodes);
  for (const horizontal of [spec, flipped]) {
    const vertical = transform(horizontal, keys, "rotate");
    expect(vertical.bonds).toEqual(spec.bonds);
    const end = vertical.nodes[1];
    const { labels, wedges } = chemicalStructureLayout(vertical);
    expect(end.label).toBe(normal);
    const [tipX, , a, , b] = wedges[0].split(" ").map(Number);
    expect(tipX).toBeCloseTo(end.x);
    expect((a + b) / 2).toBeCloseTo(end.x);
    const first = labels[1];
    const { labels: [element] } = chemicalStructureLayout({ ...vertical, nodes: [{ ...end, label: normal[0] }], bonds: [] });
    expect(first.x).toBeCloseTo(element.x);
  }
});

it.each(["CH3", "CH2", "CH"])("keeps %s in textbook order at the left end", label => {
  const spec = extend(seed, seed.nodes[0], { x: -26, y: 40 }, label, "single");
  expect(spec.nodes[1].label).toBe(label);
  expect(transform(spec, spec.nodes.map(n => n.key), "leftRight").nodes[1].label).toBe(label);
});

it.each([59, 60, 61, 90, -59, -60, -61, -90])("uses the 60° cutoff at %i°", degrees => {
  const angle = degrees * Math.PI / 180;
  const p = { x: -66 * Math.cos(angle), y: 66 * Math.sin(angle) };
  expect(orientedGroup("CH2OH", { x: 0, y: 0 }, p).label).toBe(Math.abs(degrees) < 60 ? "HOCH2" : "CH2OH");
});

it.each([["CH3", "H3C"], ["OH", "HO"]])("persists both manual spellings of %s across reload and transforms", (normal, reverse) => {
  const graph = extend(seed, seed.nodes[0], { x: 110, y: 40 }, normal, "hashed");
  const keys = graph.nodes.map(n => n.key);
  graph.nodes[1] = swapGroupOrder(graph.nodes[1])!;
  expect(graph.nodes[1]).toMatchObject({ label: reverse, attachment: "last", manualLabelOrder: true });
  const loaded = orientGroups(JSON.parse(JSON.stringify(graph)));
  expect(transform(loaded, keys, "rotate").nodes[1]).toEqual(expect.objectContaining({ label: reverse }));
  loaded.nodes[1] = swapGroupOrder(loaded.nodes[1])!;
  const flipped = transform(loaded, keys, "leftRight");
  expect(flipped.nodes[1]).toMatchObject({ label: normal, attachment: "first", manualLabelOrder: true });
  expect(flipped.bonds).toEqual(graph.bonds);
});
