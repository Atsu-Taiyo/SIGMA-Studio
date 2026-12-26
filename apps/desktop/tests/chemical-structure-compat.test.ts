import { expect, it } from "vitest";
import { cycleBond } from "@/components/editor/chemistry/structure-edits";
import { extend, paint, seed } from "@/components/editor/chemistry/structure-tools";
import { isChemicalStructureSpec } from "@/features/document/chemical-structure-validation";
import type { ChemicalStructureSpec } from "@/features/document";
import { chemicalStructureLayout } from "@/features/rendering/adapters";
// Frozen copy of git show v0.2026.946:apps/desktop/src/components/editor/chemistry/structure-edits.ts
import * as legacy from "./helpers/chemical-edits-v0.2026.946";

function reload(spec: ChemicalStructureSpec) {
  const saved: unknown = JSON.parse(JSON.stringify(spec));
  if (!isChemicalStructureSpec(saved)) throw new Error(JSON.stringify(saved));
  return saved;
}

it.each(["wedge", "hashed", "bold"] as const)("accepts 946 edits on a %s bond without decorating multiple bonds", style => {
  const initial = extend(seed, seed.nodes[0], { x: 120, y: 40 }, "H", style);
  const key = initial.bonds[0].key;
  let spec = reload(initial);
  for (const order of [1, 2, 3] as const) {
    if (order !== 1) spec = reload(legacy.cycleBond(spec, key, initial));
    expect(spec.bonds[0]).toMatchObject({ order, style });
    if (order !== 1) {
      const plain = paint(spec.bonds[0], order === 2 ? "double" : "triple");
      expect(plain).not.toHaveProperty("style");
      expect(chemicalStructureLayout(spec)).toEqual(chemicalStructureLayout({ ...spec, bonds: [plain] }));
      expect(paint(spec.bonds[0], "single")).not.toHaveProperty("style");
    }
    spec = reload(legacy.replaceAtom(spec, { ...spec.nodes[1], label: "O" }));
    spec = reload(legacy.addAtom(spec, spec.nodes[1], "H"));
    for (const outside of [false, true]) {
      for (const delta of [1, -1]) spec = reload(legacy.changeCharge(spec, spec.nodes[1], delta, outside));
    }
    for (const side of ["top", "bottom", "left", "right"] as const) {
      for (let i = 0; i < 3; i++) spec = reload(legacy.cycleDots(spec, spec.nodes[1], side));
    }
    reload(legacy.deletePart(spec, spec.bonds[1].key));
    spec = reload(legacy.deletePart(spec, spec.nodes[2].key));
    expect(spec.bonds[0]).toMatchObject({ order, style });
    let current = spec;
    do {
      current = reload(cycleBond(current, key, initial));
      expect(current.bonds[0]).not.toHaveProperty("style");
    } while (current.bonds[0].order !== 1);
    expect(isChemicalStructureSpec({ ...spec, bonds: [{ ...spec.bonds[0], style: "unknown" }] })).toBe(false);
  }
  expect(reload(legacy.cycleBond(spec, key, initial)).bonds[0]).toMatchObject({ order: 1, style });
});
