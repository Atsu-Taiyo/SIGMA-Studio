import { expect, it } from "vitest";
import { isOverlayShape } from "@/features/document";
import { chemicalNames } from "@/lib/i18n/dictionaries/chemical-names";
import { chemicalTemplates, searchChemicalTemplates, templateName, type ChemicalTemplate } from "./catalog";

function formulaCounts(formula: string) {
  const counts: Record<string, number> = {};
  const parts = Array.from(formula.matchAll(/([A-Z][a-z]?)(\d*)/gu));
  expect(parts.map(m => m[0]).join("")).toBe(formula);
  for (const [, symbol, count] of parts) counts[symbol] = (counts[symbol] ?? 0) + Number(count || 1);
  return counts;
}

// Expand every condensed group into its individual atoms. The first atom
// bears the external bonds. Internal edges are repeated for multiple bonds.
const groups: Record<string, [string[], number[][]]> = {
  CH: [["C", "H"], [[0, 1]]],
  CH2: [["C", "H", "H"], [[0, 1], [0, 2]]],
  CH3: [["C", "H", "H", "H"], [[0, 1], [0, 2], [0, 3]]],
  OH: [["O", "H"], [[0, 1]]],
  NH2: [["N", "H", "H"], [[0, 1], [0, 2]]],
  CHO: [["C", "H", "O"], [[0, 1], [0, 2], [0, 2]]],
  COOH: [["C", "O", "O", "H"], [[0, 1], [0, 1], [0, 2], [2, 3]]],
  CH2OH: [["C", "H", "H", "O", "H"], [[0, 1], [0, 2], [0, 3], [3, 4]]],
};
groups.H2N = groups.NH2;
groups.HOOC = groups.COOH;
groups.HOCH2 = groups.CH2OH;
groups.OHC = groups.CHO;
groups.HO = groups.OH;
groups.H3C = groups.CH3;
const valence: Record<string, number> = { C: 4, O: 2, N: 3, H: 1, Cl: 1, S: 2 };
const atomicCharges: Record<string, number> = { Na: 1, K: 1, Mg: 2, Ca: 2, Cl: -1 };

function verify({ spec, formula, charge }: ChemicalTemplate) {
  const counts: Record<string, number> = {};
  const count = (symbol: string, n = 1) => {
    if (n) counts[symbol] = (counts[symbol] ?? 0) + n;
  };
  const bracket = spec.brackets?.[0];
  const ion = bracket?.kind === "ion" ? bracket.charge : 0;
  expect(spec.nodes.reduce((sum, node) => sum + (node.charge ?? 0), ion)).toBe(charge);
  const dots = spec.nodes.find(node => node.electrons);
  const hydrogens = spec.nodes.filter(node => node.label === "H");
  if (dots) {
    expect(spec.bonds).toHaveLength(0);
    const sides = hydrogens.map(h => h.x === dots.x ? (h.y < dots.y ? "top" : "bottom") : h.x < dots.x ? "left" : "right");
    expect(new Set(sides).size).toBe(hydrogens.length);
    for (const side of sides) expect(dots.electrons?.[side]).toBe(2);
    // One shared pair per H. Other pairs are lone pairs on the centre.
    const total = Object.values(dots.electrons!).reduce<number>((n, v) => n + v, 0);
    expect(total).toBe(8);
    expect(total).toBe(8 - valence[dots.label] + hydrogens.length - ion);
  }
  let ends = 0;
  for (const node of spec.nodes) {
    const incident = spec.bonds.filter(b => b.from === node.key || b.to === node.key);
    let order = incident.reduce((sum, b) => sum + b.order, 0);
    if (dots) order = node === dots ? hydrogens.length : 1;
    if (!node.label) {
      if (bracket?.kind === "polymer") {
        expect(order).toBe(1);
        ends++;
      } else {
        expect(incident.length).toBeGreaterThanOrEqual(2);
        expect(order).toBeLessThanOrEqual(4);
        count("C");
        count("H", 4 - order);
      }
      continue;
    }
    if (node.charge) {
      expect(node.charge).toBe(atomicCharges[node.label]);
      expect(order).toBe(0);
      count(node.label);
      continue;
    }
    const [symbols, edges] = groups[node.label] ?? [[node.label], []];
    const groupCounts: Record<string, number> = {};
    symbols.forEach((symbol, i) => {
      const internal = edges.filter(edge => edge.includes(i)).length;
      const formalCharge = symbol === "H" ? 0 : ion;
      expect(internal + (i === 0 ? order : 0), node.key + " " + symbol).toBe(valence[symbol] + formalCharge);
      count(symbol);
      groupCounts[symbol] = (groupCounts[symbol] ?? 0) + 1;
    });
    expect(groupCounts).toEqual(formulaCounts(node.label));
  }
  expect(ends).toBe(bracket?.kind === "polymer" ? 2 : 0);
  expect(counts).toEqual(formulaCounts(formula));
}

