import { fileURLToPath } from "node:url";
import ts from "typescript-compiler-api";
import { describe, expect, it } from "vitest";
import { BLOCKS_WITH_RUNS, COMMENTS_WITH_RUNS, SHAPES_WITH_RUNS } from "../../../../tests/helpers/inline-fields";
import type { DocumentReference, InlineNode, TextInlineNode } from "../model";
import { inlineNodesReferenceLength } from "./inline-format-operation";
import type { WrittenInlineNode } from "./inline-presentation";
import { listInlineFields, listLostText, listNewText, rewriteContent, rewriteInlineNodeRange } from "./inline-rewrite";

const link = (id: string): DocumentReference => ({ kind: "document", id: `catalog_${id}` });
const text = (value: string, format: Partial<TextInlineNode> = {}): TextInlineNode => ({ type: "text", text: value, ...format });
const write = (value: string, stated: Record<string, unknown> = {}) => ({ type: "text", text: value, ...stated }) as WrittenInlineNode;
const formula = (tex: string, format: Record<string, unknown> = {}) => ({ type: "mathInline", id: `m_${tex}`, tex, display: "inline", ...format }) as InlineNode;
const bold = { marks: ["bold" as const] };
const wavy = { underlineStyle: "wavy" } as const;
const toA = { reference: link("a") };

/** Every `Type.property` that a SigmaDocument can hold runs in, read from the types themselves. */
function listRunPropertiesOfModel(): string[] {
  const file = fileURLToPath(new URL("../model/document.ts", import.meta.url));
  const program = ts.createProgram([file], {
    strict: true, noEmit: true, skipLibCheck: true, types: [],
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file)!;
  const root = checker.getExportsOfModule(checker.getSymbolAtLocation(source)!).find(({ name }) => name === "SigmaDocument")!;
  const found = new Set<string>();
  const seen = new Set<ts.Type>();
  const propertyOf = (type: ts.Type, name: string) => {
    const property = type.getProperty(name);
    return property && checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(property, source));
  };
  const isRun = (type: ts.Type): boolean => {
    if (type.isUnion()) return type.types.some(isRun);
    const kind = propertyOf(type, "type");
    const content = propertyOf(type, "text");
    return Boolean(kind?.isStringLiteral() && kind.value === "text" && content && content.flags & ts.TypeFlags.String);
  };
  const visit = (type: ts.Type): void => {
    if (seen.has(type)) return;
    seen.add(type);
    if (type.isUnionOrIntersection() && type.isUnion()) return type.types.forEach(visit);
    if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return;
    const items = checker.getIndexTypeOfType(type, ts.IndexKind.Number) ?? checker.getIndexTypeOfType(type, ts.IndexKind.String);
    if (items) return visit(items);
    for (const property of type.getProperties()) {
      const held = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(property, source));
      const item = checker.getIndexTypeOfType(held, ts.IndexKind.Number);
      if (item && !(held.flags & ts.TypeFlags.StringLike) && isRun(item)) found.add(`${(type.aliasSymbol ?? type.symbol).name}.${property.name}`);
      visit(held);
    }
  };
  visit(checker.getDeclaredTypeOfSymbol(root));
  return [...found].sort();
}

const EXAMPLES: Record<string, (id: string, nodes: InlineNode[]) => unknown> = { ...BLOCKS_WITH_RUNS, ...SHAPES_WITH_RUNS, ...COMMENTS_WITH_RUNS };

