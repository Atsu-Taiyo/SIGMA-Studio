import { expect, it } from "vitest";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { isValidOverlaySnapshot, normalizeOverlaySnapshot } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { cloneMaterialContentForInsert, materialMatchesQuery } from "@/lib/materials";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { apparatusMaterials, findApparatus } from "./catalog";

const materials = apparatusMaterials("ja");

it("finds all 30 parts, 14 setups and four particle diagrams in both languages", () => {
  expect(new Set(materials.map(m => m.id)).size).toBe(48);
  expect(materials.filter(m => m.tags?.includes("ひな形"))).toHaveLength(14);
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
