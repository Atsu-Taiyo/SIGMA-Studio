import { fileURLToPath } from "node:url";
import ts from "typescript-compiler-api";
import { describe, expect, it } from "vitest";
import { BLOCKS_WITH_RUNS, COMMENTS_WITH_RUNS, SHAPES_WITH_RUNS } from "../../../../tests/helpers/inline-fields";
import type { DocumentReference, InlineNode, TextInlineNode } from "../model";
import { findLossOfRewrite, listInlineFields } from "./formatted-text";

const link = (id: string): DocumentReference => ({ kind: "document", id: `catalog_${id}` });
const text = (value: string, format: Partial<TextInlineNode> = {}): TextInlineNode => ({ type: "text", text: value, ...format });
const formula = (tex: string, id = `m_${tex}`): InlineNode => ({ type: "mathInline", id, tex, display: "inline" });
const wavy = { underlineStyle: "wavy" } as const;
const NOTHING = { dropped: [], gone: [] };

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

  it.each(Object.entries(EXAMPLES))("is found in %s, and missed when it goes", (_, make) => {
    const nodes = [text("前の"), text("鉄則", { reference: link("a"), marks: ["bold"], letterSpacingPx: 2 }), formula("x"), text("波線", wavy)];
    const before = { within: [make("e", nodes)] };
    const after = (...next: InlineNode[]) => ({ within: [make("e", next)] });
    expect(listInlineFields(before).map((field) => field.nodes)).toContain(nodes);
    expect(findLossOfRewrite(before, after(...nodes))).toEqual(NOTHING);
    expect(findLossOfRewrite(before, after(text("新しい前の"), ...nodes.slice(1), text("と、その後")))).toEqual(NOTHING);
    // Formatting that comes off text that is still there is for the writer to say; off text that went, it is told.
    expect(findLossOfRewrite(before, after(text("前の鉄則"), formula("x"), text("波線")))).toEqual({
      dropped: [{ text: "鉄則", fields: ["letterSpacingPx", "marks bold", "reference"] }, { text: "波線", fields: ["underlineStyle"] }], gone: [],
    });
    const went = {
      dropped: [{ text: "鉄則", fields: ["reference"] }],
      gone: [{ text: "鉄則", fields: ["letterSpacingPx", "marks bold"] }, { text: "波線", fields: ["underlineStyle"] }],
    };
    expect(findLossOfRewrite(before, after(text("前の")))).toEqual(went);
    expect(findLossOfRewrite(before, { within: [] })).toEqual(went);
  });
});

