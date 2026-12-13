import { describe, expect, it } from "vitest";

import {
  formatInlineNodeRange,
  inlineNodesReferenceLength,
  listDroppedPresentation,
  listInlineReferences,
  rewriteInlineNodeRange,
  type InlineBlock,
  type WrittenInlineNode,
} from "./inline-format-operation";
import type { DocumentReference, InlineNode, TextInlineNode } from "../model";

const link = (id: string): DocumentReference => ({ kind: "document", id: `catalog_${id}` });
const text = (value: string, format: Partial<TextInlineNode> = {}): TextInlineNode => ({ type: "text", text: value, ...format });
const write = (value: string, format: Record<string, unknown> = {}) => ({ type: "text", text: value, ...format }) as WrittenInlineNode;
const formula = (tex: string, format: Record<string, unknown> = {}) => ({ type: "mathInline", id: `m_${tex}`, tex, display: "inline", ...format }) as InlineNode;

// `features/document` はコードで投げる (文言は `shape` 辞書)。
// 文字列で検査すると i18n のたびに壊れるので、コードで固定する。
describe("formatInlineNodeRange", () => {
  it("formats only the selected text while preserving content and unrelated marks", () => {
    const children: InlineNode[] = [
      { type: "text", text: "前半", marks: ["bold"] },
      { type: "text", text: "中央後半" },
    ];

    const result = formatInlineNodeRange(children, 2, 4, {
      fontFamily: 'ui-serif, "Yu Mincho", serif',
      fontSize: 14,
      boxed: { enabled: true, variant: "double", tone: "blue" },
    });

    expect(result.map((child) => child.type === "text" ? child.text : `$${child.tex}$`).join(""))
      .toBe("前半中央後半");
    expect(result).toEqual([
      { type: "text", text: "前半", marks: ["bold"] },
      {
        type: "text",
        text: "中央",
        marks: ["boxed"],
        fontFamily: 'ui-serif, "Yu Mincho", serif',
        fontSize: 14,
        boxedVariant: "double",
        boxedTone: "blue",
      },
      { type: "text", text: "後半" },
    ]);
  });

  it("formats a whole intersected math atom and can clear explicit formatting", () => {
    const children: InlineNode[] = [
      { type: "text", text: "式" },
      {
        type: "mathInline",
        id: "m_1",
        tex: "x^2",
        display: "inline",
        marks: ["underline", "boxed"],
        fontFamily: "serif",
        fontSize: 18,
        boxedVariant: "thick",
      },
    ];

    expect(inlineNodesReferenceLength(children)).toBe(6);
    expect(formatInlineNodeRange(children, 2, 3, {
      fontFamily: null,
      fontSize: null,
      boxed: { enabled: false },
    })).toEqual([
      { type: "text", text: "式" },
      { type: "mathInline", id: "m_1", tex: "x^2", display: "inline", marks: ["underline"] },
    ]);
  });

  it("puts a reference on a part of the text, changes it, and takes it off, and changes nothing else", () => {
    const children: InlineNode[] = [text("ここで"), text("鉄則1を", { marks: ["bold"], color: "#123456" }), text("使う")];
    const linked = formatInlineNodeRange(children, 3, 6, { reference: link("a") });
    expect(linked).toEqual([
      text("ここで"),
      text("鉄則1", { marks: ["bold"], color: "#123456", reference: link("a") }),
      text("を", { marks: ["bold"], color: "#123456" }),
      text("使う"),
    ]);
    expect(formatInlineNodeRange(linked, 4, 6, { reference: link("b") }).slice(1, 3)).toEqual([
      text("鉄", { marks: ["bold"], color: "#123456", reference: link("a") }),
      text("則1", { marks: ["bold"], color: "#123456", reference: link("b") }),
    ]);
    expect(formatInlineNodeRange(linked, 3, 6, { reference: null })).toEqual(children);
    // The reference a shared document marked stays the same one.
    const marked = [text("鉄則1", { reference: link("a#m1") })];
    expect(formatInlineNodeRange(marked, 0, 3, { reference: link("a") })).toEqual(marked);
    expect(formatInlineNodeRange(marked, 0, 3, { fontSize: 14 })).toEqual([text("鉄則1", { reference: link("a#m1"), fontSize: 14 })]);
  });

  it("does not put a reference on a formula, and says so", () => {
    const children = [text("式"), formula("x^2"), text("を")];
    expect(() => formatInlineNodeRange(children, 0, 4, { reference: link("a") })).toThrow(expect.objectContaining({ code: "inlineReferenceMath" }));
    expect(formatInlineNodeRange(children, 0, 1, { reference: link("a") })[0]).toEqual(text("式", { reference: link("a") }));
    expect(formatInlineNodeRange(children, 0, 4, { reference: null })).toEqual(children);
  });

  it("rejects unsafe font values before they reach a renderer", () => {
    expect(() => formatInlineNodeRange([{ type: "text", text: "本文" }], 0, 2, {
      fontFamily: "serif;}html{display:none",
    })).toThrow(expect.objectContaining({ code: "unsafeFontFamily" }));
    // The names the CLI puts ahead of a list in the copy it draws (`cli/print-fonts.ts`) count like any other.
    for (const fontFamily of ["_f999999,".repeat(4) + "Arial,".padEnd(200, "Z"), "_f0_0," + "Arial,".padEnd(200, "Z")]) {
      expect(() => formatInlineNodeRange([{ type: "text", text: "本文" }], 0, 2, { fontFamily }))
        .toThrow(expect.objectContaining({ code: "unsafeFontFamily" }));
    }
  });
});