describe("the formatted text of a material", () => {
  // A property added to the model fails here until there is an example of it, and then is checked below and by every
  // random rewrite that goes through the examples.
  it("is looked for in every property of the model that holds runs", () => {
    expect(Object.keys(EXAMPLES).sort()).toEqual(listRunPropertiesOfModel());
  }, 30_000);

  it.each(Object.entries(EXAMPLES))("is found in %s, kept where it stayed, and missed when it goes", (_, make) => {
    const nodes = [text("前の"), text("鉄則", { ...toA, ...bold, letterSpacingPx: 2 }), formula("x"), text("波線", wavy)];
    const before = { within: [make("e", nodes)] };
    const after = (...next: InlineNode[]) => ({ within: [make("e", next)] });
    expect(listInlineFields(before)).toContain(nodes);
    expect(rewriteContent(before, after(text("前の鉄則"), formula("x"), text("波線と、その後")))).toEqual({ content: after(...nodes, text("と、その後")), lost: [] });
    const lost = [{ text: "鉄則", reference: link("a") }, { text: "鉄則", formats: ["bold", "letterSpacingPx"] }, { text: "波線", formats: ["underlineStyle"] }];
    expect(rewriteContent(before, after(text("前の")))).toEqual({ content: after(text("前の")), lost });
    expect(listLostText(before)).toEqual(lost);
    // Without a word of the writer's, what is there is all there is to go by.
    expect(listLostText(before, after(text("前の鉄則"), formula("x"), text("波線")))).toEqual(lost);
    expect(listLostText(before, before)).toEqual([]);
  });
});

describe("listNewText", () => {
  const line = (id: string, ...children: InlineNode[]) => ({ type: "paragraph", id, children });
  const [first, last] = [line("a", text("はじめ")), line("z", text("おわり"))];
  const before = { content: [first, line("b", text("鉄則を使う")), last], metadata: { title: "題名" } };
  const writeContent = (...content: unknown[]) => ({ ...before, content });

  it.each<[string, unknown, string[]]>([
    ["what was typed", writeContent(first, line("b", text("鉄則1を使う")), last), ["1"]],
    ["formulas, and formatted text as one", writeContent(first, line("b", text("鉄則"), text("の", bold), formula("x"), text("を使う")), last), ["の$x$"]],
    ["each new line", writeContent(first, line("b", text("鉄則を使う")), line("c", text("三")), line("d", text("四")), last), ["三", "四"]],
    ["nothing of a line that was divided", writeContent(first, line("b", text("鉄則を")), line("c", text("使う")), last), []],
    ["nothing of an empty line", writeContent(first, line("b", text("鉄則を使う")), line("c", text("")), last), []],
    ["nothing of what went", writeContent(first, line("b", text("使う")), last), []],
    ["nothing when nothing changed", before, []],
    ["all there is in a new part", { ...before, pageLayout: { header: line("h", text("見出し")) } }, ["見出し"]],
  ])("lists %s", (_, after, expected) => {
    expect(listNewText(before, after)).toEqual(expected);
  });
});

