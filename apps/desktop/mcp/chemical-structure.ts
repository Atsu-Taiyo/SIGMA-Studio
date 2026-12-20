import { z } from "zod";
import { chemicalTemplates, searchChemicalTemplates, templateName, type ChemicalTemplate } from "@/features/chemistry/catalog";
import { checkMolecule } from "@/features/chemistry/check-molecule";
import { normalizeOverlaySnapshot, type SigmaDocument } from "@/features/document";
import { tv } from "@/lib/ai/validation-locale";

const key = z.string().trim().min(1);
const position = { key, x: z.number(), y: z.number() };
const size = { width: z.number().positive(), height: z.number().positive() };
const dots = z.union([z.literal(0), z.literal(1), z.literal(2)]).optional();
const charge = z.number().int();
const spec = z.strictObject({
  version: z.literal(1), ...size,
  nodes: z.array(z.strictObject({
    ...position, label: z.string().describe("元素記号、CH3・OH・COOH などの原子団。空文字は骨格の炭素。"),
    manualLabelOrder: z.literal(true).optional().describe("表記の左右を固定する場合のみ true。"),
    charge: charge.optional(), attachment: z.enum(["first", "last"]).optional(),
    electrons: z.strictObject({ top: dots, bottom: dots, left: dots, right: dots }).optional()
      .describe("上下左右の電子数。電子式の共有電子対は同じ行か列で44px以内にある相手に向け、片側だけに2を指定。結合線とは重ねない。"),
  })).min(1).max(512),
  bonds: z.array(z.strictObject({
    key, from: key, to: key, order: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    style: z.enum(["wedge", "hashed", "bold"]).optional().describe("単結合のみ。from が細い端、to が手前（wedge）または奥（hashed）。bold は環の手前の太線。"),
    inset: z.enum(["left", "right"]).optional(),
  })).max(1024),
  brackets: z.array(z.union([
    z.strictObject({ ...position, ...size, kind: z.literal("ion"), charge }),
    z.strictObject({ ...position, ...size, kind: z.literal("polymer"), repeat: z.literal("n") }),
  ])).max(1).optional(),
});

export const moleculeInput = {
  templateId: key.optional().describe("search_chemical_structures の候補の templateId。"),
  query: key.optional().describe("名前・別名・分子式の完全一致。複数候補なら templateId で選び直します。"),
  spec: spec.optional().describe("辞書外の分子・イオン・繰り返し単位を1つ。左上原点のpx座標。原子と結合のキーは図内で一意。"),
  formula: key.optional().describe("spec のとき必須。分子式または繰り返し単位の組成。電荷を除き NH4 のように指定。"),
  charge: charge.optional().describe("分子式全体の電荷。spec では省略時0。NH4+ なら 1。"),
  radicals: z.array(key).optional().describe("不対電子を1つ持ち、通常より結合が1つ少ない原子のキー。"),
  w: z.number().positive().optional(), h: z.number().positive().optional(),
};

export function candidate(item: ChemicalTemplate) {
  return { templateId: item.id, name: templateName(item, "ja"), english: templateName(item, "en"), formula: item.formula, charge: item.charge };
}

export function resolveMolecule(input: z.infer<z.ZodObject<typeof moleculeInput>>) {
  const { query, templateId, formula, radicals } = input;
  if ([query, templateId, input.spec].filter(Boolean).length !== 1) {
    throw new Error("query、templateId、spec のいずれか1つを指定してください。");
  }
  if (input.spec) {
    if (!formula) throw new Error("spec の照合用に formula を指定してください。");
    const molecule = input.spec;
    const issues = checkMolecule(molecule, formula, input.charge, radicals);
    if (issues.length) {
      const messages = issues.map(({ code, values }) => tv(`molecule.${code}`, values));
      return { ok: false as const, error: [tv("molecule.invalid"), ...messages].join("\n"), issues };
    }
    return { ok: true as const, spec: molecule };
  }
  if (formula || radicals) throw new Error("formula と radicals は spec のときだけ指定してください。");
  const exact = templateId ? chemicalTemplates.filter(item => item.id === templateId)
    : searchChemicalTemplates(query!, { exactOnly: true });
  const matches = exact.filter(item => input.charge === undefined || item.charge === input.charge);
  if (exact.length && !matches.length) {
    return { ok: false as const, error: tv("molecule.templateCharge", { charge: input.charge }), candidates: exact.map(candidate) };
  }
  if (matches.length !== 1) {
    const candidates = matches.length || !query ? matches : searchChemicalTemplates(query);
    return { ok: false as const, error: matches.length
      ? "候補が複数あります。異性体・表記を確認して templateId を指定してください。"
      : "一致するひな形がありません。候補を確認するか spec を指定してください。", candidates: candidates.map(candidate) };
  }
  return { ok: true as const, spec: matches[0].spec };
}

export function findChemicalShape(document: SigmaDocument, shapeId: string) {
  const shape = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot).shapes.find(s => s.id === shapeId);
  if (shape?.type !== "chemicalStructureShape") throw new Error(`構造式が見つかりません。shapeId=${shapeId}`);
  return shape;
}