it.each(chemicalTemplates)("validates valence, net charge and formula independently for $id", item => {
  expect(isOverlayShape({ id: item.id, type: "chemicalStructureShape", x: 0, y: 0,
    props: { w: item.spec.width, h: item.spec.height, spec: item.spec } })).toBe(true);
  verify(item);
});

it("indexes unique names, kana, aliases and formulae without masking isomers", () => {
  expect(new Set(chemicalTemplates.map(item => item.id)).size).toBe(Object.keys(chemicalNames).length);
  for (const item of chemicalTemplates) {
    for (const language of ["ja", "en"] as const) expect(searchChemicalTemplates(templateName(item, language))[0]).toBe(item);
  }
  for (const input of ["フェノール", "ふぇのーる", "石炭酸", "PHENOL"]) expect(searchChemicalTemplates(input)[0].cid).toBe(996);
  expect(searchChemicalTemplates("アスピリン")[0].cid).toBe(2244);
  expect(searchChemicalTemplates("C₂H₆O").map(item => item.cid)).toContain(8254);
  expect(searchChemicalTemplates("Ca²⁺")[0].cid).toBe(271);
  expect(searchChemicalTemplates("unknown")).toEqual([]);
});

it("distinguishes the Fischer projections and keeps the two aspirin substituents adjacent", () => {
  for (const [cid, pattern] of [[5793, "RLRR"], [6036, "RLLR"]] as const) {
    const { nodes } = chemicalTemplates.find(entry => entry.cid === cid)!.spec;
    expect(nodes.filter(n => ["OH", "HO"].includes(n.label)).map(n => n.x > nodes[0].x ? "R" : "L").join("")).toBe(pattern);
  }
  const { bonds } = searchChemicalTemplates("aspirin")[0].spec;
  expect(bonds.slice(6, 8).map(b => b.from)).toEqual(["a1", "a2"]);
});

it("distinguishes the glucose anomers and retains the front edge", () => {
  for (const id of ["alphaGlucose", "betaGlucose"]) {
    const { nodes, bonds } = chemicalTemplates.find(t => t.id === id)!.spec;
    const [c1, c2, c3] = nodes;
    expect(bonds.find(b => b.style === "bold")).toMatchObject({ from: c2.key, to: c3.key });
    const oh = nodes.find(n => n.label === "OH" && n.x === c1.x)!;
    expect(oh.y < c1.y).toBe(id === "betaGlucose");
  }
});

it("keeps the equatorial substituents of β-D-glucopyranose on alternating sides", () => {
  const { nodes, bonds } = chemicalTemplates.find(t => t.id === "glucoseChair")!.spec;
  const byKey = new Map(nodes.map(n => [n.key, n]));
  expect(nodes[10].x).toBe(nodes[4].x);
  const sides = bonds.slice(6).map(b => {
    const source = byKey.get(b.from)!;
    const end = byKey.get(b.to)!;
    return [end.label, Math.sign(end.y - source.y)];
  });
  expect(sides).toEqual([["OH", -1], ["OH", 1], ["HO", -1], ["HO", 1], ["CH2OH", -1]]);
});
