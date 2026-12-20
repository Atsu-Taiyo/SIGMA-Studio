import { expect, it } from "vitest";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { isValidOverlaySnapshot, normalizeOverlaySnapshot, type OverlayShape } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { cloneMaterialContentForInsert, materialMatchesQuery } from "@/lib/materials";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { apparatusMaterials, findApparatus } from "./catalog";

const materials = apparatusMaterials("ja");

it("finds all 45 parts, 39 setups and twelve particle diagrams in both languages", () => {
  expect(new Set(materials.map(m => m.id)).size).toBe(96);
  expect(materials.filter(m => m.tags?.includes("ひな形"))).toHaveLength(39);
  for (const item of apparatusMaterials("en")) {
    expect(findApparatus(item.name)?.id).toBe(item.id);
    expect(materialMatchesQuery(item, "Experiment apparatus")).toBe(true);
  }
  expect(findApparatus("中和滴定")).toBe(findApparatus("Titration"));
  expect(findApparatus("missing")).toBeUndefined();
});

it.each(materials)("pastes $name twice as independent ordinary groups", item => {
  const copy = (x: number) => cloneMaterialContentForInsert(item.content, { origin: { x, y: 100 } }).overlaySnapshot;
  const first = copy(10), second = copy(400);
  expect(first.assets).toEqual({});
  expect(isValidOverlaySnapshot(first)).toBe(true);
  expect(first.shapes.filter(shape => !shape.parentId)).toMatchObject([{ type: "group", props: { name: item.name } }]);
  const ids = new Set(first.shapes.map(shape => shape.id));
  expect(ids.size).toBe(first.shapes.length);
  expect(second.shapes.some(shape => ids.has(shape.id))).toBe(false);
  for (const shape of first.shapes) {
    expect(["group", "line", "geo", "text"]).toContain(shape.type);
    if (shape.parentId) expect(ids.has(shape.parentId)).toBe(true);
    if (shape.type === "line" && shape.props.fillPattern) {
      const group = first.shapes.find(s => s.id === shape.parentId);
      expect(group).toMatchObject({ type: "group", props: { name: "液体" } });
      expect(first.shapes.filter(s => s.parentId === group!.id).length).toBeGreaterThan(1);
    }
  }
  expect(normalizeOverlaySnapshot(first).shapes.map(s => s.id)).toEqual([...ids]);
});

it("keeps both titration liquids, the clamp pads and the entire hierarchy through sharing", () => {
  const { content } = findApparatus("中和滴定")!;
  const { overlaySnapshot } = cloneMaterialContentForInsert(content, { origin: { x: 80, y: 120 } });
  const { shapes } = overlaySnapshot;
  const liquids = shapes.filter(s => s.type === "line" && s.props.fillPattern);
  expect(liquids).toHaveLength(2);
  const tube = liquids[0];
  const pads = shapes.filter(s => s.type === "geo" && s.props.w === 4 && s.props.h === 10);
  expect(pads.map(p => p.x - tube.x)).toEqual([-2, 15]);
  expect(shapes.some(s => s.type === "line" && s.props.arrowheadEnd)).toBe(false);
  const saved = parseSigmaDocument({ ...createBlankDocument(), pageLayout: { preset: "A4", overlay: { overlaySnapshot } } });
  const shared = new SharedDocument();
  try {
    shared.initialize(JSON.parse(JSON.stringify(saved)), { sharedDocumentId: "titration", epoch: 1 });
    expect(parseSigmaDocument(shared.project()).pageLayout?.overlay?.overlaySnapshot?.shapes).toEqual(shapes);
  } finally { shared.destroy(); }
});

it("resolves names before use cases and avoids ambiguous insertions", () => {
  for (const item of materials) expect(findApparatus(item.name)?.id).toBe(item.id);
  expect(findApparatus("分液漏斗")).toBe(findApparatus("separator"));
  expect(findApparatus("加熱")).toBeUndefined();
  expect(materialMatchesQuery(findApparatus("bcc")!, "粒子と結晶")).toBe(true);
  expect(materialMatchesQuery(findApparatus("daniell")!, "電極反応")).toBe(true);
});

function particleSites(shapes: OverlayShape[]) {
  return shapes.flatMap(s => s.type === "geo" && s.props.geo === "ellipse"
    ? [{ x: s.x + s.props.w / 2, y: s.y + s.props.h / 2, r: s.props.w / 2 }] : []);
}

it.each(["bcc", "fcc", "diamond", "zincBlende", "rockSalt", "cscl"])(
  "separates projected sites and dashes the three rear edges in %s", name => {
    const { shapes } = findApparatus(name)!.content.overlaySnapshot;
    expect(shapes.filter(s => s.type === "line" && s.props.dash === "dashed")).toHaveLength(3);
    const sites = particleSites(shapes);
    for (const [i, a] of sites.entries()) for (const b of sites.slice(i + 1)) {
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r);
    }
  },
);

it.each(["reflux", "ester", "distillation", "fractionation"])(
  "shows cooling water flowing uphill in %s", name => {
    const { shapes } = findApparatus(name)!.content.overlaySnapshot;
    const arrows = shapes.filter(s => s.type === "line" && s.props.arrowheadEnd);
    expect(arrows).toHaveLength(1);
    const [arrow] = arrows;
    if (arrow.type !== "line") throw new Error("Missing flow arrow");
    expect(arrow.props.points.at(-1)!.y).toBeLessThan(arrow.props.points[0].y);
  },
);

it.each(["states", "dialysis", "hcp"])("leaves space between particles in %s", name => {
  const { shapes } = findApparatus(name)!.content.overlaySnapshot;
  const sites = particleSites(shapes);
  expect(sites.length).toBeGreaterThan(1);
  for (const [i, a] of sites.entries()) for (const b of sites.slice(i + 1)) {
    expect(Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r).toBeGreaterThan(2);
  }
  if (name === "hcp") {
    const middle = sites.filter(p => p.y > 50 && p.y < 115);
    expect(middle).toHaveLength(3);
    for (const atom of middle) for (const edge of shapes) {
      if (edge.type !== "line" || edge.props.points.length !== 2) continue;
      const [a, b] = edge.props.points;
      if (a.x === b.x) expect(Math.abs(atom.x - edge.x - a.x)).toBeGreaterThan(atom.r);
    }
  }
});

it.each([
  { query: "塩素の発生と精製", formulas: ["HCl", "MnO2", "H2O", "H2SO4", "Cl2", "NaOH (aq)"] },
  { query: "元素分析", formulas: ["O2", "CuO", "CaCl2", "H2O", "CO2"] },
  { query: "融解塩電解", formulas: ["C", "Fe", "Cl2", "Na", "NaCl (l)"] },
])("keeps $query chemical labels editable as mhchem", ({ query, formulas }) => {
  const { shapes } = findApparatus(query)!.content.overlaySnapshot;
  for (const formula of formulas) {
    expect(shapes).toContainEqual(expect.objectContaining({
      type: "text",
      props: expect.objectContaining({
        blocks: [expect.objectContaining({
          children: [expect.objectContaining({ type: "mathInline", tex: "\\ce{" + formula + "}" })],
        })],
      }),
    }));
  }
});