describe("rewriteInlineNodeRange", () => {
  const rewrite = (children: InlineNode[], from: number, to: number, ...written: WrittenInlineNode[]) => rewriteInlineNodeRange(children, from, to, written);
  const rewriteAll = (children: InlineNode[], ...written: WrittenInlineNode[]) => rewrite(children, 0, inlineNodesReferenceLength(children), ...written);
  const settled = (children: InlineNode[]) => ({ children, undecided: [], lostReferences: [] });

  it("replaces only the requested text and gives it the presentation it had", () => {
    const children = [text("前半", { marks: ["bold"] }), text("変更前", { fontFamily: "serif", fontSize: 14, color: "#123456" }), text("後半", { marks: ["underline"] })];
    expect(rewrite(children, 2, 5, write("変更後の文"))).toEqual(settled([
      children[0], text("変更後の文", { fontFamily: "serif", fontSize: 14, color: "#123456" }), children[2],
    ]));
  });

  it("takes what a run states, also that a field goes, and keeps the rest", () => {
    const children = [text("旧", { marks: ["bold"], fontFamily: "serif", fontSize: 14 })];
    expect(rewriteAll(children, write("新", { fontSize: 18 })).children).toEqual([text("新", { marks: ["bold"], fontFamily: "serif", fontSize: 18 })]);
    expect(rewriteAll(children, write("新", { marks: [], fontFamily: null })).children).toEqual([text("新", { fontSize: 14 })]);
    // Text that stays takes it too.
    expect(rewriteAll(children, write("旧", { marks: [] }), write("い")).children).toEqual([
      text("旧", { fontFamily: "serif", fontSize: 14 }), text("い", { marks: ["bold"], fontFamily: "serif", fontSize: 14 }),
    ]);
  });

  it("inserts and deletes without rebuilding the nodes around", () => {
    const children = [text("本文", { fontSize: 16 })];
    expect(rewrite(children, 1, 1, write("追記")).children).toEqual([text("本追記文", { fontSize: 16 })]);
    expect(rewrite(children, 0, 2).children).toEqual([text("")]);
    const around = [text("A"), formula("x^2"), text("B")];
    for (const [from, to] of [[2, 3], [3, 3], [0, 2], [4, 7]] as const) {
      expect(() => rewrite(around, from, to, write("x"))).toThrow(expect.objectContaining({ code: "inlineMathPartialRange" }));
    }
    for (const at of [1, 6]) expect(rewrite(around, at, at, write("x")).children).toContainEqual(around[1]);
  });

  it("gives text added to the rewritten text its presentation, not that of the text beside it", () => {
    const children = [text("この"), text("用語", { marks: ["bold"], reference: link("a#m1") }), text("の", { letterSpacingPx: 2 }), formula("x", { marks: ["boxed"] })];
    expect(rewrite(children, 2, 4, write("用語集"))).toEqual(settled([children[0], text("用語集", { marks: ["bold"], reference: link("a#m1") }), children[2], children[3]]));
    expect(rewrite(children, 2, 4, write("新用語")).children[1]).toEqual(text("新用語", { marks: ["bold"], reference: link("a#m1") }));
    expect(rewrite(children, 0, 2, write("この新しい")).children[0]).toEqual(text("この新しい"));
    expect(rewrite(children, 4, 5, write("のとき")).children[2]).toEqual(text("のとき", { letterSpacingPx: 2 }));
    // Of a whole paragraph, only the reference's own text is it.
    expect(rewriteAll(children.slice(0, 2), write("この用語です")).children).toEqual([children[0], children[1], text("です", { marks: ["bold"] })]);
  });

  it("writes only what a whole new text changes, with the formulas and the formatting around it as they were", () => {
    const children = [text("固定", { marks: ["bold"] }), formula("x^2", { fontSize: 16 }), text("変更前", { fontSize: 14 }), text("末尾", { marks: ["underline"] })];
    const written: WrittenInlineNode[] = [write("固定"), formula("x^2", { id: "m_new" }), write("変更後末尾")];
    expect(rewriteAll(children, ...written).children).toEqual([children[0], children[1], text("変更後", { fontSize: 14 }), children[3]]);
    expect(rewriteAll(children, write("固定"), formula("x^2", { id: "m_new" }), write("変更前末尾")).children).toEqual(children);
  });

  it("keeps a reference through an edit of its text, with its mark, and does not spread it to the text beside it", () => {
    const children = [text("これは"), text("鉄則1", { reference: link("a#m1"), marks: ["bold"] }), text("を使う")];
    expect(rewrite(children, 3, 6, write("鉄則その1"))).toEqual(settled([children[0], text("鉄則その1", { reference: link("a#m1"), marks: ["bold"] }), children[2]]));
    expect(rewrite(children, 5, 5, write("の")).children[1]).toEqual(text("鉄則の1", { reference: link("a#m1"), marks: ["bold"] }));
    for (const at of [3, 6]) {
      expect(listInlineReferences(rewrite(children, at, at, write("「")).children)).toEqual([{ target: "document:catalog_a", text: "鉄則1" }]);
    }
    // So does a run that names the same target without the mark, and text written anew on one side of it.
    expect(rewriteAll(children, write("それは鉄則1を使う"))).toEqual(settled([text("それは"), children[1], children[2]]));
    expect(rewriteAll(children, write("これは"), write("鉄則1", { reference: link("a") }), write("を使う"))).toEqual(settled(children));
  });

  it("names the references an edit takes with it, unless the writer says so", () => {
    const children = [text("これは"), text("鉄則1", { reference: link("a") }), text("を使う")];
    expect(rewrite(children, 2, 7, write("、")).lostReferences).toEqual(["鉄則1"]);
    expect(rewrite(children, 3, 6).lostReferences).toEqual(["鉄則1"]);
    expect(rewriteAll(children, write("別の文")).lostReferences).toEqual(["鉄則1"]);
    expect(rewriteAll(children, write("別の文", { reference: null })).lostReferences).toEqual([]);
    // Another target in its place is the writer's word too, and one that only moved is not lost.
    expect(rewriteAll(children, write("別の"), write("鉄則2", { reference: link("b") })).lostReferences).toEqual([]);
    expect(rewriteAll(children, write("鉄則1", { reference: link("a") }), write("が要る", { reference: null })).lostReferences).toEqual([]);
  });

  it("does not decide which of the new text has what the replaced text had in a part", () => {
    const children = [text("重要な", { marks: ["bold"] }), text("点は", { color: "#ff0000" }), text("ここ")];
    expect(rewriteAll(children, write("大事なのはそこ")).undecided).toEqual([{ text: "大事なのはそ", fields: ["color", "marks"] }]);
    expect(rewriteAll(children, write("大事なのは", { marks: ["bold"], color: null }), write("そこ", { color: null }))).toEqual(settled([
      text("大事なのは", { marks: ["bold"] }), text("そこ"),
    ]));
    const linked = [text("鉄則1", { reference: link("a") }), text("による")];
    expect(rewriteAll(linked, write("鉄則一による")).undecided).toEqual([]);
    expect(rewriteAll(linked, write("鉄則一に従う")).undecided).toEqual([{ text: "一に従う", fields: ["reference"] }]);
    expect(rewriteAll(linked, write("法則に従う")).undecided).toEqual([{ text: "法則に従う", fields: ["reference"] }]);
  });

  it("keeps the text in the middle when both ends are rewritten", () => {
    const children = [text("前へ"), text("最重要", { underlineStyle: "wavy", letterSpacingPx: 2 }), text("で終わり")];
    expect(rewriteAll(children, write("まず最重要を復習"))).toEqual(settled([text("まず"), children[1], text("を復習")]));
    const formulas = [text("式"), formula("x", { marks: ["boxed"] }), text("と", { marks: ["bold"] }), formula("y"), text("の値")];
    expect(rewriteAll(formulas, write("ここで"), formula("x", { id: "m_1" }), write("と"), formula("y", { id: "m_2" }), write("をみる")))
      .toEqual(settled([text("ここで"), ...formulas.slice(1, 4), text("をみる")]));
  });

  it("tells a repeated word apart by the words around it, and leaves it to the writer where they do not", () => {
    const cat = { reference: link("a"), letterSpacingPx: 2 };
    const children = [text("猫", cat), text("は速い。猫は白い。")];
    const deleted = rewriteAll(children, write("猫は白い。"));
    expect(deleted.lostReferences.length + deleted.undecided.length).toBeGreaterThan(0);
    expect(rewriteAll([text("猫", { letterSpacingPx: 2 }), children[1]!], write("猫は白い。")).undecided).toEqual([{ text: "猫", fields: ["letterSpacingPx"] }]);
    // The same words more than once, but only one place they can be from.
    const apart = [text("猫", { letterSpacingPx: 2 }), text("は速い。あの猫は白い。")];
    expect(rewriteAll(apart, write("あの猫は白い。"))).toEqual(settled([text("あの猫は白い。")]));
    expect(rewriteAll(apart, write("猫は速い。"))).toEqual(settled([text("猫", { letterSpacingPx: 2 }), text("は速い。")]));
    // A range says which one it is.
    expect(rewrite(children, 1, 7)).toEqual(settled([text("猫", cat), text("白い。")]));
    expect(rewriteAll([text("猫", { letterSpacingPx: 2 }), children[1]!], write("猫", { letterSpacingPx: null }), write("は白い。"))).toEqual(settled([text("猫は白い。")]));
    // Where all of it is presented alike, it does not matter which one stayed.
    expect(rewriteAll([text("猫は速い。猫は白い。", { marks: ["bold"] })], write("猫は白い。"))).toEqual(settled([text("猫は白い。", { marks: ["bold"] })]));
  });

  it("reads a particle or a full stop with the word it follows", () => {
    const bold = { marks: ["bold" as const] };
    const children = [text("犬は白いです。"), text("猫は速いです。", bold), text("鳥は青いです。")];
    expect(rewriteAll(children, write("犬は白いです。鳥は青いです。"))).toEqual(settled([text("犬は白いです。鳥は青いです。")]));
    expect(rewriteAll(children, write("猫は速いです。鳥は青いです。"))).toEqual(settled(children.slice(1)));
    expect(rewriteAll(children, write("犬は白いです。猫は速いです。"))).toEqual(settled(children.slice(0, 2)));
    expect(rewriteAll(children, write("犬は白いです。猫は速いです。魚は赤いです。鳥は青いです。")).children).toEqual([...children.slice(0, 2), text("魚は赤いです。鳥は青いです。")]);
    const start = [text("これ", bold), text("は速い。これは白い。")];
    expect(rewriteAll(start, write("これは白い。")).undecided).toEqual([{ text: "これ", fields: ["marks"] }]);
    expect(rewriteAll([text("たぶん", bold), text("猫は白い")], write("猫はたぶん白い")).undecided).toEqual([{ text: "猫は", fields: ["marks"] }]);
    expect(rewriteAll([text("たぶん", bold), text("猫は白い")], write("猫は白い、たぶん")).undecided).toEqual([{ text: "たぶん", fields: ["marks"] }]);
  });

  it("does not give a word that moved the presentation of its new place", () => {
    const children = [text("大きな犬", { marks: ["bold"] }), text("と猫")];
    expect(rewriteAll(children, write("猫と大きな犬")).undecided).toEqual([{ text: "猫", fields: ["marks"] }]);
    expect(rewriteAll(children, write("猫と", { marks: [] }), write("大きな犬"))).toEqual(settled([text("猫と"), children[0]]));
  });

  it("takes a run's word only for the text in whose place it stands", () => {
    const children = [text("鉄則", { reference: link("a") }), text("を参照")];
    const beside = [formula("x"), write("を検討", { reference: null }), write("する")];
    expect(rewriteAll(children, ...beside).lostReferences).toEqual(["鉄則"]);
    expect(rewriteAll(children, formula("x", { reference: null }), write("による", { reference: null }))).toEqual(settled([formula("x"), text("による")]));
    const lines = [text("波線", { underlineStyle: "wavy" }), text("点線", { underlineStyle: "dotted" })];
    expect(rewriteAll(lines, write("新しい", { underlineStyle: "wavy" }), write("文")).undecided).toEqual([{ text: "文", fields: ["underlineStyle"] }]);
    expect(rewriteAll(lines, write("新しい", { underlineStyle: "wavy" }), write("文", { underlineStyle: "dotted" }), write("章")))
      .toEqual(settled([text("新しい", { underlineStyle: "wavy" }), text("文", { underlineStyle: "dotted" }), text("章")]));
  });

  it("reads a long paragraph around what changed, and decides nothing where too much of it did", () => {
    const long = (name: string) => Array.from({ length: 900 }, (_, index) => `${name}${index}を読む。`).join("");
    const words = long("第");
    const children = [text(words.slice(0, 4000), { marks: ["bold"] }), text(words.slice(4000))];
    const at = words.indexOf("第300を");
    expect(rewriteAll(children, write(`${words.slice(0, at)}別の話。${words.slice(at)}`)))
      .toEqual(settled([text(`${words.slice(0, at)}別の話。${words.slice(at, 4000)}`, { marks: ["bold"] }), children[1]!]));
    expect(rewriteAll(children, write(long("章"))).undecided).not.toEqual([]);
    expect(rewriteAll([text(words, { marks: ["bold"] })], write(long("章")))).toEqual(settled([text(long("章"), { marks: ["bold"] })]));
  });

  it("does not take a part of a word written with letters for a word that stayed", () => {
    const children = [text("theorem", { marks: ["bold"] }), text(" applies")];
    expect(rewriteAll(children, write("in general")).undecided).toEqual([{ text: "in general", fields: ["marks"] }]);
    expect(rewriteAll(children, write("this theorem holds"))).toEqual(settled([text("this theorem", { marks: ["bold"] }), text(" holds")]));
  });
});

