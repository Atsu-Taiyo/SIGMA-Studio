import { describe, expect, it } from "vitest";

import {
  compareInlinePresentation,
  formatInlineNodeRange,
  inlineNodesReferenceLength,
  listInlineReferences,
  rewriteInlineNodeRange,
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
    expect(() => rewrite([text("式"), formula("x^2")], 2, 3, write("x"))).toThrow(expect.objectContaining({ code: "inlineMathPartialRange" }));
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
    expect(rewriteAll(children, write("大事なのはそこ")).undecided).toEqual(["marks", "color"]);
    expect(rewriteAll(children, write("大事なのは", { marks: ["bold"], color: null }), write("そこ"))).toEqual(settled([
      text("大事なのは", { marks: ["bold"] }), text("そこ"),
    ]));
    const linked = [text("鉄則1", { reference: link("a") }), text("による")];
    expect(rewriteAll(linked, write("鉄則一による")).undecided).toEqual([]);
    expect(rewriteAll(linked, write("鉄則一に従う")).undecided).toEqual(["reference"]);
  });
});

describe("compareInlinePresentation", () => {
  it("names the kept text that lost formatting, not what got another value or went with its text", () => {
    const before = [text("前の", { marks: ["bold", "italic"], fontSize: 14 }), text("文"), text("と後", { color: "#123456" })];
    expect(compareInlinePresentation(before, before)).toEqual({ kept: 5, dropped: [] });
    expect(compareInlinePresentation(before, [text("前の", { marks: ["bold"], fontSize: 18 }), text("章と後", { color: "#654321" })]))
      .toEqual({ kept: 4, dropped: [{ text: "前の", fields: ["marks"] }] });
    expect(compareInlinePresentation(before, [text("まったく別")])).toEqual({ kept: 0, dropped: [] });
  });
});