describe("rewriteInlineNodeRange", () => {
  const rewrite = (children: InlineNode[], from: number, to: number, ...written: WrittenInlineNode[]) => rewriteInlineNodeRange(children, from, to, written);
  const rewriteAll = (children: InlineNode[], ...written: WrittenInlineNode[]) => rewrite(children, 0, inlineNodesReferenceLength(children), ...written);
  const kept = (children: InlineNode[]) => ({ children, lost: [] });

  it("takes for text that stayed only what is the same from the start and from the end", () => {
    // Each of them has a 「猫」, and only the first one is linked.
    const cats = (format: Partial<TextInlineNode>) => [text("赤"), text("猫", format), text("は速い。青猫は遅い。白猫は強い。")];
    for (const now of ["白猫は強い。青猫は遅い。赤猫は速い。", "青猫は遅い。白猫は強い。", "青猫は遅い。赤猫は速い。白猫は強い。"]) {
      expect(rewriteAll(cats(toA), write(now)), now).toEqual({ children: [text(now)], lost: [{ text: "猫", reference: link("a") }] });
      expect(rewriteAll(cats(bold), write(now)), now).toEqual({ children: [text(now)], lost: [{ text: "猫", formats: ["bold"] }] });
    }
    // The text before and behind the change keeps what it had.
    expect(rewriteAll(cats(toA), write("赤猫は速い。白猫は強い。"))).toEqual(kept([text("赤"), text("猫", toA), text("は速い。白猫は強い。")]));
    expect(rewriteAll(cats(toA), write("三匹の赤猫は速い。青猫は遅い。白猫は強い。")).children).toEqual([text("三匹の赤"), text("猫", toA), text("は速い。青猫は遅い。白猫は強い。")]);
    // A word in the middle, when both ends are rewritten, is not looked for.
    const middle = [text("最初に"), text("最重要", { ...bold, ...toA }), text("の公式を覚える。")];
    expect(rewriteAll(middle, write("まず最重要の定理を使う。")).lost).toEqual([{ text: "最重要", reference: link("a") }, { text: "最重要", formats: ["bold"] }]);
    expect(rewriteAll(middle, write("まず"), write("最重要", { ...bold, ...toA }), write("の定理を使う。"))).toEqual(kept([text("まず"), middle[1]!, text("の定理を使う。")]));
  });

  it("does not decide which of two went when the start and the end meet", () => {
    const children = [text("猫", toA), text("と猫と犬")];
    // 「猫と」 went once. It may have been the linked one, so nothing is kept of what could be either.
    expect(rewriteAll(children, write("猫と犬")).lost).toEqual([{ text: "猫", reference: link("a") }]);
    expect(rewriteAll(children, write("猫", toA), write("と犬"))).toEqual(kept([text("猫", toA), text("と犬")]));
    // A range says which one it is.
    expect(rewrite(children, 2, 4)).toEqual(kept([text("猫", toA), text("と犬")]));
    expect(rewrite(children, 0, 2).lost).toEqual([{ text: "猫", reference: link("a") }]);
    // Where all of it is formatted alike, it does not matter.
    expect(rewriteAll([text("猫と猫と犬", bold)], write("猫と犬"))).toMatchObject({ children: [text("猫と犬", bold)] });
  });

  it("leaves what is around the range, and gives new text what all of the text it replaces had", () => {
    const children = [text("前半", bold), text("変更前", { fontFamily: "serif", fontSize: 14, color: "#123456" }), text("後半", { marks: ["underline"] })];
    expect(rewrite(children, 2, 5, write("新しい文"))).toEqual(kept([children[0]!, text("新しい文", { fontFamily: "serif", fontSize: 14, color: "#123456" }), children[2]!]));
    expect(rewriteAll([text("重要な", bold), text("点は", { color: "#ff0000" })], write("大事なのは"))).toEqual({
      children: [text("大事なの"), text("は", { color: "#ff0000" })], lost: [{ text: "重要な", formats: ["bold"] }, { text: "点", formats: ["color"] }],
    });
    const around = [text("A"), formula("x^2"), text("B")];
    for (const [from, to] of [[2, 3], [3, 3], [0, 2], [4, 7]] as const) {
      expect(() => rewrite(around, from, to, write("x"))).toThrow(expect.objectContaining({ code: "inlineMathPartialRange" }));
    }
    for (const at of [1, 6]) expect(rewrite(around, at, at, write("x")).children).toContainEqual(around[1]);
    expect(rewrite(around, 0, 7).children).toEqual([text("")]);
  });

  it("gives text that is put in what there is on both sides, or in all of the paragraph at its end", () => {
    const children = [text("この"), text("大きな", bold), text("犬", { ...bold, ...wavy })];
    expect(rewrite(children, 3, 3, write("い")).children[1]).toEqual(text("大いきな", bold));
    expect(rewrite(children, 5, 5, write("白い")).children[1]).toEqual(text("大きな白い", bold));
    for (const at of [0, 2, 6]) expect(rewrite(children, at, at, write("と")).children).toContainEqual({ type: "text", text: at === 0 ? "とこの" : at === 2 ? "このと" : "と" });
    expect(rewrite([text("本文", { fontSize: 16 })], 2, 2, write("追記")).children).toEqual([text("本文追記", { fontSize: 16 })]);
  });

  it("takes what a run states, also that a field goes, and keeps the rest", () => {
    const children = [text("旧", { ...bold, fontFamily: "serif", fontSize: 14 })];
    expect(rewriteAll(children, write("新", { fontSize: 18 }))).toEqual(kept([text("新", { ...bold, fontFamily: "serif", fontSize: 18 })]));
    expect(rewriteAll(children, write("新", { marks: [], fontFamily: null }))).toEqual(kept([text("新", { fontSize: 14 })]));
    // Text that stays takes it too.
    expect(rewriteAll(children, write("旧", { marks: [] }), write("い"))).toEqual(kept([text("旧", { fontFamily: "serif", fontSize: 14 }), text("い", { ...bold, fontFamily: "serif", fontSize: 14 })]));
    expect(rewriteAll([text("鉄則", { ...toA, ...bold })], write("鉄則", { reference: null }))).toEqual(kept([text("鉄則", bold)]));
    // The same target without its mark is the reference that was there.
    const marked = [text("これは"), text("鉄則1", { reference: link("a#m1") }), text("を使う")];
    expect(rewriteAll(marked, write("これは"), write("鉄則1", toA), write("を使う"))).toEqual(kept(marked));
  });

  it("stops for a reference between until the writer says what is to be with it", () => {
    const children = [text("これは"), text("鉄則1", toA), text("を使う")];
    const lost = [{ text: "鉄則1", reference: link("a") }];
    expect(rewrite(children, 3, 6).lost).toEqual(lost);
    expect(rewriteAll(children, write("別の文")).lost).toEqual(lost);
    // New text does not lead where the old one did: this may be another rule.
    expect(rewrite(children, 5, 6, write("2"))).toEqual({ children: [text("これは"), text("鉄則", toA), text("2を使う")], lost: [{ text: "1", reference: link("a") }] });
    expect(rewriteAll(children, write("別の文", { reference: null })).lost).toEqual([]);
    expect(rewriteAll(children, write("別の", { reference: null }), write("鉄則2", { reference: link("b") })).lost).toEqual([]);
    expect(rewriteAll(children, write("別の"), write("鉄則2", { reference: link("b") })).lost).toEqual(lost);
    // It is enough to state it again on what is left of its text.
    expect(rewriteAll(children, write("これは"), write("鉄則", toA), write("を使う"))).toEqual({
      children: [children[0]!, text("鉄則", toA), children[2]!], lost: [{ relinked: { from: ["鉄則1"], to: ["鉄則"] } }],
    });
    expect(rewriteAll(children, write("これは鉄則を使う")).lost).toEqual([{ text: "1", reference: link("a") }]);
    // Two that lead to one place are two, also with a formula between them.
    const two = [text("鉄則", toA), formula("x"), text("公式", toA), text("を読む")];
    expect(rewriteAll(two, write("定理", toA), write("を見る")).lost.map(({ text }) => text)).toEqual(["鉄則", "公式"]);
    expect(rewriteAll(two, write("定理", toA), formula("y"), write("原則", toA), write("を見る")).lost).toEqual([{ relinked: { from: ["鉄則", "公式"], to: ["定理", "原則"] } }]);
  });

  it("tells of a reference that is on other text now, so that one that is added hides none that went", () => {
    const children = [text("鉄則", toA), text("を読む。ヒントも見る。")];
    const relinked = (from: string[], to: string[]) => [{ relinked: { from, to } }];
    expect(rewriteAll(children, write("例題を解く。"), write("ヒント", toA), write("を見る。")).lost).toEqual(relinked(["鉄則"], ["ヒント"]));
    expect(rewriteAll(children, write("例題を解く。"), write("ヒント", toA), write("と"), write("答え", toA), write("を見る。")).lost).toEqual(relinked(["鉄則"], ["ヒント", "答え"]));
    // On what is left of its text, or on more of it, too.
    expect(rewriteAll(children, write("鉄", toA), write("を読む。ヒントも見る。")).lost).toEqual(relinked(["鉄則"], ["鉄"]));
    expect(rewriteAll(children, write("鉄板", toA), write("を読む。ヒントも見る。")).lost).toEqual(relinked(["鉄則"], ["鉄板"]));
    // Nothing when the same text has it at another place, or when it is on one more.
    expect(rewriteAll(children, write("まず"), write("鉄則", toA), write("を見る。")).lost).toEqual([]);
    expect(rewriteAll(children, write("まず"), write("鉄則", toA), write("と"), write("ヒント", toA), write("を見る。")).lost).toEqual([]);
    // Without new text in the place of the one that went it is not there to stand for it.
    expect(rewriteAll(children, write("ヒント", toA), write("も見る。")).lost).toEqual([{ text: "鉄則", reference: link("a") }]);
  });

  it("goes on with a reference only inside of its text", () => {
    const children = [text("これは"), text("鉄則1", { reference: link("a#m1"), ...bold }), text("を使う")];
    expect(rewrite(children, 5, 5, write("の")).children[1]).toEqual(text("鉄則の1", { reference: link("a#m1"), ...bold }));
    for (const at of [3, 6]) {
      const { children: now, lost } = rewrite(children, at, at, write("「"));
      expect(now.filter((node) => node.type === "text" && node.reference)).toEqual([children[1]]);
      expect(lost).toEqual([]);
    }
  });

  it("keeps formulas with their ids, and does not cut a character in two", () => {
    const children = [text("固定", bold), formula("x^2", { fontSize: 16 }), text("変更前", { fontSize: 14 }), text("末尾", { marks: ["underline"] })];
    expect(rewriteAll(children, write("固定"), formula("x^2", { id: "m_new" }), write("変更後末尾"))).toEqual(kept([...children.slice(0, 2), text("変更後", { fontSize: 14 }), children[3]!]));
    expect(rewriteAll([text("😀", bold), text("😀")], write("😀", { marks: [] }), write("😁"))).toEqual(kept([text("😀😁")]));
  });
});

