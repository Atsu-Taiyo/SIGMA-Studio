import { useEffect } from "react";
import type { SigmaDocument } from "@/features/document";
import { useQuietState } from "@/lib/react/use-quiet-state";

/** How long what is gone can be brought back from its message. */
const REMOVED_MS = 8000;

/** What the message says, and the name of the press which brings it back. */
export interface Removed { said: string; back: string }

/**
 * A page was just removed, or words were replaced all over the note. One press brings it back until something else is
 * changed, for that press is an undo and takes back the last step (`undoStep`). That the note is drawn again tells
 * nothing about it: with thousands of words the paper needs seconds for the change itself, and only then the app finds
 * the new heights of the boxes and writes them, in the same step.
 */
export function useRemoved(doc: SigmaDocument, undoStep: () => number) {
  const [removed, setRemoved] = useQuietState<(Removed & { step: number }) | undefined>(undefined);
  useEffect(() => {
    const step = undoStep();
    setRemoved(last => last?.step === step ? last : undefined);
  }, [doc, undoStep, setRemoved]);
  useEffect(() => {
    if (!removed) return;
    const timer = window.setTimeout(() => setRemoved(undefined), REMOVED_MS);
    return () => window.clearTimeout(timer);
  }, [removed, setRemoved]);
  return {
    removed,
    /** It is gone from the note now. */
    canComeBack: (said: string, back: string) => setRemoved({ said, back, step: undoStep() }),
    /** The message is no longer needed. */
    letGo: () => setRemoved(undefined),
  };
}
