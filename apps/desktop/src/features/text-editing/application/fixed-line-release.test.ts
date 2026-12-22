import { describe, expect, it } from "vitest";

import type { ParagraphNode, ProblemAreaBlock, ProblemNode } from "@/features/document";

import { areStructurallyEqual } from "@/lib/structural-equality";

import { releaseEditedFixedLines as releaseWith } from "./fixed-line-release";

const releaseEditedFixedLines = (previous: ProblemNode, next: ProblemNode) => releaseWith(previous, next, areStructurallyEqual);

function row(id: string, text: string, page = 0, baselinePx = 10): ParagraphNode {
  return { type: "paragraph", id, children: [{ type: "text", text }], fixedLine: { page, baselinePx } };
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
    const edited = problem([before.prompt[0], { ...before.prompt[1], children: [{ type: "text", text: "B!" }] } as ParagraphNode, before.prompt[2]], before.solution as ParagraphNode[]);
    expect(fixedIds(releaseEditedFixedLines(before, edited))).toEqual(["a"]);
  });

  it("releases from a split (Enter) point", () => {
    const split = problem([before.prompt[0] as ParagraphNode, { ...before.prompt[1], children: [] } as ParagraphNode, { type: "paragraph", id: "new", children: [{ type: "text", text: "B" }] }, before.prompt[2] as ParagraphNode], before.solution as ParagraphNode[]);
    expect(fixedIds(releaseEditedFixedLines(before, split))).toEqual(["a"]);
  });

  it("releases from a merge or delete point", () => {
    const merged = problem([before.prompt[0] as ParagraphNode, { ...before.prompt[1], children: [{ type: "text", text: "BC" }] } as ParagraphNode], before.solution as ParagraphNode[]);
    expect(fixedIds(releaseEditedFixedLines(before, merged))).toEqual(["a"]);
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