describe("listDroppedPresentation", () => {
  const block = (id: string | undefined, ...children: InlineNode[]): InlineBlock => ({ id, children });
  const formattingOf = (before: InlineBlock[], after: InlineBlock[]) => listDroppedPresentation(before, after).formatting;
  const wavy = { underlineStyle: "wavy" } as const;

  it("names the kept text that lost formatting, not what got another value or went with its text", () => {
    const before = block("p", text("前の", { marks: ["bold", "italic"], fontSize: 14 }), text("文"), text("と後", { color: "#123456" }));
    expect(formattingOf([before], [before])).toEqual([]);
    expect(formattingOf([before], [block("p", text("前の", { marks: ["bold"], fontSize: 18 }), text("章と後", { color: "#654321" }))]))
      .toEqual([{ text: "前の", fields: ["marks"] }]);
    expect(formattingOf([before], [block("p", text("まったく別"))])).toEqual([]);
    expect(formattingOf([before], [])).toEqual([]);
  });

  it("finds the words that stayed in the middle, with and without an id, and in another place", () => {
    const before = block("p", text("前へ"), text("最重要", wavy), text("で終わり"));
    const lost = [{ text: "最重要", fields: ["underlineStyle"] }];
    for (const id of ["p", undefined]) {
      expect(formattingOf([before], [block(id, text("まず最重要を復習"))])).toEqual(lost);
      expect(formattingOf([before], [block(id, text("まず")), block(undefined, text("次の話")), block(undefined, text("最重要"))])).toEqual(lost);
      expect(formattingOf([before], [block(id, text("まず"), text("最重要", wavy), text("を復習"))])).toEqual([]);
      expect(formattingOf([before], [block(id, text("短い話で終わり"))])).toEqual([]);
    }
  });

  it("tells words that stayed from characters that happen to be in both", () => {
    const before = [block(undefined, text("大きな猫の方針", wavy), text("を、次の節で"), text("グラフ", wavy), text("から確かめる。"))];
    for (const coincidence of ["方程式を解くには、", "重い値の表を作る。"]) expect(formattingOf(before, [block(undefined, text(coincidence))])).toEqual([]);
    for (const word of ["猫", "方針", "グラフ"]) {
      expect(formattingOf(before, [block(undefined, text(`この本には${word}が出てくる。`))])).toEqual([{ text: word, fields: ["underlineStyle"] }]);
    }
  });

  it("reads each block with the one it was written as", () => {
    const before = [block(undefined, text("鉄則", wavy)), block(undefined, text("鉄則を使う。")), block(undefined, text("答えは3。"))];
    expect(formattingOf(before, [before[1]!, before[2]!])).toEqual([]);
    expect(formattingOf(before, [before[1]!, before[0]!, before[2]!])).toEqual([]);
    expect(formattingOf(before, [block(undefined, text("鉄則")), before[1]!])).toEqual([{ text: "鉄則", fields: ["underlineStyle"] }]);
    // Which of two that read the same stayed is not known.
    const cats = [block("p", text("猫", wavy), text("は速い。猫は白い。"))];
    expect(formattingOf(cats, [block("p", text("猫は白い。"))])).toEqual([{ text: "猫", fields: ["underlineStyle"] }]);
    expect(formattingOf(cats, [block("p", text("猫", wavy), text("は速い。猫は白い。猫は丸い。"))])).toEqual([]);
  });

  it("names the references that are fewer than before", () => {
    const before = [block("p", text("鉄則1", { reference: link("a#m1") }), text("と"), text("鉄則2", { reference: link("b") }))];
    expect(listDroppedPresentation(before, [block("q", text("法則", { reference: link("a") }))])).toEqual({ references: ["鉄則2"], formatting: [] });
  });
});
