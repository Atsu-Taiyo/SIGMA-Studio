import type { ChemicalBond, ChemicalNode, ChemicalStructureSpec } from "@/features/document";

type Atom = [label: string, x: number, y: number, options?: Pick<ChemicalNode, "charge" | "attachment" | "electrons">];
type Bond = [from: number, to: number, order?: ChemicalBond["order"], inset?: ChemicalBond["inset"]];

export function diagram(width: number, height: number, atoms: Atom[], bonds: Bond[] = []): ChemicalStructureSpec {
  return {
    version: 1, width, height,
    nodes: atoms.map(([label, x, y, options], i) => ({ key: "a" + i, label, x, y, ...options })),
    bonds: bonds.map(([from, to, order = 1, inset], i) => ({
      key: "b" + i, from: "a" + from, to: "a" + to, order, ...(inset ? { inset } : {}),
    })),
  };
}

// Keep textbook groups editable. Branches point up unless explicitly placed below.
type Branch = [at: number, label: string, order?: ChemicalBond["order"], below?: boolean];
export function chain(groups: string[], orders: ChemicalBond["order"][] = [], branches: Branch[] = []) {
  const y = branches.some(([, , , below]) => !below) ? 76 : 24;
  const atoms: Atom[] = [];
  const bonds: Bond[] = [];
  let x = 22;
  groups.forEach((group, i) => {
    if (i) {
      x += 54 + (groups[i - 1].length > 2 ? 30 : groups[i - 1] === "CH" ? 20 : 0);
      bonds.push([i - 1, i, orders[i - 1]]);
    }
    atoms.push([group, x, y]);
  });
  for (const [at, label, order, below] of branches) {
    bonds.push([at, atoms.length, order]);
    atoms.push([label, atoms[at][1], y + (below ? 54 : -54)]);
  }
  const right = Math.max(...atoms.map(([label, ax]) => ax + (label.length === 1 ? 22 : label.length > 3 ? 76 : 52)));
  return diagram(right, y + (branches.some(([, , , below]) => below) ? 78 : 26), atoms, bonds);
}

export function ring(first?: string, second?: string, position = 2, saturated = false) {
  const atoms: Atom[] = [];
  const bonds: Bond[] = [];
  const cy = first && !second ? 118 : 84;
  const left = second && position === 4 ? 118 : 60;
  for (let i = 0; i < 6; i++) {
    const angle = Math.PI * i / 3;
    atoms.push(["", left + 44 * Math.sin(angle), cy - 44 * Math.cos(angle)]);
    const next = (i + 1) % 6;
    bonds.push(!saturated && i % 2 === 0 ? [i, next, 2, "right"] : [i, next]);
  }
  if (first) {
    bonds.push([second ? 1 : 0, 6]);
    atoms.push([first, second ? left + 89 : left, second ? 33 : 20]);
  }
  if (second) {
    bonds.push([position, 7]);
    if (second === "acetoxy") {
      atoms.push(["O", 149, 135], ["C", 203, 135], ["O", 203, 81], ["CH3", 257, 135]);
      bonds.push([7, 8], [8, 9, 2], [8, 10]);
    } else if (position === 4) {
      atoms.push(["H3C", left - 89, 135, { attachment: "last" }]);
    } else if (position === 3) {
      atoms.push([second, left, 186]);
    } else {
      atoms.push([second, left + 89, 135]);
    }
  }
  const width = second === "acetoxy" ? 308 : second ? left + 170 : first && first.length > 3 ? 146 : 126;
  return diagram(width, position === 3 ? 210 : first ? 178 : 166, atoms, bonds);
}

export function sugar(sides: string) {
  // Fischer projection, read from the aldehyde end. R/L indicate the side
  // bearing OH, not the absolute configuration at that stereocentre.
  const atoms: Atom[] = [["CHO", 85, 20]];
  const bonds: Bond[] = [];
  let previous = 0;
  for (const [row, side] of Array.from(sides).entries()) {
    const i = atoms.length;
    const y = 64 + row * 44;
    atoms.push(["C", 85, y], side === "R" ? ["H", 31, y] : ["HO", 31, y, { attachment: "last" }],
      [side === "R" ? "OH" : "H", 139, y]);
    bonds.push([previous, i], [i, i + 1], [i, i + 2]);
    previous = i;
  }
  bonds.push([previous, atoms.length]);
  const y = 64 + sides.length * 44;
  atoms.push(["CH2OH", 85, y]);
  return diagram(180, y + 24, atoms, bonds);
}

export function polymer(side?: string): ChemicalStructureSpec {
  const atoms: Atom[] = [["", 8, 44], ["CH2", 62, 44], [side ? "CH" : "CH2", 136, 44], ["", 210, 44]];
  const bonds: Bond[] = [[0, 1], [1, 2], [2, 3]];
  if (side) {
    atoms.push([side, 136, 98]);
    bonds.push([2, 4]);
  }
  return {
    ...diagram(218, side ? 126 : 96, atoms, bonds),
    brackets: [{ key: "polymer", kind: "polymer", repeat: "n", x: 26, y: 17, width: 166, height: 54 }],
  };
}

export function hydride(symbol: string, count: number, dots = false, charge = 0): ChemicalStructureSpec {
  const d = dots ? 36 : 54;
  const x = count === 1 ? 36 : d + 32;
  const y = count === 4 ? d + 28 : 36;
  const pair = { top: 2, left: 2, right: 2, bottom: 2 } as const;
  const atoms: Atom[] = [[symbol, x, y, dots ? { electrons: pair } : {}]];
  const bonds: Bond[] = [];
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]].slice(0, count)) {
    if (!dots) bonds.push([0, atoms.length]);
    atoms.push(["H", x + d * dx, y + d * dy]);
  }
  const height = y + (count >= 3 ? d + 28 : 36);
  const width = x + d + 32;
  const spec = diagram(width + (charge ? 22 : 0), height, atoms, bonds);
  if (charge) spec.brackets = [{ key: "ion", kind: "ion", charge, x: 8, y: 6, width: width - 16, height: height - 12 }];
  return spec;
}
