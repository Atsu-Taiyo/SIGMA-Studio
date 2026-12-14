import { expect, it } from "vitest";
import { chemicalTemplates } from "./catalog";
import { checkMolecule } from "./check-molecule";
import { diagram, hydride } from "./structures";

it.each(chemicalTemplates)("allows the reference structure of $id as custom input", ({ spec, formula, charge }) => {
  expect(checkMolecule(spec, formula, charge)).toEqual([]);
});

it("reports the atom, the observed bond order, composition and the disconnected fragment", () => {
  const bad = diagram(170, 60, [["CH3", 30, 30], ["O", 90, 30], ["H", 140, 30]], [[0, 1, 2]]);
  expect(checkMolecule(bad, "CH3O")).toMatchObject([
    { code: "valence", values: { key: "a0", order: 2, expected: 1 } },
    { code: "disconnected", values: { key: "a2" } },
    { code: "valence", values: { key: "a2" } },
    { code: "count", values: { symbol: "H", expected: 3, actual: 4 } },
  ]);
  expect(checkMolecule(hydride("N", 4, false, 1), "NH4")).toMatchObject([{ code: "charge", values: { total: 1 } }]);
  expect(checkMolecule(hydride("O", 2, true), "H2O", -1)).toMatchObject([{ code: "charge", values: { total: 0 } }]);
});

it("only allows an unpaired electron on the named radical", () => {
  const oh = diagram(110, 80, [["O", 35, 40, { electrons: { left: 1, top: 2, bottom: 2 } }], ["H", 88, 40]], [[0, 1]]);
  expect(checkMolecule(oh, "OH")[0].values.key).toBe("a0");
  expect(checkMolecule(oh, "OH", 0, ["a0"])).toEqual([]);
  expect(checkMolecule(oh, "OH", 0, ["a1"]).map(i => i.values.key)).toContain("a1");
  expect(checkMolecule(oh, "OH", 0, ["a0", "missing"])[0].values.key).toBe("missing");
  const methyl = diagram(100, 60, [["CH3", 50, 30, { electrons: { left: 1 } }]], []);
  expect(checkMolecule(methyl, "CH3", 0, ["a0"])).toEqual([]);
});

it("checks electron counts, charged atoms and bond endpoints", () => {
  const water = hydride("O", 2, true);
  water.nodes[0].electrons = { left: 2, right: 2 };
  expect(checkMolecule(water, "H2O").map(i => i.code)).toContain("dots");
  const nitrogen = diagram(100, 60, [["N", 50, 30, { charge: 2 }]], []);
  expect(checkMolecule(nitrogen, "N", 2)[0]).toMatchObject({ code: "localCharge", values: { key: "a0" } });
  const missing = { ...nitrogen, bonds: [{ key: "b", from: "a0", to: "missing", order: 1 as const }] };
  expect(checkMolecule(missing, "N")[0]).toMatchObject({ code: "bond", values: { to: "missing" } });
});
