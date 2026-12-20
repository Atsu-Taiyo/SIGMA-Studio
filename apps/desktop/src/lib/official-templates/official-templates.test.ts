import { describe, expect, it } from "vitest";

import type { BoxBlockNode, ProblemNode } from "@/features/document";
import { BUILTIN_BOX_STYLES } from "@/lib/box-blocks";
import { en } from "@/lib/i18n/dictionaries/en";
import { ja } from "@/lib/i18n/dictionaries/ja";
import { parseMaterialContent } from "@/lib/materials";
import { isOfficialMaterial } from "@/lib/official-materials";
import { SigmaDocumentSchema } from "@/lib/sigma-doc-schema";
import { parseTemplateItem } from "@/lib/templates";

import { isOfficialTemplate, listOfficialTemplateMaterials, listOfficialTemplates, OFFICIAL_TEMPLATE_WORKSPACE_ID } from "./index";

describe("official templates", () => {
  const templates = listOfficialTemplates();

  it("ships the worked-example and entrance-exam layouts", () => {
    expect(templates.map((template) => template.name)).toEqual([
      "例題ページ　指針と練習つき",
      "例題ページ　例から例題へ",
      "例題ページ　考え方と要点つき",
      "共通テスト型 数学Ⅰ，数学A",
      "東大型 数学 問題冊子",
    ]);
    expect(templates.every((template) => template.workspaceId === OFFICIAL_TEMPLATE_WORKSPACE_ID && isOfficialTemplate(template))).toBe(true);
  });

  it.each(listOfficialTemplates().map((template) => [template.name, template] as const))("%s is a document the file schema accepts", (_name, template) => {
    const result = SigmaDocumentSchema.safeParse(template.document);
    expect(result.success ? [] : result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`)).toEqual([]);
    // テンプレートとして保存・読み戻しできる形 (`parseTemplateItem`) でもある。
    expect(parseTemplateItem(template)?.id).toBe(template.id);
  });

  it("gives every block a unique id inside its template", () => {
    for (const template of templates) {
      const ids = JSON.stringify(template.document).match(/"id":"[^"]+"/g) ?? [];
      expect(new Set(ids).size, template.name).toBe(ids.length);
    }
  });

  /** 箱 (と、その箱を直に包む箱) を全部集める。 */
  const collect = (node: unknown, inBox = false): Array<{ box: BoxBlockNode; inBox: boolean }> => {
    if (Array.isArray(node)) return node.flatMap((child) => collect(child, inBox));
    if (!node || typeof node !== "object") return [];
    const isBox = (node as { type?: unknown }).type === "boxBlock";
    return [
      ...(isBox ? [{ box: node as BoxBlockNode, inBox }] : []),
      ...Object.values(node).flatMap((child) => collect(child, inBox || isBox)),
    ];
  };

  it("frames a problem with the problem's own frame, and boxes only a key point or a set of choices", () => {
    for (const template of templates) {
      const boxes = collect(template.document.content);
      expect(boxes.filter(({ inBox }) => inBox), template.name).toEqual([]);
      for (const { box } of boxes) {
        expect(["focus-gold-focus", "kyotsu-choices"], template.name).toContain(box.styleId);
      }
      expect(collect(template.document.content.filter((block) => block.type !== "problem")), template.name).toEqual([]);
      for (const problem of template.document.content.filter((block): block is ProblemNode => block.type === "problem")) {
        expect(collect(problem).length, template.name).toBeLessThanOrEqual(1);
        expect(collect([problem.lead, problem.hints]), template.name).toEqual([]);
        expect(collect(problem.prompt).every(({ box }) => box.styleId === "kyotsu-choices"), template.name).toBe(true);
      }
    }
  });

  it("numbers and frames every worked example with the problem settings", () => {
    for (const template of templates.filter(({ name }) => name.startsWith("例題ページ"))) {
      const examples = template.document.content.filter((block): block is ProblemNode => block.type === "problem" && block.lead.length > 0);
      expect(examples, template.name).toHaveLength(2);
      expect(examples.every((problem) => problem.frame?.enabled && problem.numbering?.enabled), template.name).toBe(true);
    }
  });

  it("does not treat a user template as official", () => {
    expect(isOfficialTemplate({ id: "template_abc" })).toBe(false);
  });
});

describe("official template materials", () => {
  const materials = listOfficialTemplateMaterials();

  it("offers each style's parts as official materials", () => {
    expect(materials.length).toBeGreaterThanOrEqual(15);
    expect(materials.every((material) => isOfficialMaterial(material))).toBe(true);
    expect(new Set(materials.map((material) => material.id)).size).toBe(materials.length);
    expect(materials.map((material) => material.name)).toEqual(expect.arrayContaining([
      "例題　指針と補足つき",
      "例　手順を覚える問題",
      "要点　解答の後のまとめ",
      "共通テスト型 解答群",
      "東大型 大問",
      "中和滴定",
      "ビュレット",
    ]));
  });

  it.each(listOfficialTemplateMaterials().map((material) => [material.name, material] as const))("%s parses as material content", (_name, material) => {
    expect(parseMaterialContent(material.content)).not.toBeNull();
  });
});

describe("names of commercial books", () => {
  const BOOKS = /チャート式|[青赤黄白]チャート|(?:red|blue|yellow|white) chart|focus\s*gold|フォーカスゴールド|数研出版|啓林館/iu;
  const strings = (node: unknown): string[] => typeof node === "string" ? [node]
    : node && typeof node === "object" ? Object.values(node).flatMap(strings) : [];

  it("never reach the screen: dictionaries, box commands, templates and their parts", () => {
    const shown = [
      ...strings([en, ja]),
      ...BUILTIN_BOX_STYLES.flatMap((style) => [style.commandName, style.displayName].map((name) => name.replaceAll("-", " "))),
      ...strings(listOfficialTemplates()),
      ...strings(listOfficialTemplateMaterials()),
    ];
    expect(shown.length).toBeGreaterThan(1000);
    expect(shown.filter((text) => BOOKS.test(text))).toEqual([]);
    // 紙面の札にも、特定の本の呼び名を使わない。
    expect(strings(listOfficialTemplates()).filter((text) => /^\s*(?:CHART|Focus)\s*$/u.test(text))).toEqual([]);
  });
});
