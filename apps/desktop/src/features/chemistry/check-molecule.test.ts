import { expect, it } from "vitest";
import { chemicalTemplates } from "./catalog";
import { checkMolecule } from "./check-molecule";
import { diagram, hydride } from "./structures";

it.each(chemicalTemplates)("allows the reference structure of $id as custom input", ({ spec, formula, charge }) => {
  expect(checkMolecule(spec, formula, charge)).toEqual([]);
});

it("reports the atom, the observed bond order, composition and the disconnected fragment", () => {
  const bad = diagram(170, 60, [["CH3", 30, 30], ["O", 90, 30], ["H", 140, 30]], [[0, 1, 2]]);
  expect(checkMolecule(bad, "CH3O").join("\n")).toMatch(/a0.*原子価.*2.*1.*\na2.*つながって.*\n.*\n.*H.*3.*4/u);
  expect(checkMolecule(hydride("N", 4, false, 1), "NH4").join()).toContain("電荷");
  expect(checkMolecule(hydride("O", 2, true), "H2O", -1).join()).toContain("電荷");
});

it("only allows an unpaired electron on the named radical", () => {
  const oh = diagram(110, 80, [["O", 35, 40, { electrons: { left: 1, top: 2, bottom: 2 } }], ["H", 88, 40]], [[0, 1]]);
  expect(checkMolecule(oh, "OH").join()).toContain("a0");
  expect(checkMolecule(oh, "OH", 0, ["a0"])).toEqual([]);
  expect(checkMolecule(oh, "OH", 0, ["a1"]).join()).toContain("a1");
  expect(checkMolecule(oh, "OH", 0, ["a0", "missing"]).join()).toContain("missing");
});
