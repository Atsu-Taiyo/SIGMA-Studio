import { describe, expect, it } from "vitest";

import type { OverlayShape, ProblemNode, SigmaBlock, SigmaInk } from "@/features/document";

import { showsProblemArea, type ProblemDisplay } from "./problem-answer-spaces";
import { toggleProblemDisplayPart } from "./problem-display-filter";
import {
  collectProblemDisplayHiddenBlockIds,
  collectProblemDisplayHiddenInkIds,
  collectProblemDisplayHiddenShapeIds,
} from "./problem-display-targets";

const paragraph = (id: string, text = id) => ({ type: "paragraph" as const, id, children: text ? [{ type: "text" as const, text }] : [] });
const problem = (id: string, extra: Partial<ProblemNode> = {}): ProblemNode => ({
  type: "problem", id, tags: [], lead: [], prompt: [paragraph(`${id}_prompt`)], hints: [], solution: [], ...extra,
});

/** 模範解答のある問題、高さだけの解答欄、空の段落が1つの解答欄。 */
const written = problem("written", { solution: [paragraph("written_solution")] });
const reserved = problem("reserved", { areaLayout: { solution: { minHeightMm: 60 } } });
const blank = problem("blank", { solution: [paragraph("blank_solution", "")] });
const solving: ProblemDisplay = { problem: true, solution: false, hints: false, answerSpaces: new Set(["reserved", "blank"]) };

describe("解答を隠しても残す解答欄", () => {
  it("draws the solution of just the problems which are named", () => {
    expect([written, reserved, blank].map((node) => showsProblemArea(node, "solution", solving))).toEqual([false, true, true]);
    expect([written, reserved, blank].map((node) => showsProblemArea(node, "solution"))).toEqual([true, true, true]);
  });

  it("does not bring back a comment, and draws no area which the problem does not have", () => {
    const commented = problem("reserved", { hints: [paragraph("comment")] });
    expect(showsProblemArea(commented, "hints", solving)).toBe(false);
    expect(showsProblemArea(commented, "solution", solving)).toBe(false);
  });

  it("keeps the text, the figures and the handwriting of a kept space", () => {
    const content: SigmaBlock[] = [written, blank];
    const shape = (id: string, blockId: string) => ({ id, type: "geo", x: 0, y: 0, anchor: { type: "block", blockId, dy: 0 }, props: { w: 1, h: 1, geo: "rectangle" } }) as unknown as OverlayShape;
    const stroke = (id: string, blockId: string) => ({ id, pin: { type: "text", blockId } });
    const blocks = collectProblemDisplayHiddenBlockIds(content, solving);
    const shapes = collectProblemDisplayHiddenShapeIds(content, [shape("on_written", "written_solution"), shape("on_blank", "blank_solution")], solving, blocks);
    expect([...blocks]).toEqual(["written_solution"]);
    expect([...shapes]).toEqual(["on_written"]);
    const ink = { chunks: [{ id: "chunk", strokes: [stroke("ink_written", "written_solution"), stroke("ink_blank", "blank_solution")] }] } as unknown as SigmaInk;
    expect([...collectProblemDisplayHiddenInkIds(content, ink, solving, blocks, shapes)]).toEqual(["ink_written"]);
  });

  it("stays with the choice while other parts are switched", () => {
    expect(toggleProblemDisplayPart(solving, "hints")).toMatchObject({ hints: true, solution: false, answerSpaces: solving.answerSpaces });
  });
});
