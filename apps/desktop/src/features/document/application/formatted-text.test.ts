import { fileURLToPath } from "node:url";
import ts from "typescript-compiler-api";
import { describe, expect, it } from "vitest";
import { BLOCKS_WITH_RUNS, COMMENTS_WITH_RUNS, SHAPES_WITH_RUNS } from "../../../../tests/helpers/inline-fields";
import type { DocumentReference, InlineNode, TextInlineNode } from "../model";
import { listDroppedByRewrite, listInlineFields } from "./formatted-text";

const link = (id: string): DocumentReference => ({ kind: "document", id: `catalog_${id}` });
const text = (value: string, format: Partial<TextInlineNode> = {}): TextInlineNode => ({ type: "text", text: value, ...format });
const formula = (tex: string, id = `m_${tex}`): InlineNode => ({ type: "mathInline", id, tex, display: "inline" });
const wavy = { underlineStyle: "wavy" } as const;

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
    expect(listDroppedByRewrite(before, after(...nodes))).toEqual([]);
    const dropped = [{ text: "鉄則", fields: ["letterSpacingPx", "marks", "reference"] }, { text: "波線", fields: ["underlineStyle"] }];
    expect(listDroppedByRewrite(before, after(text("前の鉄則"), formula("x"), text("波線")))).toEqual(dropped);
    expect(listDroppedByRewrite(before, after(text("前の")))).toEqual(dropped);
    expect(listDroppedByRewrite(before, { within: [] })).toEqual(dropped);
    expect(listDroppedByRewrite(before, after(text("新しい前の"), ...nodes.slice(1), text("と、その後")))).toEqual([]);
  });
});

describe("listDroppedByRewrite", () => {
  const paragraph = (id: string | undefined, ...children: InlineNode[]) => ({ type: "paragraph", ...(id ? { id } : {}), children });
  const droppedOf = (before: InlineNode[], after: InlineNode[]) => listDroppedByRewrite(paragraph("p", ...before), paragraph("p", ...after)).map((dropped) => dropped.text);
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
    expect(droppedOf([text("式 ", wavy), { ...formula("x"), ...wavy } as InlineNode, text(" の値", wavy)], [text("式 ", wavy), { ...formula("x"), ...wavy } as InlineNode])).toEqual([]);
  });

  it("goes by what stands where the formatted text stood", () => {
    const before = [text("前の", { marks: ["bold", "italic"], fontSize: 14 }), text("文"), text("と後", { color: "#123456" })];
    // Another value is the writer's word, a mark that is not there is not.
    expect(droppedOf(before, [text("前の", { marks: ["bold"], fontSize: 18 }), text("章"), text("と後", { color: "#654321" })])).toEqual(["前の"]);
    expect(listDroppedByRewrite(before[0] && paragraph("p", before[0]), paragraph("p", text("前の", { marks: ["bold"], fontSize: 14 })))).toEqual([{ text: "前の", fields: ["marks"] }]);
    // A part of it may go, and new text in its place has what it had.
    expect(droppedOf([text("大事な鉄則", wavy), text("を使う")], [text("鉄則", wavy), text("を使う")])).toEqual([]);
    expect(droppedOf([text("この"), text("鉄測", wavy), text("を使う")], [text("この"), text("鉄則", wavy), text("を使う")])).toEqual([]);
    expect(droppedOf([text("この"), text("鉄測", wavy), text("を使う")], [text("この鉄則を使う")])).toEqual(["鉄測"]);
    // Text without formatting may be written as one likes.
    expect(droppedOf([text("この"), text("鉄則", wavy), text("を使う")], [text("どの章でも、この"), text("鉄則", wavy), text("で解く")])).toEqual([]);
    expect(droppedOf([text("書式のない文。")], [text("まったく別の文。")])).toEqual([]);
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
    const before = of(text("鉄則", wavy), "鉄則を使う。", "答えは3。");
    const names = (after: unknown) => listDroppedByRewrite(before, after).map((dropped) => dropped.text);
    expect(names(before)).toEqual([]);
    expect(names(of(text("鉄則", wavy), "鉄則と定理を使う。", "答えは5。", "検算もする。"))).toEqual([]);
    expect(names(of("鉄則を使う。", "答えは3。"))).toEqual(["鉄則"]);
    expect(names(of("鉄則", "鉄則を使う。", "答えは3。"))).toEqual(["鉄則"]);
    // With ids they are the same paragraphs wherever they went.
    const named = [paragraph("a", text("鉄則", wavy)), paragraph("b", text("鉄則")), paragraph("c", text("公式", wavy))];
    expect(listDroppedByRewrite(named, [named[2], named[1], named[0]])).toEqual([]);
    expect(listDroppedByRewrite(named, [named[1], named[2]])).toEqual([{ text: "鉄則", fields: ["underlineStyle"] }]);
    expect(listDroppedByRewrite(named, [paragraph("a", text("鉄則")), paragraph("b", text("鉄則", wavy)), named[2]])).toEqual([{ text: "鉄則", fields: ["underlineStyle"] }]);
  });

  it("goes on in the paragraph beside, when one is cut in two or two become one", () => {
    const named = (after: unknown, before: unknown) => listDroppedByRewrite(before, after).map((dropped) => dropped.text);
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
