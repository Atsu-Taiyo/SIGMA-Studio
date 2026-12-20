import { describe, expect, it } from "vitest";

import type { BoxBlockNode, ListNode, ParagraphNode, ProblemNode } from "@/features/document";
import { BUILTIN_BOX_STYLES } from "@/lib/box-blocks";
import { en } from "@/lib/i18n/dictionaries/en";
import { ja } from "@/lib/i18n/dictionaries/ja";
import { parseMaterialContent } from "@/lib/materials";
import { isOfficialMaterial } from "@/lib/official-materials";
import { getPrintableDocument } from "@/lib/print-renderer";
import { SigmaDocumentSchema } from "@/lib/sigma-doc-schema";
import { parseTemplateItem } from "@/lib/templates";

import { ESSAY_ANSWER } from "./english";
import { isOfficialTemplate, listOfficialTemplateMaterials, listOfficialTemplates, OFFICIAL_TEMPLATE_WORKSPACE_ID } from "./index";

/** 節点の中の文字を順につなぐ。 */
const textOf = (node: unknown): string => {
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (!node || typeof node !== "object") return "";
  return (node as { type?: unknown }).type === "text" ? (node as { text: string }).text : Object.values(node).map(textOf).join("");
};

describe("official templates", () => {
  const templates = listOfficialTemplates();

  it("ships the worked-example, entrance-exam and English layouts", () => {
    expect(templates.map((template) => template.name)).toEqual([
      "例題ページ　指針と練習つき",
      "例題ページ　例から例題へ",
      "例題ページ　考え方と要点つき",
      "共通テスト型 数学Ⅰ，数学A",
      "東大型 数学 問題冊子",
      "京大型 数学 問題冊子",
      "英語長文　本文と設問",
      "英文法　要点と演習",
      "英作文　課題と書く欄",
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

  // 共通テスト型の会話文は、本物の冊子でも破線で囲まれている。
  const isDialogue = (box: BoxBlockNode) => box.styleId === "fancybox" && box.frame?.borderStyle === "dashed";
  const isExamBox = (box: BoxBlockNode) => box.styleId === "kyotsu-choices" || isDialogue(box);

  it("frames a problem with the problem's own frame, and boxes only a key point, a set of choices or a dialogue", () => {
    for (const template of templates) {
      const boxes = collect(template.document.content);
      expect(boxes.filter(({ inBox }) => inBox), template.name).toEqual([]);
      for (const { box } of boxes) {
        expect(box.styleId === "focus-gold-focus" || isExamBox(box), template.name).toBe(true);
      }
      expect(collect(template.document.content.filter((block) => block.type !== "problem")), template.name).toEqual([]);
      for (const problem of template.document.content.filter((block): block is ProblemNode => block.type === "problem")) {
        if (!collect(problem).some(({ box }) => isExamBox(box))) {
          expect(collect(problem).length, template.name).toBeLessThanOrEqual(1);
        }
        expect(collect([problem.lead, problem.hints]), template.name).toEqual([]);
        expect(collect(problem.prompt).every(({ box }) => isExamBox(box)), template.name).toBe(true);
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

  it("keeps the variables of bold math italic: the bold command is outside the font command", () => {
    const bold = templates.flatMap(({ document }) => JSON.stringify(document).match(/"tex":"(?:[^"\\]|\\.)*"/gu) ?? [])
      .map((source) => (JSON.parse(`{${source}}`) as { tex: string }).tex)
      .filter((tex) => /\\(?:boldsymbol|mathbf|bm|pmb)\b/u.test(tex));
    expect(bold.length).toBeGreaterThan(0);
    expect(bold.filter((tex) => !tex.startsWith("\\boldsymbol{"))).toEqual([]);
  });

  describe("English materials", () => {
    const english = templates.filter(({ id }) => id.includes("_english_")).map((template) => {
      const problems = template.document.content.filter((block): block is ProblemNode => block.type === "problem");
      return {
        name: template.name,
        document: template.document,
        questions: problems,
        answers: problems.at(-1)!.solution,
      };
    });
    const lists = (node: unknown): ListNode[] => {
      if (Array.isArray(node)) return node.flatMap(lists);
      if (!node || typeof node !== "object") return [];
      return [...((node as { type?: unknown }).type === "list" ? [node as ListNode] : []), ...Object.values(node).flatMap(lists)];
    };
    const askList = (blocks: unknown) => lists(blocks).filter(({ markerStyle }) => markerStyle === "paren");

    it("collects every answer after the last question, on a page of its own that the student output drops", () => {
      expect(english).toHaveLength(3);
      for (const { name, document, questions, answers } of english) {
        // 番号の無い (= 問題文の無い) 問題を足すと、その空の問題文だけのページができることがある。
        expect(questions.every(({ numbering, prompt }) => numbering?.enabled === true && prompt.length > 0), name).toBe(true);
        expect(document.content.at(-1), name).toBe(questions.at(-1));
        expect(questions.slice(0, -1).every(({ solution }) => solution.length === 0), name).toBe(true);
        expect(questions.every(({ hints }) => hints.length === 0), name).toBe(true);
        expect((answers[0] as ParagraphNode).pagination?.break, name).toBe(true);
        expect(JSON.stringify(getPrintableDocument(document, "teacher")), name).toContain("解答と解説");
        expect(JSON.stringify(getPrintableDocument(document, "student")), name).not.toContain("解答と解説");
      }
    });

    it("numbers the questions (1) (2) (3) with one list each, and answers each of them under the same number", () => {
      for (const { name, questions, answers } of english) {
        const byQuestion = answers.find((block): block is ListNode => block.type === "list")!;
        expect(byQuestion.markerStyle ?? "decimal", name).toBe("decimal");
        expect(byQuestion.items, name).toHaveLength(questions.length);
        questions.forEach(({ prompt }, index) => {
          const asked = askList(prompt);
          expect(asked.length, name).toBeLessThanOrEqual(1);
          expect(askList(byQuestion.items[index]).map(({ items }) => items.length), name).toEqual(asked.map(({ items }) => items.length));
        });
        // 番号を手で打つと、問いを足したときに続かない。
        for (const list of lists(questions)) {
          for (const { children } of list.items) {
            expect(textOf(children), name).not.toMatch(/^\s*(?:[(（]\d+[)）]|\d+[.．]|[①-⑨]\s*[\p{L}])/u);
          }
        }
      }
    });

    it("keeps the whole reading question in one problem: passage, glossary and questions, with letters for the underlines", () => {
      const { questions } = english.find(({ name }) => name.startsWith("英語長文"))!;
      expect(questions).toHaveLength(1);
      const [{ lead, prompt }] = questions as [ProblemNode];
      expect(textOf(lead)).toBe("次の英文を読み，あとの問いに答えよ。");
      const source = textOf(prompt);
      expect(source).toContain("語注");
      expect(askList(prompt)[0]!.items).toHaveLength(5);
      for (const mark of ["(a)", "(b)", "(c)"]) {
        // 本文の下線と、それを指す小問。
        expect(source.split(mark).length - 1, mark).toBe(2);
      }
    });

    it("stacks the choices of a grammar question as a numbered list", () => {
      const part = listOfficialTemplateMaterials().find(({ name }) => name === "英文法 4択の問題")!;
      const inPart = parseMaterialContent(part.content)!.blocks[0] as ProblemNode;
      const inTemplate = english.find(({ name }) => name.startsWith("英文法"))!.questions.find(({ lead }) => textOf(lead) === textOf(inPart.lead))!;
      for (const { prompt } of [inTemplate, inPart]) {
        const choices = lists(prompt).filter(({ markerStyle }) => markerStyle === "circled");
        expect(choices.map(({ items }) => items.length)).toEqual([4, 4, 4]);
      }
    });

    it("gives each part its own answers, because it is used without the rest of the template", () => {
      const parts = listOfficialTemplateMaterials().filter(({ name }) => /^英(?:語長文|文法|作文) /u.test(name))
        .flatMap(({ name, content }) => parseMaterialContent(content)!.blocks.flatMap((block) => block.type === "problem" ? [{ name, problem: block }] : []));
      expect(parts).toHaveLength(6);
      for (const { name, problem } of parts) {
        expect(problem.solution.length, name).toBeGreaterThan(1);
        expect(problem.pagination, name).toBeUndefined();
      }
    });

    it("answers the 60-80 word essay within its own limit", () => {
      const words = ESSAY_ANSWER.split(/\s+/u).length;
      expect(words).toBeGreaterThanOrEqual(60);
      expect(words).toBeLessThanOrEqual(80);
    });
  });

  it("sets the Kyoto-style question numbers in a face that ships with the app", () => {
    const kyodai = templates.find(({ id }) => id.endsWith("kyodai"))!.document.content;
    const families = kyodai.flatMap((block) => block.type === "problem" ? [block.numbering?.fontFamily ?? ""] : []);
    expect(families).toHaveLength(6);
    // 先頭が OS の書体だと、見る機械ごとに番号の形が変わる。
    expect(families.every((family) => family.startsWith("KaTeX_SansSerif"))).toBe(true);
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
      "京大型 大問",
      "英語長文 本文と設問",
      "英文法 4択の問題",
      "英作文 意見を書く課題",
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
