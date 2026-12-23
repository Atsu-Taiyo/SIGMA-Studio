import { describe, expect, it } from "vitest";

import type {
  InlineNode,
  ParagraphNode,
  SigmaBlock,
  SigmaDocument,
} from "@/features/document";
import {
  countTextMatches,
  findInlineTextMatches,
  replaceInDocument,
  searchableLines,
  updateInlineMathTexInDocument,
} from "@/features/text-editing";

function paragraph(id: string, children: InlineNode[]): ParagraphNode {
  return {
    id,
    type: "paragraph",
    children,
  };
}

function documentWith(content: SigmaBlock[]): SigmaDocument {
  return {
    version: "2.0",
    docId: "document-text-mutations-test",
    metadata: { title: "本文変更" },
    content,
    outputProfiles: {
      student: {},
      teacher: {},
      answerBook: {},
    },
  };
}

function nestedMutationDocument(): SigmaDocument {
  return documentWith([
    paragraph("top", [
      { type: "text", text: "target target" },
      { id: "top-math", type: "mathInline", tex: "target", display: "inline" },
    ]),
    {
      id: "problem",
      type: "problem",
      tags: [],
      lead: [],
      prompt: [{
        id: "problem-layout",
        type: "layoutSection",
        layout: { columnCount: 2 },
        children: [{
          id: "problem-box",
          type: "boxBlock",
          styleId: "frame",
          title: [{ type: "text", text: "target" }],
          blocks: [{
            id: "problem-list",
            type: "list",
            listType: "bullet",
            items: [{
              id: "problem-list-item",
              type: "listItem",
              children: [
                { type: "text", text: "target" },
                {
                  id: "nested-math",
                  type: "mathInline",
                  tex: "old_tex",
                  display: "inline",
                },
              ],
            }],
          }],
        }],
      }],
      hints: [],
      solution: [],
    },
    {
      id: "top-layout",
      type: "layoutSection",
      layout: { columnCount: 2 },
      children: [paragraph("top-layout-paragraph", [{ type: "text", text: "target" }])],
    },
    {
      id: "top-box",
      type: "boxBlock",
      styleId: "frame",
      title: [{ type: "text", text: "target" }],
      blocks: [paragraph("top-box-paragraph", [{ type: "text", text: "target" }])],
    },
    {
      id: "top-list",
      type: "list",
      listType: "bullet",
      items: [{
        id: "top-list-item",
        type: "listItem",
        children: [{ type: "text", text: "target" }],
      }],
    },
  ]);
}

