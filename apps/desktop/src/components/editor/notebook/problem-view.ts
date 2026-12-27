import type { ProblemNode, SigmaDocument } from "@/features/document";
import { isWhiteboardPageLayout } from "@/features/document";
import {
  collectProblemDisplayHiddenBlockIds, collectProblemDisplayHiddenInkIds, collectProblemDisplayHiddenShapeIds, emptyProblemAreaEditorBlockId,
  FULL_PROBLEM_DISPLAY, PROBLEM_DISPLAY_PARTS, shouldShowProblemArea, type ProblemDisplay,
} from "@/features/rendering/core";
import { collectBlocksById } from "@/lib/document-tree";
import { problemsIn, saysSomething } from "./answers";
import { keptNotes } from "./kept-notes";

/** What was last shown of the problems of each material, on this device. */
const views = keptNotes<{ problem: boolean; solution: boolean; hints: boolean; spaces?: string[] }>("sigma-notebook-parts");
const ONLY_PROBLEMS: ProblemDisplay = { problem: true, solution: false, hints: false };

/** The problems whose solution is written, and those which have only the room for one. */
function solutionsIn({ content, pageLayout }: SigmaDocument): { written: ProblemNode[]; spaces: ProblemNode[] } {
  // A solution can also be a figure alone.
  const drawnOn = new Set((pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).flatMap(({ anchor }) => anchor?.type === "block" ? [anchor.blockId] : []));
  const isWritten = ({ id, solution }: ProblemNode) => saysSomething(solution)
    || [emptyProblemAreaEditorBlockId(id, "solution"), ...collectBlocksById(solution).keys()].some(block => drawnOn.has(block));
  const problems = problemsIn(content), written = problems.filter(isWritten);
  return { written, spaces: problems.filter(problem => !written.includes(problem) && shouldShowProblemArea(problem, "solution")) };
}

/** The room to write an answer in stays on the paper while the solutions are hidden. `known`: it was left there before, and may have been filled since. */
export function withAnswerSpaces(display: ProblemDisplay, doc: SigmaDocument, known: Iterable<string> = []): ProblemDisplay {
  return display.solution ? display : { ...display, answerSpaces: new Set([...known, ...solutionsIn(doc).spaces.map(({ id }) => id)]) };
}

/** Only the problems of a material with solutions, to solve them. Everything where that would take some handwriting away. */
function solvingDisplay(doc: SigmaDocument): ProblemDisplay {
  const { content, ink } = doc;
  if (!solutionsIn(doc).written.length) return FULL_PROBLEM_DISPLAY;
  const display = withAnswerSpaces(ONLY_PROBLEMS, doc), blocks = collectProblemDisplayHiddenBlockIds(content, display);
  const shapes = collectProblemDisplayHiddenShapeIds(content, doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [], display, blocks);
  return collectProblemDisplayHiddenInkIds(content, ink, display, blocks, shapes).size ? FULL_PROBLEM_DISPLAY : display;
}

/**
 * What a material shows of its problems when it is opened on the tablet: what it showed last. One which was never opened here
 * does not give its solutions away before they are asked for.
 */
export function openedDisplay(doc: SigmaDocument): ProblemDisplay {
  if (isWhiteboardPageLayout(doc.pageLayout)) return FULL_PROBLEM_DISPLAY;
  const last = views.get(doc.docId);
  if (!last || PROBLEM_DISPLAY_PARTS.some(part => typeof last[part] !== "boolean") || !PROBLEM_DISPLAY_PARTS.some(part => last[part])) return solvingDisplay(doc);
  const { problem, solution, hints, spaces } = last;
  return withAnswerSpaces({ problem, solution, hints }, doc, Array.isArray(spaces) ? spaces : []);
}

export function keepDisplay(docId: string, { problem, solution, hints, answerSpaces }: ProblemDisplay) {
  views.set(docId, { problem, solution, hints, ...(answerSpaces?.size && { spaces: [...answerSpaces] }) });
}