describe("findLossOfRewrite", () => {
  const paragraph = (id: string | undefined, ...children: InlineNode[]) => ({ type: "paragraph", ...(id ? { id } : {}), children });
  const lossOf = (before: InlineNode[], after: InlineNode[], mayReformat?: boolean) => findLossOfRewrite(paragraph("p", ...before), paragraph("p", ...after), mayReformat);
  const droppedOf = (before: InlineNode[], after: InlineNode[]) => lossOf(before, after).dropped.map(({ text }) => text);
  const goneOf = (before: InlineNode[], after: InlineNode[]) => lossOf(before, after).gone.map(({ text }) => text);
  const toA = { reference: link("a") };

  it("goes by the place of a reference, however many lead to the same material", () => {
    const before = [text("鉄則", toA), text("を読む。ヒントも見る。")];
    // Another word is linked now, and the one that was is not, or is gone.
    expect(droppedOf(before, [text("鉄則を読む。"), text("ヒント", toA), text("も見る。")])).toEqual(["鉄則"]);
    expect(droppedOf(before, [text("ヒント", toA), text("も見る。")])).toEqual(["鉄則"]);
    // Both are.
    expect(droppedOf(before, [before[0]!, text("を読む。"), text("ヒント", toA), text("も見る。")])).toEqual([]);
    const two = [text("鉄則", toA), text("とヒントと"), text("公式", toA)];
    expect(droppedOf(two, [text("鉄則と"), text("ヒント", toA), text("と"), text("公式", toA)])).toEqual(["鉄則"]);
    expect(droppedOf(two, [text("鉄則", toA), text("とヒント")])).toEqual(["公式"]);
  });

  it("takes the references on the two sides of a formula for two", () => {
    const before = [text("鉄則 ", { reference: link("a#m1") }), formula("x^2"), text(" ヒント", { reference: link("a#m2") })];
    expect(droppedOf(before, [formula("x^2"), before[2]!])).toEqual(["鉄則 "]);
    expect(droppedOf(before, before.slice(0, 2))).toEqual([" ヒント"]);
    expect(droppedOf(before, [text("鉄則 ", toA), before[1]!, text(" 方針", toA)])).toEqual([]);
    // What a formula can have goes on over it.
    expect(lossOf([text("式 ", wavy), { ...formula("x"), ...wavy } as InlineNode, text(" の値", wavy)], [text("式 ", wavy), { ...formula("x"), ...wavy } as InlineNode])).toEqual(NOTHING);
  });

  it("goes by what stands where the formatted text stood", () => {
    const before = [text("最初の", { marks: ["bold", "italic"], fontSize: 14 }), text("文"), text("と最後", { color: "#123456" })];
    // Another value is the writer's word, a mark that is not there is not.
    expect(lossOf(before, [text("最初の", { marks: ["bold"], fontSize: 18 }), text("章"), text("と最後", { color: "#654321" })])).toEqual({ dropped: [{ text: "最初の", fields: ["marks italic"] }], gone: [] });
    // A part of it may go, and new text in its place has what it had.
    expect(lossOf([text("大事な鉄則", wavy), text("を使う")], [text("鉄則", wavy), text("を使う")])).toEqual(NOTHING);
    expect(lossOf([text("この"), text("鉄測", wavy), text("を使う")], [text("この"), text("鉄則", wavy), text("を使う")])).toEqual(NOTHING);
    expect(lossOf([text("この"), text("鉄測", { ...wavy, ...toA }), text("を使う")], [text("この鉄則を使う")])).toEqual({
      dropped: [{ text: "鉄測", fields: ["reference"] }], gone: [{ text: "鉄測", fields: ["underlineStyle"] }],
    });
    // Text without formatting may be written as one likes.
    expect(lossOf([text("この"), text("鉄則", wavy), text("を使う")], [text("どの章でも、この"), text("鉄則", wavy), text("で解く")])).toEqual(NOTHING);
    expect(lossOf([text("書式のない文。")], [text("まったく別の文。")])).toEqual(NOTHING);
  });

  it("lets formatting go with its text, and tells of it, but stops for what is still there", () => {
    const bold = { marks: ["bold" as const] };
    const before = [text("最初に"), text("最重要", { ...bold, ...wavy }), text("の公式を覚える。次に例題を解く。")];
    const all = [{ text: "最重要", fields: ["marks bold", "underlineStyle"] }];
    // The sentence goes, is made shorter, has another word there, or is written anew.
    for (const now of ["次に例題を解く。", "最初に公式を覚える。次に例題を解く。", "最初に基本の公式を覚える。次に例題を解く。", "問題文をよく読み、図を描いてみよう。"]) {
      expect(lossOf(before, [text(now)]), now).toEqual({ dropped: [], gone: all });
      expect(lossOf(before, [text(now)], true), now).toEqual({ dropped: [], gone: all });
    }
    // The word is still there. A paragraph that was written anew need not say again how it was formatted.
    for (const now of ["最初に最重要の公式を覚える。", "まず最重要の公式を覚える。次に例題を解く。", "公式を覚える。次に例題を解く。どちらも最重要。"]) {
      expect(lossOf(before, [text(now)]), now).toEqual({ dropped: all, gone: [] });
      expect(lossOf(before, [text(now)], true), now).toEqual({ dropped: [], gone: all });
    }
    // The text is what it was: that takes formatting off, and nothing else.
    const same = [text("最初に"), text("最重要", wavy), before[2]!];
    for (const mayReformat of [false, true]) expect(lossOf(before, same, mayReformat)).toEqual({ dropped: [{ text: "最重要", fields: ["marks bold"] }], gone: [] });
    // Nor does a reference go without a word, wherever its text is.
    const linked = [before[0]!, text("最重要", { ...bold, ...toA }), before[2]!];
    for (const now of ["次に例題を解く。", "最初に公式を覚える。次に例題を解く。", "最初に最重要の公式を覚える。"]) {
      for (const mayReformat of [false, true]) expect(lossOf(linked, [text(now)], mayReformat).dropped.flatMap(({ fields }) => fields), now).toContain("reference");
    }
  });

  it("finds a word that moved with what it had", () => {
    const rest = text("を復習する。次に例題を解く。");
    for (const format of [wavy, toA]) {
      for (const word of ["重要な点", "点", "こちら"]) expect(lossOf([text(word, format), rest], [text("次に例題を解く。良いのは"), text(word, format), text("。")]), word).toEqual(NOTHING);
      // What was there before is not what moved, and of two that read alike one stayed.
      expect(goneOf([text("点", wavy), rest], [text("次に例題を解く。良いのは"), text("例", wavy), text("。")])).toEqual(["点"]);
    }
    expect(droppedOf([text("点", toA), text("を復習する。次に"), text("点", toA), text("を読む。")], [text("次に"), text("点", toA), text("を読む。")])).toEqual(["点"]);
  });

  it("does not take what is left beside it, or came from elsewhere, for the text that went", () => {
    const between = [text("鉄則 ", { reference: link("a#m1") }), formula("x^2"), text(" ヒント", { reference: link("a#m2") })];
    // The space, or the particle, behind a word is not the word.
    expect(droppedOf(between, [text(" ", toA), between[1]!, between[2]!])).toEqual(["鉄則 "]);
    expect(droppedOf([text("鉄則を", toA), text("使う。")], [text("を", toA), text("使う。")])).toEqual(["鉄則を"]);
    expect(droppedOf([text("鉄則を", toA), text("使う。")], [text("これを", toA), text("使う。")])).toEqual([]);
    // One text in place of two is in place of one of them.
    expect(droppedOf(between, [text("公式", toA)])).toEqual([" ヒント"]);
    // The word is in the text without it, so the reference of what stands in its place now is another.
    expect(droppedOf([text("詳しくは"), text("鉄則", toA), text("を読む。")], [text("鉄則の話。詳しくは"), text("公式", toA), text("を読む。")])).toEqual(["鉄則"]);
    // A word that stood elsewhere is linked as well, and moved to where the other one was.
    expect(droppedOf([text("定理。"), text("犬を読む。"), text("猫", toA)], [text("犬を読む。"), text("定理", toA)])).toEqual(["猫"]);
  });

  it("reads each field with the one that was written in its place", () => {
    const of = (...fields: (InlineNode | string)[]) => fields.map((field) => paragraph(undefined, typeof field === "string" ? text(field) : field));
    const both = { ...wavy, ...toA };
    const before = of(text("鉄則", both), "鉄則を使う。", "答えは3。");
    expect(findLossOfRewrite(before, before)).toEqual(NOTHING);
    expect(findLossOfRewrite(before, of(text("鉄則", both), "鉄則と定理を使う。", "答えは5。", "検算もする。"))).toEqual(NOTHING);
    expect(findLossOfRewrite(before, of("鉄則を使う。", "答えは3。"))).toEqual({ dropped: [{ text: "鉄則", fields: ["reference"] }], gone: [{ text: "鉄則", fields: ["underlineStyle"] }] });
    expect(findLossOfRewrite(before, of("鉄則", "鉄則を使う。", "答えは3。"))).toEqual({ dropped: [{ text: "鉄則", fields: ["reference", "underlineStyle"] }], gone: [] });
    // With ids they are the same paragraphs wherever they went.
    const named = [paragraph("a", text("鉄則", wavy)), paragraph("b", text("鉄則")), paragraph("c", text("公式", wavy))];
    const loss = [{ text: "鉄則", fields: ["underlineStyle"] }];
    expect(findLossOfRewrite(named, [named[2], named[1], named[0]])).toEqual(NOTHING);
    expect(findLossOfRewrite(named, [named[1], named[2]])).toEqual({ dropped: [], gone: loss });
    expect(findLossOfRewrite(named, [paragraph("a", text("鉄則")), paragraph("b", text("鉄則", wavy)), named[2]])).toEqual({ dropped: loss, gone: [] });
  });

  it("goes on in the paragraph beside, when one is cut in two or two become one", () => {
    const named = (after: unknown, before: unknown) => {
      const { dropped, gone } = findLossOfRewrite(before, after);
      expect(gone).toEqual([]);
      return dropped.map(({ text }) => text);
    };
    const whole = [paragraph("a", text("公式", toA), text("を使う。次に"), text("鉄則", wavy), text("を読む。")), paragraph("b", text("答えは3。"))];
    const [first, second] = [[text("公式", toA), text("を使う。")], [text("次に"), text("鉄則", wavy), text("を読む。")]];
    for (const ids of [["a", "new"], ["new", "a"], ["new", "other"]]) {
      const cut = [paragraph(ids[0], ...first), paragraph(ids[1], ...second), whole[1]];
      expect(named(cut, whole)).toEqual([]);
      expect(named(whole, cut)).toEqual([]);
      expect(named([paragraph(ids[0], text("公式を使う。")), ...cut.slice(1)], whole)).toEqual(["公式"]);
      expect(named([cut[0], paragraph(ids[1], text("次に鉄則を読む。")), whole[1]], whole)).toEqual(["鉄則"]);
    }
    // The same word in the paragraph beside is another one.
    const word = paragraph("a", text("鉄則", toA));
    expect(named([paragraph("a", text("鉄則")), paragraph("new", text("鉄則", toA))], [word])).toEqual(["鉄則"]);
    expect(named([paragraph("b", text("鉄則", toA), text("を読む。"))], [word, paragraph("b", text("鉄則", toA), text("を読む。"))])).toEqual(["鉄則"]);
  });
});
