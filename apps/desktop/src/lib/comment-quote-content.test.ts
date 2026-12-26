import { describe, expect, it } from "vitest";

import type { SigmaDocument } from "@/features/document";
import { createBoxBlock } from "@/lib/box-blocks";
import { isCommentAnchorOrphan } from "@/lib/comments";
import { getCommentQuoteContent, sliceInlineNodes } from "@/lib/comment-quote-content";

const document: SigmaDocument = {
  version: "2.0",
  docId: "comment_quote_content",
  metadata: { title: "引用" },
  content: [
    { id: "h1", type: "heading", level: 1, children: [{ type: "text", text: "見出し", fontSize: 20 }] },
    {
      id: "p1",
      type: "paragraph",
      children: [
        { type: "text", text: "関数 " },
        { type: "mathInline", id: "m1", tex: "y=x^2", display: "inline" },
        { type: "text", text: " の最小値は", marks: ["bold"] },
        { type: "text", text: "頂点でとる。" },
      ],
    },
    { id: "p2", type: "paragraph", children: [{ type: "text", text: "続きの段落です。" }] },
  ],
  outputProfiles: { student: {}, teacher: {}, answerBook: {} },
};

describe("getCommentQuoteContent", () => {
  it("切り出した範囲の書式と数式を本文のまま残す (数式は $tex$ の長さで数える)", () => {
    // 「関数 」(3) + 「$y=x^2$」(7) + 「 の最小値は」(6)
    const content = getCommentQuoteContent(document, {
      type: "textRange",
      start: { blockId: "p1", offset: 3 },
      end: { blockId: "p1", offset: 16 },
      quote: "y=x2 の最小値は",
    });
    expect(content).toEqual([
      { type: "mathInline", id: "m1__comment_quote", tex: "y=x^2", display: "inline" },
      { type: "text", text: " の最小値は", marks: ["bold"] },
    ]);
  });

  it("段落をまたぐ範囲と、後ろから前へ選んだ範囲も本文の並びで切り出す", () => {
    const anchor = {
      type: "textRange" as const,
      start: { blockId: "p2", offset: 3 },
      end: { blockId: "p1", offset: 16 },
      quote: "",
    };
    const content = getCommentQuoteContent(document, anchor);
    expect(content?.map((node) => node.type === "text" ? node.text : `$${node.tex}$`).join("")).toBe("頂点でとる。 続きの");
  });

  it("ブロック・数式への付け先は中身を返し、本文の文字の大きさは持ち込まない", () => {
    expect(getCommentQuoteContent(document, { type: "block", blockId: "h1" })).toEqual([{ type: "text", text: "見出し" }]);
    expect(getCommentQuoteContent(document, { type: "inlineMath", blockId: "p1", mathInlineId: "m1" })).toEqual([
      { type: "mathInline", id: "m1__comment_quote", tex: "y=x^2", display: "inline" },
    ]);
    expect(getCommentQuoteContent(document, { type: "overlayMath", tex: "\\frac{1}{2}" })?.[0]).toMatchObject({ tex: "\\frac{1}{2}" });
  });

  it("本文から引けない付け先は null (保存してある引用の文字列で出す)", () => {
    expect(getCommentQuoteContent(document, { type: "block", blockId: "missing", quote: "消えた段落" })).toBeNull();
    expect(getCommentQuoteContent(document, { type: "document" })).toBeNull();
    expect(getCommentQuoteContent(document, { type: "overlayShape", shapeIds: ["s1"] })).toBeNull();
  });
});

describe("改行のある段落と、入れ物の中", () => {
  const lines = Array.from({ length: 4 }, (_, index) => `b3 の ${index + 1} 行目`).join("\n");
  const boxed: SigmaDocument = {
    ...document,
    content: [{
      ...createBoxBlock("fancybox", "", { id: "box", bodyId: "unused" }),
      blocks: [{ id: "b3", type: "paragraph", children: [{ type: "text", text: lines }] }],
    }],
  };
  const quote = (from: number, to: number) => getCommentQuoteContent(boxed, {
    type: "textRange", start: { blockId: "b3", offset: from }, end: { blockId: "b3", offset: to }, quote: "",
  });

  it("文字の範囲に改行を数えない。内側の改行は残し、端の改行は入れない", () => {
    expect(quote(27, 36)).toEqual([{ type: "text", text: "b3 の 4 行目" }]);
    expect(quote(9, 18)).toEqual([{ type: "text", text: "b3 の 2 行目" }]);
    expect(quote(16, 20)).toEqual([{ type: "text", text: "行目\nb3" }]);
  });

  it("枠・リスト・引用の中の付け先も、あるものとして扱う", () => {
    const math = { type: "mathInline" as const, id: "m9", tex: "x", display: "inline" as const };
    const nested: SigmaDocument = {
      ...document,
      content: [
        ...boxed.content,
        { id: "quote", type: "quote", blocks: [{ id: "in_quote", type: "paragraph", children: [math] }] },
        { id: "list", type: "list", listType: "bullet", items: [{ id: "item", type: "listItem", children: [{ type: "text", text: "項目" }, { ...math, id: "m10" }] }] },
      ],
    };
    for (const blockId of ["box", "b3", "in_quote", "item"]) expect(isCommentAnchorOrphan(nested, { type: "block", blockId }), blockId).toBe(false);
    for (const [blockId, mathInlineId] of [["in_quote", "m9"], ["item", "m10"], ["list", "m10"]]) {
      expect(isCommentAnchorOrphan(nested, { type: "inlineMath", blockId, mathInlineId }), blockId).toBe(false);
    }
    expect(isCommentAnchorOrphan(nested, { type: "inlineMath", blockId: "item", mathInlineId: "m9" })).toBe(true);
    expect(isCommentAnchorOrphan(nested, { type: "block", blockId: "gone" })).toBe(true);
  });
});

describe("sliceInlineNodes", () => {
  it("数式に一部だけ掛かっても数式を丸ごと入れる", () => {
    const nodes = document.content[1].type === "paragraph" ? document.content[1].children : [];
    expect(sliceInlineNodes(nodes, 5, 6).map((node) => node.type)).toEqual(["mathInline"]);
    expect(sliceInlineNodes(nodes, 0, 2)).toEqual([{ type: "text", text: "関数" }]);
  });
});
