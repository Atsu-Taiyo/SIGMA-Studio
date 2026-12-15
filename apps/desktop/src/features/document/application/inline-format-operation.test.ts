import { describe, expect, it } from "vitest";

import { formatInlineNodeRange, inlineNodesReferenceLength } from "./inline-format-operation";
import type { DocumentReference, InlineNode, TextInlineNode } from "../model";

const link = (id: string): DocumentReference => ({ kind: "document", id: `catalog_${id}` });
const text = (value: string, format: Partial<TextInlineNode> = {}): TextInlineNode => ({ type: "text", text: value, ...format });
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
