import { useContext, useMemo, useState, type ReactNode } from "react";
import type { AnswerOnPaper, Grader, HandwrittenAnswer } from "@/components/editor/notebook/grading";
import { AiAccount } from "./AiSettings";
import { GradePanel } from "./GradePanel";

/**
 * Lets an open note have what was written by hand in it graded, by SIGMA AI. `panel` belongs on the screen with it, and says
 * what came of it. It goes with the note once that is not `shown` any more. Where the app does not reach SIGMA AI, nothing is graded.
 */
export function useGrader(shown: boolean): { grader?: Grader; panel: ReactNode } {
  const { ai } = useContext(AiAccount), [open, setOpen] = useState<{ answer: HandwrittenAnswer; paper: AnswerOnPaper; key: number }>();
  if (open && !shown) setOpen(undefined);
  const grader = useMemo<Grader>(() => ({ grade: (answer, paper) => setOpen(before => ({ answer, paper, key: (before?.key ?? 0) + 1 })) }), []);
  return { grader: ai ? grader : undefined, panel: open && <GradePanel key={open.key} answer={open.answer} paper={open.paper} gone={() => setOpen(undefined)}/> };
}
