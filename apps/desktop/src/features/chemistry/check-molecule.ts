import { isOverlayShape, type ChemicalNode, type ChemicalStructureSpec } from "@/features/document";

import { forwardGroup } from "./group-orientation";

// Number of external bonds for a neutral group, indexed by its forward spelling.
const valences = new Map(Object.entries({
  H: 1, F: 1, Cl: 1, Br: 1, I: 1, O: 2, S: 2, N: 3, P: 3, B: 3, C: 4, Si: 4,
  CH: 3, CH2: 2, CH3: 1, CH4: 0, NH: 2, NH2: 1, NH3: 0, NH4: -1,
  OH: 1, SH: 1, COOH: 1, CHO: 1, CH2OH: 1, CN: 1,
}));
const ions = new Map(Object.entries({ Na: 1, K: 1, Li: 1, Mg: 2, Ca: 2, Al: 3, Zn: 2, Ag: 1 }));
// Valence electrons remaining after internal bonds in supported condensed labels.
const available = new Map(Object.entries({
  H: 1, F: 7, Cl: 7, Br: 7, I: 7, O: 6, S: 6, N: 5, P: 5, B: 3, C: 4, Si: 4,
  CH: 3, CH2: 2, CH3: 1, CH4: 0, NH: 4, NH2: 3, NH3: 2, NH4: 1,
  OH: 5, SH: 5,
}));
const sides = ["top", "bottom", "left", "right"] as const;
type Side = typeof sides[number];

function addFormula(counts: Map<string, number>, formula: string) {
  const parts = Array.from(formula.matchAll(/([A-Z][a-z]?)([1-9][0-9]*)?/gu));
  if (!parts.length || parts.map(p => p[0]).join("") !== formula) return false;
  for (const [, symbol, n] of parts) counts.set(symbol, (counts.get(symbol) ?? 0) + Number(n ?? 1));
  return true;
}

export function expectedBonds(label: string, charge: number): number | undefined {
  label = forwardGroup(label);
  if (ions.has(label)) return charge === ions.get(label) ? 0 : undefined;
  const neutral = valences.get(label);
  if (neutral === undefined || Math.abs(charge) > 2) return undefined;
  if (!charge) return neutral;
  if (["H", "C", "CH", "CH2", "CH3"].includes(label)) return Math.abs(charge) === 1 ? neutral - 1 : undefined;
  if (["N", "NH", "NH2", "NH3", "NH4", "P", "O", "OH", "S", "SH"].includes(label) && charge <= 1) return neutral + charge;
  if (["F", "Cl", "Br", "I"].includes(label) && charge === -1) return 0;
  return undefined;
}

function facing(a: ChemicalNode, b: ChemicalNode): Side | undefined {
  if (a.x === b.x && a.y !== b.y) return b.y < a.y ? "top" : "bottom";
  if (a.y === b.y && a.x !== b.x) return b.x < a.x ? "left" : "right";
}

type IssueCode = "duplicateRadical" | "missingRadical" | "duplicateAtom" | "bond" | "structure" |
  "single" | "charge" | "overlap" | "bounds" | "formula" |
  "disconnected" | "label" | "carbon" | "unsupported" | "localCharge" |
  "valence" | "dots" | "bracket" | "polymer" | "count";
type Values = Record<string, string | number>;
export type MoleculeIssue = { code: IssueCode; values: Values };

