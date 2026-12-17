import type { ApparatusConnection, ApparatusKind, ApparatusPart, ApparatusSpec } from "@/features/document";

type Defaults = Pick<ApparatusPart, "width" | "height"> & Partial<Omit<ApparatusPart, "key" | "kind" | "x" | "y">>;

/** The same defaults power the palette, the ready-made figures and the tools. */
export const instruments = {
  beaker: { width: 100, height: 108, level: 45, ticks: 5, spout: true, conical: false },
  erlenmeyer: { width: 112, height: 128, level: 30, neck: 29, capped: false },
  testTube: { width: 28, height: 130, level: 36, sediment: false, capped: false },
  cylinder: { width: 35, height: 154, level: 45, ticks: 20, capacity: 100, meniscus: true },
  burette: { width: 17, height: 252, level: 82, ticks: 50, capacity: 50, open: true, drop: true },
  pipette: { width: 24, height: 200, level: 77, marked: true, capacity: 10 },
  volumetricFlask: { width: 90, height: 151, level: 77, neck: 19, marked: true, capacity: 100, capped: true },
  stand: { width: 110, height: 260, clamp: 34, reverse: false },
  cell: { width: 230, height: 136, level: 73, divider: false, rightLevel: 73 },
  electrode: { width: 28, height: 120, material: "Pt", bubbles: 0, deposit: false, reverse: false },
  source: { width: 124, height: 39, reading: "DC", reverse: false },
  meter: { width: 42, height: 42, reading: "", voltmeter: false },
  burner: { width: 56, height: 96, flame: 86 },
  roundFlask: { width: 118, height: 163, level: 32, chips: 3, neck: 24, capped: false },
  sideFlask: { width: 118, height: 163, level: 32, chips: 3, neck: 24, reverse: false, capped: false },
  thermometer: { width: 12, height: 110, ticks: 12, temperature: 90 },
  condenser: { width: 160, height: 50, reverse: false },
  stopper: { width: 36, height: 15, holes: 1 },
  washBottle: { width: 83, height: 142, level: 55, depth: 85, reverse: false },
  gasJar: { width: 80, height: 130, level: 0, capped: false },
  trough: { width: 210, height: 95, level: 76 },
  saltBridge: { width: 144, height: 75, depth: 100 },
  uTube: { width: 92, height: 140, level: 65, rightLevel: 65, divider: false },
} satisfies Record<ApparatusKind, Defaults>;

export function part(kind: ApparatusKind, key: string, x: number, y: number, options?: Partial<Defaults>): ApparatusPart {
  return { ...instruments[kind], ...options, kind, key, x, y };
}

type Socket = [string, number, number];
const endpoint = ([part, u, v]: Socket) => ({ part, u, v });
export function connect(key: string, kind: ApparatusConnection["kind"], from: Socket, to: Socket,
  via?: ApparatusConnection["via"]): ApparatusConnection {
  return { key, kind, from: endpoint(from), to: endpoint(to), ...(via ? { via } : {}) };
}
function setup(width: number, height: number, parts: ApparatusPart[], connections: ApparatusConnection[]): ApparatusSpec {
  return { version: 1, width, height, parts, connections };
}

export const setups = {
  titration: setup(360, 440, [
    part("stand", "stand", 48, 36, { width: 82, height: 372, clamp: 28 }),
    part("burette", "burette", 184, 20, { height: 269, label: "NaOH", labelOffset: { x: 70, y: -44 } }),
    part("erlenmeyer", "flask", 136, 290, { height: 118, label: "HCl", labelOffset: { x: 88, y: 36 } }),
  ], [connect("hold", "clamp", ["stand", 1, .28], ["burette", .5, .447])]),
  electrolysis: setup(400, 320, [
    part("cell", "cell", 54, 128, { width: 292, height: 148, label: "H₂SO₄ (aq)" }),
    part("source", "dc", 138, 26),
    part("electrode", "anode", 104, 107, { bubbles: 4, height: 148, label: "O₂", labelOffset: { x: -42, y: -30 } }),
    part("electrode", "cathode", 268, 107, { bubbles: 8, reverse: true, height: 148, label: "H₂", labelOffset: { x: 42, y: -30 } }),
  ], [
    connect("positive", "wire", ["dc", 0, .5], ["anode", .5, 0]),
    connect("negative", "wire", ["dc", 1, .5], ["cathode", .5, 0]),
  ]),
  daniell: setup(476, 315, [
    part("beaker", "left", 32, 133, { width: 158, height: 138, ticks: 0, label: "ZnSO₄ (aq)" }),
    part("beaker", "right", 286, 133, { width: 158, height: 138, ticks: 0, label: "CuSO₄ (aq)", pattern: "dots" }),
    part("electrode", "zinc", 68, 108, { material: "Zn", width: 34, height: 145 }),
    part("electrode", "copper", 374, 108, { material: "Cu", width: 34, height: 145 }),
    part("saltBridge", "bridge", 141, 103, { width: 194, height: 132, label: "KCl", labelOffset: { x: 0, y: -66 } }),
    part("meter", "meter", 217, 20, { voltmeter: true }),
  ], [
    connect("minus", "wire", ["meter", 0, .5], ["zinc", .5, 0]),
    connect("plus", "wire", ["meter", 1, .5], ["copper", .5, 0]),
  ]),
  distillation: setup(515, 411, [
    part("sideFlask", "boiler", 58, 107, { level: 31, chips: 5 }),
    part("stopper", "cap", 99, 105),
    part("thermometer", "temp", 111, 31, { temperature: 78 }),
    part("burner", "heat", 89, 270),
    part("condenser", "cooler", 203, 159, { width: 176, height: 58, angle: 19, label: "H₂O", labelOffset: { x: -32, y: -60 } }),
    part("erlenmeyer", "receiver", 375, 252, { height: 114, level: 17 }),
  ], [
    connect("vapor", "tube", ["boiler", 1, .28], ["cooler", 0, .5]),
    connect("condensate", "tube", ["cooler", 1, .5], ["receiver", .5, .1], [{ x: 431, y: 236 }]),
  ]),
  waterDisplacement: setup(510, 332, [
    part("roundFlask", "generator", 31, 98, { level: 31, chips: 0, label: "H₂O₂ + MnO₂" }),
    part("stopper", "cap", 72, 94),
    part("trough", "water", 222, 185, { width: 260, height: 100, pattern: "plain", label: "H₂O" }),
    part("gasJar", "collector", 338, 54, { height: 193, angle: 180, width: 100, level: 42, pattern: "dots",
      label: "O₂", labelOffset: { x: 0, y: -43 } }),
  ], [
    connect("oxygen", "tube", ["cap", .5, 1], ["collector", .5, .12],
      [{ x: 90, y: 41 }, { x: 203, y: 41 }, { x: 267, y: 258 }, { x: 388, y: 258 }]),
  ]),
};
export type SetupName = keyof typeof setups;

export function apparatusDisplaySize(spec: ApparatusSpec) {
  const scale = Math.min(1, 440 / spec.width, 440 / spec.height);
  return { w: spec.width * scale, h: spec.height * scale };
}

export function blankSetup(): ApparatusSpec {
  return setup(480, 440, [], []);
}
