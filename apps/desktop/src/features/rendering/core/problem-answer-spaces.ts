import type { ProblemAreaKind, ProblemNode } from "@/features/document";

import { shouldShowProblemArea } from "./problem-area-visibility";
import { isProblemAreaDisplayed, type ProblemDisplayFilter } from "./problem-display-filter";

/**
 * 絞り込みに、隠さない解答欄を添えたもの。空の解答欄は「解答」の領域でできているので、模範解答を隠すと
 * 一緒に消える。解くために模範解答を隠した教材では、書き込む場所として残す。
 *
 * 値は `ProblemDisplayFilter` を受け取る所をそのまま通る (`toggleProblemDisplayPart` も残す)。領域を出すかは、
 * 画面・箱の中の問題・手書きと図形・書き出しのどこでも、ここの関数で決める。
 */
export interface ProblemDisplay extends ProblemDisplayFilter {
  /** 解答欄を残す問題の id。 */
  readonly answerSpaces?: ReadonlySet<string>;
}

/** 絞り込みがその領域を出すか。中身があるかどうかは見ない。 */
export function displaysProblemArea(display: ProblemDisplay, problemId: string, area: ProblemAreaKind): boolean {
  return isProblemAreaDisplayed(display, area) || (area === "solution" && display.answerSpaces?.has(problemId) === true);
}

/** その領域を描くか: 絞り込みが出していて、ふだんの表示でも描く領域 (`shouldShowProblemArea`)。 */
export function showsProblemArea(problem: ProblemNode, area: ProblemAreaKind, display?: ProblemDisplay): boolean {
  return (!display || displaysProblemArea(display, problem.id, area)) && shouldShowProblemArea(problem, area);
}