describe("rewriteContent", () => {
  const paragraph = (id: string | undefined, ...children: InlineNode[]) => ({ type: "paragraph", ...(id ? { id } : {}), children });

  it("saves every character of the text, and takes none for the end of a paragraph", () => {
    for (const end of ["\u2029", "\u2028", "\n", "\u0000", "\uffff"]) {
      const now = [paragraph("p", text(`前${end}鉄則${end}`)), paragraph("q", text(`${end}後`))];
      expect(rewriteContent([paragraph("p", text("前"), text(`${end}鉄則`, bold)), paragraph("q", text("後"))], now)).toMatchObject({
        content: [{ children: [text("前"), text(`${end}鉄則`, bold), text(end)] }, { children: [text(`${end}後`)] }],
      });
      expect(rewriteContent([paragraph("p", text("別の文", bold))], now).content.flatMap(({ children }) => children).map((node) => node.type === "text" && node.text)).toEqual([`前${end}鉄則${end}`, `${end}後`]);
    }
  });

  it("goes on from one paragraph to the next, so one may be cut in two, or two may become one", () => {
    const whole = [paragraph("a", text("公式", toA), text("を使う。次に"), text("鉄則", wavy), text("を読む。")), paragraph("b", text("答えは3。"))];
    const cut = (...fields: InlineNode[][]) => fields.map((children, index) => paragraph(index === 1 ? "new" : "a", ...children));
    const [first, second] = [[text("公式", toA), text("を使う。")], [text("次に"), text("鉄則", wavy), text("を読む。")]];
    expect(rewriteContent(whole, [...cut([text("公式を使う。")], [text("次に鉄則を読む。")]), whole[1]!])).toEqual({ content: [...cut(first, second), whole[1]], lost: [] });
    expect(rewriteContent([...cut(first, second), whole[1]!], [paragraph("a", text("公式を使う。次に鉄則を読む。")), whole[1]!])).toEqual({ content: whole, lost: [] });
  });

  it("reads each property, and leaves what is not written over as it is written", () => {
    const box = (title: InlineNode[], ...blocks: ReturnType<typeof paragraph>[]) => ({ type: "boxBlock", title, blocks });
    const before = box([text("鉄則", toA)], paragraph("p", text("前の文。"), text("鉄則", wavy)));
    expect(rewriteContent(before, box([text("鉄則")], paragraph("p", text("まったく別の話"))))).toEqual({
      content: box([text("鉄則", toA)], paragraph("p", text("まったく別の話"))), lost: [{ text: "鉄則", formats: ["underlineStyle"] }],
    });
    // Runs that a writer divided stay divided, and a new paragraph is as it is written.
    const runs = [text("前の"), text("文。"), text("鉄則", wavy)];
    expect(rewriteContent(before.blocks, [paragraph("p", ...runs), paragraph("q", text("次の文。"))])).toEqual({ content: [paragraph("p", ...runs), paragraph("q", text("次の文。"))], lost: [] });
  });
});
