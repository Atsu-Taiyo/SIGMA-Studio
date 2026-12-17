import { z } from "zod";
import { instruments, setups, type SetupName } from "@/features/apparatus/catalog";
import { normalizeOverlaySnapshot, type SigmaDocument } from "@/features/document";
import { apparatusKinds, apparatusLimits, isApparatusSpec } from "@/features/document/apparatus-validation";
import { createTranslator } from "@/lib/i18n";

const key = z.string().min(1).max(128);
const label = z.string().max(160).optional();
const flag = z.boolean().optional();
const length = z.number().min(1).max(10000);
const size = { width: length, height: length };
const coordinate = z.number().min(-20000).max(20000);
const point = z.strictObject({ x: coordinate, y: coordinate });
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/u).optional();
const unit = z.number().min(0).max(1);
const endpoint = z.strictObject({ part: key, u: unit, v: unit }).describe("器具の key と、回転前の器具内の相対位置。左上(0,0)、右下(1,1)。");
function number(name: keyof typeof apparatusLimits) {
  const [min, max] = apparatusLimits[name];
  const schema = z.number().min(min).max(max);
  return (["ticks", "holes", "chips", "bubbles"].includes(name) ? schema.int() : schema).optional();
}
const part = z.strictObject({
  key, kind: z.enum(apparatusKinds), ...point.shape, ...size, angle: number("angle"), label,
  labelOffset: point.optional(), level: number("level"), rightLevel: number("rightLevel"),
  pattern: z.enum(["hatch", "dots", "plain"]).optional(), color, rightColor: color,
  conical: flag, spout: flag, ticks: number("ticks"), capacity: number("capacity"), marked: flag,
  neck: number("neck"), capped: flag, sediment: flag, meniscus: flag, open: flag, drop: flag,
  clamp: number("clamp"), reverse: flag, divider: flag, material: label, bubbles: number("bubbles"),
  deposit: flag, voltmeter: flag, reading: label, flame: number("flame"), chips: number("chips"),
  temperature: number("temperature"), holes: number("holes"), depth: number("depth"),
});
const connection = z.strictObject({
  key, kind: z.enum(["wire", "tube", "clamp"]), from: endpoint, to: endpoint,
  via: z.array(point).max(32).optional(), label,
});
const names = Object.keys(setups) as SetupName[];
export const apparatusInput = {
  templateId: z.enum(names).optional(),
  spec: z.strictObject({
    version: z.literal(1), ...size, parts: z.array(part).min(1).max(128), connections: z.array(connection).max(256),
  }).optional().describe("左上原点のpx座標。器具と接続の key は図内で一意。angle は時計回りの度、level は底からの百分率。"),
  w: z.number().positive().optional(), h: z.number().positive().optional(),
};

export function searchApparatus(query: string) {
  const ja = createTranslator("ja", "shape"), en = createTranslator("en", "shape");
  const term = query.trim().normalize("NFKC").toLowerCase();
  function describe(id: SetupName | typeof apparatusKinds[number]) {
    return { name: ja(`apparatus.${id}`), english: en(`apparatus.${id}`) };
  }
  function matches(id: SetupName | typeof apparatusKinds[number]) {
    const { name, english } = describe(id);
    return [id, name, english].some(s => s.normalize("NFKC").toLowerCase().includes(term));
  }
  const candidates = names.filter(id => matches(id) || setups[id].parts.some(p => matches(p.kind)))
    .map(templateId => ({ templateId, ...describe(templateId), spec: setups[templateId] }));
  const parts = apparatusKinds.filter(matches).map(kind => ({ kind, ...describe(kind), ...instruments[kind] }));
  return { ok: true as const, candidates, parts };
}

export function resolveApparatus(input: z.infer<z.ZodObject<typeof apparatusInput>>) {
  if (!!input.templateId === !!input.spec) throw new Error("templateId または spec のどちらか一方を指定してください。");
  const spec = input.templateId ? setups[input.templateId] : input.spec;
  if (!isApparatusSpec(spec)) throw new Error("実験装置の器具と接続の key、接続先、寸法を確認してください。");
  return spec;
}

export function findApparatus(document: SigmaDocument, shapeId: string) {
  const shape = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot).shapes.find(s => s.id === shapeId);
  if (shape?.type !== "apparatusShape") throw new Error(`実験装置が見つかりません。shapeId=${shapeId}`);
  return shape;
}
