import { describe, expect, it } from "vitest";

import type { ParagraphNode, ProblemAreaBlock, ProblemNode } from "@/features/document";

import { areStructurallyEqual } from "@/lib/structural-equality";

import { releaseEditedFixedLines as releaseWith } from "./fixed-line-release";

const releaseEditedFixedLines = (previous: ProblemNode, next: ProblemNode) => releaseWith(previous, next, areStructurallyEqual);

function row(id: string, text: string, page = 0, baselinePx = 10): ParagraphNode {
  return { type: "paragraph", id, children: [{ type: "text", text }], fixedLine: { length: text.length, lines: [{ start: 0, page, baselinePx }] } };
}

function problem(prompt: ProblemAreaBlock[], solution: ProblemAreaBlock[] = []): ProblemNode {
  return { type: "problem", id: "q", tags: [], lead: [], prompt, hints: [], solution } as ProblemNode;
}

const fixedIds = (node: ProblemNode) => [...node.prompt, ...node.solution]
  .filter((block) => block.type === "paragraph" && block.fixedLine)
  .map((block) => block.id);

describe("releaseEditedFixedLines", () => {
  const before = problem([row("a", "A"), row("b", "B"), row("c", "C")], [row("s", "S")]);

  it("keeps every fixed line when nothing changed", () => {
    expect(releaseEditedFixedLines(before, problem([...before.prompt], [...before.solution]))).toEqual(before);
  });

  it("releases the edited row and every row after it in the same problem", () => {
    const edited = problem([before.prompt[0], { ...before.prompt[1], children: [{ type: "text", text: "!B" }] } as ParagraphNode, before.prompt[2]], before.solution as ParagraphNode[]);
    expect(fixedIds(releaseEditedFixedLines(before, edited))).toEqual(["a"]);
  });

  it("keeps a row fixed when text is only added at its end (it wraps on from there)", () => {
    const edited = problem([before.prompt[0], { ...before.prompt[1], children: [{ type: "text", text: "B!" }] } as ParagraphNode, before.prompt[2]], before.solution as ParagraphNode[]);
    const result = releaseEditedFixedLines(before, edited);
    expect(fixedIds(result)).toEqual(["a", "b"]);
    expect((result.prompt[1] as ParagraphNode).fixedLine).toEqual({ length: 2, lines: [{ start: 0, page: 0, baselinePx: 10 }] });
  });

  describe("a paragraph of several fixed lines", () => {
    // 3 行: "abcd" | "efgh" | "ij" + 数式
    const lines = [{ start: 0, page: 0, baselinePx: 10 }, { start: 4, page: 0, baselinePx: 40 }, { start: 8, page: 0, baselinePx: 70 }];
    const math = { type: "mathInline" as const, id: "m", tex: "x", display: "inline" as const };
    const paragraph = (children: ParagraphNode["children"], fixed = { length: 11, lines }): ParagraphNode => ({ type: "paragraph", id: "p", children, fixedLine: fixed });
    const original = problem([paragraph([{ type: "text", text: "abcdefghij" }, math]), row("after", "Z")]);
    const editedTo = (children: ParagraphNode["children"]) => {
      const result = releaseEditedFixedLines(original, problem([paragraph(children), original.prompt[1]]));
      return { fixed: (result.prompt[0] as ParagraphNode).fixedLine, after: (result.prompt[1] as ParagraphNode).fixedLine };
    };

    it("keeps the lines before the edited line and releases the rest", () => {
      const { fixed, after } = editedTo([{ type: "text", text: "abcdefXghij" }, math]);
      expect(fixed).toEqual({ length: 12, lines: lines.slice(0, 1) });
      expect(after).toBeUndefined();
    });

    it("keeps the earlier lines when the edit is at the start of a line", () => {
      expect(editedTo([{ type: "text", text: "abcdefghXij" }, math]).fixed).toEqual({ length: 12, lines: lines.slice(0, 2) });
    });

    it("releases the whole paragraph from an edit in its first line", () => {
      expect(editedTo([{ type: "text", text: "aXbcdefghij" }, math]).fixed).toBeUndefined();
    });

    it("counts a formula as one position and sees a changed formula as an edit", () => {
      expect(editedTo([{ type: "text", text: "abcdefghij" }, { ...math, tex: "y" }]).fixed).toEqual({ length: 11, lines: lines.slice(0, 2) });
      expect(editedTo([{ type: "text", text: "abcdefghij" }, { ...math, tex: "y" }]).after).toBeUndefined();
    });

    it("sees a format change as an edit at its first character", () => {
      const children: ParagraphNode["children"] = [{ type: "text", text: "abcde" }, { type: "text", text: "fghij", marks: ["bold"] }, math];
      expect(editedTo(children).fixed).toEqual({ length: 11, lines: lines.slice(0, 1) });
    });

    it("releases every line when the paragraph's own settings change", () => {
      const result = releaseEditedFixedLines(original, problem([{ ...original.prompt[0], align: "center" } as ParagraphNode, original.prompt[1]]));
      expect((result.prompt[0] as ParagraphNode).fixedLine).toBeUndefined();
    });
  });

  it("releases from a split (Enter) point", () => {
    const split = problem([before.prompt[0] as ParagraphNode, { ...before.prompt[1], children: [] } as ParagraphNode, { type: "paragraph", id: "new", children: [{ type: "text", text: "B" }] }, before.prompt[2] as ParagraphNode], before.solution as ParagraphNode[]);
    expect(fixedIds(releaseEditedFixedLines(before, split))).toEqual(["a"]);
  });

  it("releases from a merge or delete point", () => {
    // 結合した段落は元の行の固定を保ち、結合で付いた文字はその後ろへ折り返す。
    const merged = problem([before.prompt[0] as ParagraphNode, { ...before.prompt[1], children: [{ type: "text", text: "BC" }] } as ParagraphNode], before.solution as ParagraphNode[]);
    expect(fixedIds(releaseEditedFixedLines(before, merged))).toEqual(["a", "b"]);
    const deleted = problem([before.prompt[0] as ParagraphNode, before.prompt[2] as ParagraphNode], before.solution as ParagraphNode[]);
    expect(fixedIds(releaseEditedFixedLines(before, deleted))).toEqual(["a"]);
  });

  it("ignores key order (a loaded document and the editor's output order keys differently)", () => {
    const reordered = problem(before.prompt.map((block) => {
      const { id, type, ...rest } = block as ParagraphNode;
      return { ...rest, type, id } as ParagraphNode;
    }), before.solution);
    expect(fixedIds(releaseEditedFixedLines(before, reordered))).toEqual(["a", "b", "c", "s"]);
  });

  it("does not touch a problem without fixed lines", () => {
    const plain = problem([{ type: "paragraph", id: "p", children: [] }]);
    const edited = problem([{ type: "paragraph", id: "p", children: [{ type: "text", text: "x" }] }]);
    expect(releaseEditedFixedLines(plain, edited)).toBe(edited);
  });
});
