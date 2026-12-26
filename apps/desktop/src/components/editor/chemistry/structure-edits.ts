import type { ChemicalBracket, ChemicalNode, ChemicalStructureSpec as Spec } from "@/features/document";
import { atomLabel } from "@/features/rendering/adapters";

export type ElectronSide = keyof NonNullable<ChemicalNode["electrons"]>;
type Ion = Extract<ChemicalBracket, { kind: "ion" }>;

export function nextKey(spec: Spec, prefix: string) {
  const keys = new Set([...spec.nodes, ...spec.bonds, ...spec.brackets ?? [], ...spec.arrows ?? [], ...spec.pluses ?? []]
    .map(part => part.key));
  let index = keys.size;
  while (keys.has(prefix + index)) index++;
  return prefix + index;
}

function neighbours(spec: Spec, key: string) {
  return new Set(spec.bonds.flatMap(b => b.from === key ? [b.to] : b.to === key ? [b.from] : []));
}

/** Bisect the widest gap. This points out of a ring and into the missing arm of NH3. */
export function additionPoint(spec: Spec, atom: ChemicalNode) {
  const bonded = neighbours(spec, atom.key);
  const angles = spec.nodes.filter(n => bonded.has(n.key))
    .map(n => Math.atan2(n.y - atom.y, n.x - atom.x)).sort((a, b) => a - b);
  let angle = 0;
  let widest = 0;
  for (const [i, start] of angles.entries()) {
    const gap = (angles[i + 1] ?? angles[0] + Math.PI * 2) - start;
    if (gap > widest) {
      widest = gap;
      angle = start + gap / 2;
    }
  }
  // Keep vertical/horizontal bonds exactly aligned for Lewis pair detection.
  const dx = Math.round(54 * Math.cos(angle));
  const dy = Math.round(54 * Math.sin(angle));
  let x = atom.x + dx;
  const y = atom.y + dy;
  // Leave space after an unusually wide condensed label.
  const { box } = atomLabel(atom);
  if (!dy) x = dx > 0 ? Math.max(x, box.right + 38) : Math.min(x, box.left - 38);
  return { x, y };
}

export function enclosingIon(spec: Spec, atom: ChemicalNode) {
  return spec.brackets?.find((b): b is Ion => b.kind === "ion" &&
    b.x <= atom.x && atom.x <= b.x + b.width && b.y <= atom.y && atom.y <= b.y + b.height);
}

function fitIon(ion: Ion, atoms: ChemicalNode[]): Ion {
  const boxes = atoms.map(n => atomLabel(n).box);
  const x = Math.min(ion.x, ...boxes.map(b => b.left - 15));
  const y = Math.min(ion.y, ...boxes.map(b => b.top - 15));
  const right = Math.max(ion.x + ion.width, ...boxes.map(b => b.right + 15));
  const bottom = Math.max(ion.y + ion.height, ...boxes.map(b => b.bottom + 15));
  return { ...ion, x, y, width: right - x, height: bottom - y };
}

// Keep every part in the same coordinate system when a branch grows above or left of the origin.
export function addAtom(spec: Spec, atom: ChemicalNode, label: string, point = additionPoint(spec, atom)): Spec {
  const key = nextKey(spec, "atom");
  const added = { ...point, label, key };
  const ion = enclosingIon(spec, atom);
  return fitNodes({
    ...spec,
    nodes: [...spec.nodes, added],
    bonds: [...spec.bonds, { key: nextKey(spec, "bond"), from: atom.key, to: key, order: 1 }],
    ...(spec.brackets && { brackets: spec.brackets.map(b => b === ion ? fitIon(ion, [added]) : b) }),
  }, [added]);
}

export function fitNodes(spec: Spec, points = spec.nodes): Spec {
  const dx = Math.max(0, ...points.map(n => 20 - n.x));
  const dy = Math.max(0, ...points.map(n => 20 - n.y));
  const move = <T extends { x: number; y: number }>(p: T) => ({ ...p, x: p.x + dx, y: p.y + dy });
  return {
    ...spec,
    width: Math.max(spec.width, ...points.map(n => n.x + 20)) + dx,
    height: Math.max(spec.height, ...points.map(n => n.y + 20)) + dy,
    nodes: spec.nodes.map(move),
    ...(spec.brackets && { brackets: spec.brackets.map(move) }),
    ...(spec.pluses && { pluses: spec.pluses.map(move) }),
    ...(spec.arrows && { arrows: spec.arrows.map(a => ({ ...move(a), endX: a.endX + dx })) }),
  };
}

export function replaceAtom(spec: Spec, atom: ChemicalNode): Spec {
  const ion = enclosingIon(spec, atom);
  return {
    ...spec, nodes: spec.nodes.map(n => n.key === atom.key ? atom : n),
    ...(ion && { brackets: spec.brackets?.map(b => b === ion ? fitIon(ion, [atom]) : b) }),
  };
}

export function cycleDots(spec: Spec, atom: ChemicalNode, side: ElectronSide) {
  const electrons = { ...atom.electrons };
  const count = electrons[side] ?? 0;
  if (count === 2) delete electrons[side];
  else electrons[side] = count === 1 ? 2 : 1;
  const next: ChemicalNode = { ...atom, electrons };
  if (!Object.keys(electrons).length) delete next.electrons;
  return replaceAtom(spec, next);
}

export function changeCharge(spec: Spec, atom: ChemicalNode, delta: number, outside: boolean): Spec {
  if (!outside) {
    const next: ChemicalNode = { ...atom, charge: (atom.charge ?? 0) + delta };
    if (!next.charge) delete next.charge;
    return replaceAtom(spec, next);
  }
  const ion = enclosingIon(spec, atom);
  const brackets = spec.brackets ?? [];
  if (ion) {
    const charge = ion.charge + delta;
    const updated: Spec = { ...spec, brackets: charge ? brackets.map(b => b === ion ? { ...ion, charge } : b)
      : brackets.filter(b => b !== ion) };
    if (!updated.brackets?.length) delete updated.brackets;
    return updated;
  }
  // Do not enclose other molecules in a reaction. A Lewis diagram may have no strokes at all.
  const component = new Set([atom.key]);
  for (const key of component) for (const neighbour of neighbours(spec, key)) component.add(neighbour);
  const molecule = !spec.bonds.length && !spec.arrows?.length && !spec.pluses?.length
    ? spec.nodes : spec.nodes.filter(n => component.has(n.key));
  const bracket = fitIon({ key: nextKey(spec, "ion"), kind: "ion", charge: delta,
    x: atom.x, y: atom.y, width: 0, height: 0 }, molecule);
  return { ...spec, brackets: [...brackets, bracket] };
}

export function cycleBond(spec: Spec, key: string, initial: Spec): Spec {
  return { ...spec, bonds: spec.bonds.map(b => {
    if (b.key !== key) return b;
    const next = { ...b };
    next.order = b.order === 3 ? 1 : b.order === 2 ? 3 : 2;
    // v1 only allows the inset side on double bonds. Restore it when cycling a ring back to 2.
    const inset = initial.bonds.find(old => old.key === key && old.from === b.from && old.to === b.to)?.inset;
    delete next.style;
    if (next.order === 2 && inset) next.inset = inset;
    else delete next.inset;
    return next;
  }) };
}

export function deletePart(spec: Spec, key: string): Spec {
  const nodes = spec.nodes.filter(n => n.key !== key);
  if (!nodes.length) return spec;
  return { ...spec, nodes, bonds: spec.bonds.filter(b => b.key !== key && b.from !== key && b.to !== key) };
}