/** Check a single molecule or one repeat unit at authoring time. Never reject an existing document on read. */
export function checkMolecule(spec: ChemicalStructureSpec, formula: string, charge = 0, radicals: string[] = []) {
  const { nodes, bonds, brackets = [] } = spec;
  const byId = new Map(nodes.map(n => [n.key, n]));
  const edges = new Map(nodes.map(n => [n.key, new Map<string, number>()]));
  const errors: MoleculeIssue[] = [];
  const issue = (code: IssueCode, values: Values = {}) => errors.push({ code, values });
  const radical = new Set(radicals);
  if (radical.size !== radicals.length) issue("duplicateRadical");
  for (const key of radical) if (!byId.has(key)) issue("missingRadical", { key });
  for (const atom of nodes) if (byId.get(atom.key) !== atom) issue("duplicateAtom", { key: atom.key });
  function connect(from: string, to: string, order: number, key: string) {
    if (!edges.has(from) || !edges.has(to) || from === to || edges.get(from)!.has(to)) {
      issue("bond", { key, from, to });
      return;
    }
    edges.get(from)!.set(to, order);
    edges.get(to)!.set(from, order);
  }
  for (const bond of bonds) connect(bond.from, bond.to, bond.order, bond.key);
  if (errors.length) return errors;
  if (!isOverlayShape({ id: "molecule", type: "chemicalStructureShape", x: 0, y: 0,
    props: { spec, w: spec.width, h: spec.height } })) issue("structure");
  if (!nodes.length || brackets.length > 1 || spec.arrows?.length || spec.pluses?.length) issue("single");
  if (errors.length) return errors;
  const bracket = brackets[0];
  const bracketCharge = bracket?.kind === "ion" ? bracket.charge : 0;
  const total = nodes.reduce((n, atom) => n + (atom.charge ?? 0), bracketCharge);
  const charged = [...nodes, ...brackets].filter(n => "charge" in n && n.charge).map(n => n.key);
  if (total !== charge) issue("charge", { formula, charge, total, keys: charged.join(", ") || "—" });

  // In a Lewis diagram a shared pair is drawn once, on the side facing
  // its neighbour. A pair on an axis without a nearby atom is a lone pair.
  const shared = new Map<string, number>();
  const positions = new Map<string, string>();
  for (const a of nodes) {
    const pos = [a.x, a.y].join(",");
    if (positions.has(pos)) issue("overlap", { key: a.key, other: positions.get(pos)! });
    positions.set(pos, a.key);
    if (a.x < 0 || a.x > spec.width || a.y < 0 || a.y > spec.height) issue("bounds", { key: a.key });
    if (!a.electrons) continue;
    for (const side of sides) {
      if (a.electrons[side] !== 2) continue;
      const distance = (n: ChemicalNode) => Math.hypot(a.x - n.x, a.y - n.y);
      const b = nodes.filter(n => facing(a, n) === side && distance(n) <= 44)
        .sort((left, right) => distance(left) - distance(right))[0];
      if (!b) continue;
      connect(a.key, b.key, 1, a.key);
      shared.set(a.key, (shared.get(a.key) ?? 0) + 1);
    }
  }
  const reached = new Set([nodes[0].key]);
  for (const key of reached) for (const neighbour of edges.get(key)!.keys()) reached.add(neighbour);
  const counts = new Map<string, number>();
  const expected = new Map<string, number>();
  if (!addFormula(expected, formula)) issue("formula", { formula });
  let ends = 0;
  let assigned = 0;
  for (const atom of nodes) {
    const { key, electrons } = atom;
    const label = forwardGroup(atom.label);
    const identity = { key, label: atom.label || "C" };
    if (!reached.has(key)) issue("disconnected", { ...identity, first: nodes[0].key });
    const order = Array.from(edges.get(key)!.values()).reduce((a, b) => a + b, 0);
    if (!label) {
      if (atom.charge || electrons || radical.has(key)) issue("label", { key });
      if (bracket?.kind === "polymer" && order === 1) { ends++; continue; }
      if (order > 4) issue("carbon", { key, order });
      addFormula(counts, order < 4 ? `CH${4 - order}` : "C");
      continue;
    }
    if (!valences.has(label) && !ions.has(label)) {
      issue("unsupported", identity);
      continue;
    }
    addFormula(counts, label);
    let local = atom.charge ?? 0;
    // The charge outside [NH4]+ or [OH]- replaces the central atom's
    // superscript. Attribute it only if it explains the observed bonds.
    if (bracketCharge && !local && label !== "H" && expectedBonds(label, bracketCharge) === order) {
      local = bracketCharge;
      assigned += local;
    }
    const normal = expectedBonds(label, local);
    const unpaired = radical.has(key) ? 1 : 0;
    const expanded = !local && !unpaired && ((label === "P" && order === 5) || (label === "S" && (order === 4 || order === 6)));
    if (normal === undefined || normal < unpaired || (unpaired && local)) {
      issue("localCharge", { ...identity, charge: local });
    } else if (!expanded && order !== normal - unpaired) {
      issue("valence", { ...identity, order, expected: normal - unpaired });
    }
    if (electrons) {
      const dots = sides.map(side => Number(electrons[side] ?? 0));
      const lone = dots.reduce((a, b) => a + b, 0) - 2 * (shared.get(key) ?? 0);
      const budget = available.get(label);
      if (dots.filter(n => n === 1).length !== unpaired || budget === undefined || lone !== budget - local - order) {
        issue("dots", identity);
      }
    }
  }
  if (bracketCharge !== assigned) issue("bracket", { key: bracket.key, charge: bracketCharge });
  if (bracket?.kind === "polymer" && ends !== 2) issue("polymer", { key: bracket.key });
  for (const symbol of new Set([...counts.keys(), ...expected.keys()])) {
    if (counts.get(symbol) !== expected.get(symbol)) issue("count", {
      formula, symbol, expected: expected.get(symbol) ?? 0, actual: counts.get(symbol) ?? 0,
    });
  }
  return errors;
}
