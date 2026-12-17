import type { ApparatusKind, ApparatusSpec } from "./model/apparatus";

export const apparatusKinds = [
  "beaker", "erlenmeyer", "testTube", "cylinder", "burette", "pipette", "volumetricFlask", "stand",
  "cell", "electrode", "source", "meter", "burner", "roundFlask", "sideFlask", "thermometer",
  "condenser", "stopper", "washBottle", "gasJar", "trough", "saltBridge", "uTube",
] as const satisfies readonly ApparatusKind[];

type Fields = Record<string, unknown>;
const record = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);
const range = (v: unknown, min: number, max: number) => typeof v === "number" && v >= min && v <= max;
const point = (v: unknown) => record(v) && range(v.x, -20000, 20000) && range(v.y, -20000, 20000);
const size = (v: Fields) => range(v.width, 1, 10000) && range(v.height, 1, 10000);
const text = (v: unknown) => v === undefined || (typeof v === "string" && v.length <= 160);
const color = (v: unknown) => v === undefined || (typeof v === "string" && /^#[0-9a-f]{6}$/iu.test(v));

export const apparatusLimits = {
  angle: [-360, 360], level: [0, 100], rightLevel: [0, 100], ticks: [0, 100], capacity: [0.01, 10000],
  neck: [10, 80], clamp: [0, 100], bubbles: [0, 20], flame: [0, 100], chips: [0, 12],
  temperature: [-20, 200], holes: [0, 3], depth: [0, 100],
} as const;

function validPart(part: Fields) {
  if (!apparatusKinds.some(kind => kind === part.kind) || !point(part) || !size(part) ||
      !text(part.label) || !text(part.material) || !text(part.reading) ||
      (part.labelOffset !== undefined && !point(part.labelOffset)) ||
      !color(part.color) || !color(part.rightColor) ||
      (part.pattern !== undefined && !["hatch", "dots", "plain"].some(p => p === part.pattern))) return false;
  return Object.entries(apparatusLimits).every(([k, [lo, hi]]) => part[k] === undefined || range(part[k], lo, hi)) &&
    ["ticks", "bubbles", "chips", "holes"].every(k => part[k] === undefined || Number.isInteger(part[k])) &&
    ["conical", "spout", "marked", "capped", "sediment", "meniscus", "open", "drop", "reverse",
      "divider", "deposit", "voltmeter"].every(k => part[k] === undefined || typeof part[k] === "boolean");
}

/** Check known v1 fields without rebuilding or stripping future optional fields. */
export function isApparatusSpec(value: unknown): value is ApparatusSpec {
  if (!record(value) || value.version !== 1 || !size(value) ||
      !Array.isArray(value.parts) || !value.parts.length || value.parts.length > 128 ||
      !Array.isArray(value.connections) || value.connections.length > 256) return false;
  const keys = new Set<string>();
  function unique(v: unknown): v is Fields {
    if (!record(v) || typeof v.key !== "string" || !v.key.trim() || v.key.length > 128 || keys.has(v.key)) return false;
    keys.add(v.key);
    return true;
  }
  if (!value.parts.every(p => unique(p) && validPart(p))) return false;
  const parts = new Set(keys);
  const endpoint = (v: unknown): v is Fields => record(v) && typeof v.part === "string" &&
    parts.has(v.part) && range(v.u, 0, 1) && range(v.v, 0, 1);
  return value.connections.every(c => unique(c) && (c.kind === "wire" || c.kind === "tube" || c.kind === "clamp") &&
    endpoint(c.from) && endpoint(c.to) && c.from.part !== c.to.part && text(c.label) &&
    (c.via === undefined || (Array.isArray(c.via) && c.via.length <= 32 && c.via.every(point))));
}
