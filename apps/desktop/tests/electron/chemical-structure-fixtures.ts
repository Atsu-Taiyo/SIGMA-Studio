import type { ChemicalBond, ChemicalNode, ChemicalStructureSpec, OverlayShape } from "@/features/document";

type Atom = [label: string, x: number, y: number, options?: Partial<Pick<ChemicalNode, "attachment" | "electrons" | "charge">>];
type Bond = [from: number, to: number, order?: ChemicalBond["order"], inset?: ChemicalBond["inset"]];

function diagram(width: number, height: number, atoms: Atom[], bonds: Bond[] = []): ChemicalStructureSpec {
  return {
    version: 1, width, height,
    nodes: atoms.map(([label, x, y, options], i) => ({ key: "a" + i, label, x, y, ...options })),
    bonds: bonds.map(([from, to, order = 1, inset], i) => ({
      key: "b" + i, from: "a" + from, to: "a" + to, order, ...(inset ? { inset } : {}),
    })),
  };
}

function ring(name: "benzene" | "phenol" | "salicylic"): ChemicalStructureSpec {
  const cy = name === "phenol" ? 118 : 84;
  const atoms: Atom[] = [];
  const bonds: Bond[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = Math.PI * i / 3;
    atoms.push(["", 60 + 44 * Math.sin(angle), cy - 44 * Math.cos(angle)]);
    const next = (i + 1) % 6;
    bonds.push(i % 2 === 0 ? [i, next, 2, "right"] : [i, next]);
  }
  if (name === "phenol") {
    atoms.push(["OH", 60, 20]);
    bonds.push([0, 6]);
  } else if (name === "salicylic") {
    atoms.push(["COOH", 149, 33], ["OH", 149, 135]);
    bonds.push([1, 6], [2, 7]);
  }
  return diagram(name === "salicylic" ? 226 : 120, 175, atoms, bonds);
}

function glucose() {
  // Fischer projection of D-glucose, C2 through C5.
  const atoms: Atom[] = [["CHO", 85, 20]];
  const bonds: Bond[] = [];
  for (const right of [true, false, true, true]) {
    const i = atoms.length;
    const y = 20 + (1 + (i - 1) / 3) * 44;
    atoms.push(["C", 85, y], right ? ["H", 31, y] : ["HO", 31, y, { attachment: "last" }],
      [right ? "OH" : "H", 139, y]);
    bonds.push([i === 1 ? 0 : i - 3, i], [i, i + 1], [i, i + 2]);
  }
  atoms.push(["CH2OH", 85, 240]);
  bonds.push([10, 13]);
  return diagram(180, 264, atoms, bonds);
}

const acid: Atom[] = [["CH3", 16, 76], ["C", 102, 76], ["O", 102, 22], ["OH", 156, 76]];
const ester: Atom[] = [...acid.slice(0, 3), ["O", 156, 76], ["C2H5", 216, 76]];
const acidBonds: Bond[] = [[0, 1], [1, 2, 2], [1, 3]];
const esterBonds: Bond[] = [...acidBonds, [3, 4]];
const pairs = { electrons: { top: 2, bottom: 2, left: 2, right: 2 } } as const;

function esterification(): ChemicalStructureSpec {
  const product = ester.map(([label, x, y]): Atom => [label, x + 568, y]);
  return {
    ...diagram(952, 126, [
      ...acid, ["HO", 287, 76, { attachment: "last" }], ["C2H5", 360, 76],
      ...product, ["H2O", 890, 76],
    ], [...acidBonds, [4, 5], ...esterBonds.map(([a, b, order]): Bond => [a + 6, b + 6, order])]),
    pluses: [{ key: "left", x: 229, y: 76 }, { key: "right", x: 860, y: 76 }],
    arrows: [{ key: "reaction", kind: "equilibrium", x: 446, endX: 548, y: 76, above: "濃硫酸", below: "加熱" }],
  };
}