describe("document text mutations", () => {
  it("updates inline math through problem, layout, box, and list nesting", () => {
    const original = nestedMutationDocument();

    const result = updateInlineMathTexInDocument(
      original,
      "nested-math",
      "new_tex",
      { now: () => "2026-07-25T01:00:00.000Z" },
    );

    expect(result).not.toBe(original);
    expect(result.updatedAt).toBe("2026-07-25T01:00:00.000Z");
    expect(JSON.stringify(result)).toContain('"id":"nested-math","type":"mathInline","tex":"new_tex"');
    expect(JSON.stringify(original)).toContain('"id":"nested-math","type":"mathInline","tex":"old_tex"');
  });

  it("replaces only the first text occurrence while preserving math TeX", () => {
    const original = documentWith([
      paragraph("first", [
        { type: "text", text: "target target" },
        { id: "math", type: "mathInline", tex: "target", display: "inline" },
      ]),
      paragraph("second", [{ type: "text", text: "target" }]),
    ]);

    const result = replaceInDocument(
      original,
      "target",
      "done",
      false,
      { now: () => "2026-07-25T02:00:00.000Z" },
    );

    expect(result.content[0]).toMatchObject({
      type: "paragraph",
      children: [
        { type: "text", text: "done target" },
        { id: "math", type: "mathInline", tex: "target" },
      ],
    });
    expect(result.content[1]).toMatchObject({
      type: "paragraph",
      children: [{ type: "text", text: "target" }],
    });
    expect(result.updatedAt).toBe("2026-07-25T02:00:00.000Z");
  });

  it("replaces all text across top-level, problem, layout, box, and list content", () => {
    const original = nestedMutationDocument();

    const result = replaceInDocument(
      original,
      "target",
      "done",
      true,
      { now: () => "2026-07-25T03:00:00.000Z" },
    );

    expect(countTextMatches(original.content, "target")).toBe(9);
    expect(countTextMatches(result.content, "target")).toBe(1);
    expect(countTextMatches(result.content, "done")).toBe(8);
    expect(JSON.stringify(result)).toContain('"id":"top-math","type":"mathInline","tex":"target"');
    expect(result.updatedAt).toBe("2026-07-25T03:00:00.000Z");
  });

  it("leaves blocks the page does not draw untouched, matching the visible count", () => {
    const original = documentWith([
      {
        id: "q1",
        type: "problem",
        tags: [],
        lead: [],
        prompt: [paragraph("q1_prompt", [{ type: "text", text: "target" }])],
        hints: [paragraph("q1_hint", [{ type: "text", text: "target" }])],
        solution: [paragraph("q1_solution", [{ type: "text", text: "target target" }])],
      },
      {
        id: "q2",
        type: "problem",
        tags: [],
        lead: [],
        prompt: [paragraph("q2_prompt", [{ type: "text", text: "target" }])],
        hints: [],
        solution: [],
      },
    ]);
    // 「解答だけ」: q1 の問題文・コメントと、解答を持たない q2 はまるごと描かれない。
    const hidden = new Set(["q1_prompt", "q1_hint", "q2", "q2_prompt"]);

    const result = replaceInDocument(original, "target", "done", true, { skipBlockIds: hidden });

    expect(countTextMatches(original.content, "target", hidden)).toBe(2);
    expect(countTextMatches(result.content, "done")).toBe(2);
    expect(countTextMatches(result.content, "target")).toBe(3);
    expect(result.content[0]).toMatchObject({
      prompt: [{ children: [{ text: "target" }] }],
      hints: [{ children: [{ text: "target" }] }],
      solution: [{ children: [{ text: "done done" }] }],
    });
    expect(result.content[1]).toBe(original.content[1]);

    const first = replaceInDocument(original, "target", "done", false, { skipBlockIds: hidden });
    // 1 件だけの置換も、文書の先頭にある見えない問題文ではなく、見えている解答を書き換える。
    expect(first.content[0]).toMatchObject({
      prompt: [{ children: [{ text: "target" }] }],
      solution: [{ children: [{ text: "done target" }] }],
    });
  });

  it("replaces a word whose format changes in the middle, with the format it begins with", () => {
    const original = documentWith([
      paragraph("mixed", [
        { type: "text", text: "a tar", marks: ["bold"] },
        { type: "text", text: "get, tar" },
        { type: "text", text: "g" },
        { type: "text", text: "et", marks: ["italic"] },
      ]),
    ]);

    expect(countTextMatches(original.content, "target")).toBe(2);
    expect(replaceInDocument(original, "target", "goal", true).content[0]).toMatchObject({
      children: [
        { type: "text", text: "a goal", marks: ["bold"] },
        { type: "text", text: ", goal" },
      ],
    });
    // 文字がすべて無くなっても、書いていた文字の書式は残る。
    expect(replaceInDocument(documentWith([paragraph("only", [
      { type: "text", text: "tar", fontSize: 20 },
      { type: "text", text: "get" },
    ])]), "target", "", true).content[0]).toMatchObject({ children: [{ type: "text", text: "", fontSize: 20 }] });
  });

  it("writes the replacement as it is, also with the signs of a pattern", () => {
    const original = documentWith([paragraph("price", [{ type: "text", text: "cost cost" }])]);
    for (const all of [true, false]) {
      expect(replaceInDocument(original, "cost", "$& $$1", all).content[0]).toMatchObject({
        children: [{ text: all ? "$& $$1 $& $$1" : "$& $$1 cost" }],
      });
    }
  });

  it("replaces only the one it is told, and leaves what lies next to a formula alone", () => {
    const original = documentWith([
      paragraph("first", [{ type: "text", text: "x and x" }]),
      paragraph("second", [
        { type: "text", text: "x\nx" },
        { id: "math", type: "mathInline", tex: "x", display: "inline" },
        { type: "text", text: "x" },
      ]),
    ]);

    // 改行と数式は数えない。
    expect(findInlineTextMatches((original.content[1] as ParagraphNode).children, "x").map((match) => match.offset))
      .toEqual([0, 1, undefined, 2]);
    const next = replaceInDocument(original, "x", "y", false, { only: { blockId: "second", offset: 2 } });
    expect(next.content[0]).toBe(original.content[0]);
    expect(next.content[1]).toMatchObject({ children: [{ text: "x\nx" }, { tex: "x" }, { text: "y" }] });
    expect(replaceInDocument(original, "x", "y", false, { only: { blockId: "second", offset: 3 } })).toBe(original);
    expect(findInlineTextMatches([{ type: "text", text: "si" }, { id: "n", type: "mathInline", tex: "n", display: "inline" }], "sin"))
      .toEqual([{ from: 0, to: 3, offset: undefined }]);
  });

  it("finds and replaces in quotes and code, in the order of the paper", () => {
    const original = documentWith([
      { id: "quote", type: "quote", blocks: [paragraph("quoted", [{ type: "text", text: "target" }])] },
      { id: "code", type: "codeBlock", children: [{ type: "text", text: "let target;\ntarget()" }] },
      {
        id: "q", type: "problem", tags: [], lead: [], prompt: [],
        solution: [paragraph("answer", [{ type: "text", text: "target" }])],
        hints: [paragraph("comment", [{ type: "text", text: "target" }])],
      },
    ]);

    expect(searchableLines(original.content).map((line) => line.id)).toEqual(["quoted", "code", "comment", "answer"]);
    expect(countTextMatches(original.content, "target")).toBe(5);
    const done = replaceInDocument(original, "target", "done", true);
    expect(countTextMatches(done.content, "target")).toBe(0);
    expect(done.content[1]).toMatchObject({ children: [{ text: "let done;\ndone()" }] });
  });

  it("preserves the document reference and does not read the clock when nothing changes", () => {
    const original = nestedMutationDocument();
    const now = () => {
      throw new Error("clock is not expected");
    };

    expect(updateInlineMathTexInDocument(
      original,
      "missing",
      "new_tex",
      { now },
    )).toBe(original);
    expect(updateInlineMathTexInDocument(
      original,
      "nested-math",
      "old_tex",
      { now },
    )).toBe(original);
    expect(replaceInDocument(
      original,
      "missing",
      "done",
      true,
      { now },
    )).toBe(original);
    expect(replaceInDocument(
      original,
      "  ",
      "done",
      true,
      { now },
    )).toBe(original);
  });
});
