import type { ChemicalStructureSpec } from "@/features/document";

type Sugar = "alphaGlucose" | "betaGlucose" | "fructose" | "sucrose" | "maltose" | "cellulose";
type XY = [number, number];

// Number carbons from the anomeric end, then the ring oxygen. Screen y increases down.
export function haworth(kind: Sugar): ChemicalStructureSpec {
  const pair = kind === "maltose" || kind === "sucrose";
  const repeat = kind === "cellulose";
  const spec: ChemicalStructureSpec = { version: 1, width: pair ? 735 : 380, height: 300, nodes: [], bonds: [] };
  function atom(label: string, x: number, y: number) {
    const key = "a" + spec.nodes.length;
    spec.nodes.push({ key, label, x, y });
    return key;
  }
  function join(from: string, to: string, front = false) {
    spec.bonds.push({ key: "b" + spec.bonds.length, from, to, order: 1, ...(front && { style: "bold" as const }) });
  }
  function ring(points: XY[], ketose = false) {
    const keys = points.map(([x, y], i) => atom(i === points.length - 1 ? "O" : ketose && !i ? "C" : "CH", x, y));
    keys.forEach((key, i) => join(key, keys[(i + 1) % keys.length], i === 1));
    return keys;
  }
  function glucose(offset: number, acceptor = false) {
    const x = 170 + offset;
    const [c1, c2, c3, c4, c5] = ring([[x+116,140],[x+58,210],[x-58,210],[x-116,140],[x-58,78],[x+58,78]]);
    join(c5, atom("CH2OH", x-58, 20));
    join(c3, atom("OH", x-58, 148));
    join(c2, atom("OH", x+58, 272));
    if (!acceptor) join(c4, atom(repeat ? "" : "OH", repeat ? 4 : x-116, 206));
    if (repeat) {
      const oxygen = atom("O", 316, 76);
      join(c1, oxygen);
      join(oxygen, atom("", 374, 76));
      spec.brackets = [{ key: "repeat", kind: "polymer", repeat: "n", x: 30, y: 4, width: 319, height: 290 }];
    } else if (!pair || acceptor) join(c1, atom("OH", x+116, kind === "betaGlucose" || acceptor ? 76 : 206));
    return { c1, c4 };
  }
  function fructose(linked: boolean) {
    // In sucrose, turn the fructose residue over so C2 faces the glucose.
    const x = linked ? 550 : 170;
    const sign = linked ? -1 : 1;
    const [c2, c3, c4, c5] = ring([[x+116*sign,112],[x+58*sign,210],[x-58*sign,210],[x-116*sign,112],[x,62]], true);
    if (!linked) join(c2, atom("OH", x+116, 44));
    join(c2, atom("CH2OH", x+116*sign, 112+65*sign));
    join(c3, atom("OH", x+58*sign, 210-60*sign));
    join(c4, atom("OH", x-58*sign, 210+60*sign));
    join(c5, atom("CH2OH", x-116*sign, 112-65*sign));
    return c2;
  }
  if (kind === "fructose") fructose(false);
  else {
    const { c1 } = glucose(0);
    if (pair) {
      const bridge = atom("O", 360, 206);
      join(c1, bridge);
      join(bridge, kind === "maltose" ? glucose(380, true).c4 : fructose(true));
    }
  }
  return spec;
}