export function structureSamples(): OverlayShape[] {
  const shapes: OverlayShape[] = [];
  function sample(id: string, caption: string, center: number, top: number, w: number, h: number, spec: ChemicalStructureSpec) {
    const anchor = (dx: number, dy: number) => ({ type: "block" as const, blockId: "structures", dx, dy });
    shapes.push({
      id, type: "chemicalStructureShape", x: 0, y: 0, anchor: anchor(center - w / 2, top), props: { w, h, spec },
    }, {
      id: id + "_caption", type: "text", x: 0, y: 0, anchor: anchor(center - w / 2, top + h + 5),
      props: { w, h: 24, color: "#484848", size: "m", fontSize: 10, blocks: [{
        id: id + "_label", type: "paragraph", align: "center", children: [{ type: "text", text: caption }],
      }] },
    });
  }
  sample("ethanol", "エタノール（全原子）", 110, 40, 218, 146, diagram(252, 148, [
    ["H", 18, 74], ["C", 72, 74], ["C", 126, 74], ["O", 180, 74], ["H", 234, 74],
    ["H", 72, 20], ["H", 72, 128], ["H", 126, 20], ["H", 126, 128],
  ], [[0, 1], [1, 2], [2, 3], [3, 4], [1, 5], [1, 6], [2, 7], [2, 8]]));
  sample("benzene", "ベンゼン（骨格）", 344, 40, 196, 146, ring("benzene"));
  sample("acid", "酢酸", 578, 40, 208, 146, diagram(200, 104, acid, acidBonds));
  sample("salicylic", "サリチル酸", 110, 230, 220, 154, ring("salicylic"));
  sample("phenol", "フェノール", 344, 230, 188, 154, ring("phenol"));
  sample("ester", "酢酸エチル", 578, 230, 218, 154, diagram(280, 104, ester, esterBonds));
  sample("glucose", "グルコース", 110, 426, 204, 205, glucose());
  sample("ammonium", "アンモニウムイオン", 344, 426, 206, 205, {
    ...diagram(196, 168, [
      ["N", 88, 84], ["H", 34, 84], ["H", 142, 84], ["H", 88, 30], ["H", 88, 138],
    ], [[0, 1], [0, 2], [0, 3], [0, 4]]),
    brackets: [{ key: "ion", x: 10, y: 14, width: 156, height: 140, kind: "ion", charge: 1 }],
  });
  sample("pvc", "ポリ塩化ビニル", 578, 426, 218, 205, {
    ...diagram(218, 126, [
      ["", 8, 44], ["CH2", 62, 44], ["CH", 136, 44], ["", 206, 44], ["Cl", 136, 98],
    ], [[0, 1], [1, 2], [2, 3], [2, 4]]),
    brackets: [{ key: "polymer", kind: "polymer", repeat: "n", x: 26, y: 17, width: 160, height: 54 }],
  });
  sample("water", "水の電子式", 80, 690, 144, 94, diagram(130, 80, [
    ["H", 29, 40], ["O", 65, 40, pairs], ["H", 101, 40],
  ]));
  sample("hydroxide", "水酸化物イオンの電子式", 268, 690, 178, 94, {
    ...diagram(136, 88, [["O", 46, 44, pairs], ["H", 82, 44]]),
    brackets: [{ key: "ion", x: 10, y: 12, width: 96, height: 64, kind: "ion", charge: -1 }],
  });
  sample("chlorine", "塩素原子", 462, 690, 134, 94, diagram(100, 80, [
    ["Cl", 50, 40, { electrons: { ...pairs.electrons, right: 1 } }],
  ]));
  sample("calcium", "カルシウムイオン", 607, 690, 150, 94, diagram(100, 80, [["Ca", 36, 44, { charge: 2 }]]));
  sample("reaction", "エステル化（酢酸とエタノール）", 344, 846, 686, 108, esterification());
  return shapes;
}
