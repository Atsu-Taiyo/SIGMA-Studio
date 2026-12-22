import { createBlankDocument } from "@/lib/blank-document";
import { storedInkPreferences } from "@/components/editor/notebook/ink-preferences";
import type { SigmaDocument } from "@/features/document";

export const NEW_NOTE = "無題のノート";

/** A new note starts on the paper chosen last. */
export function newNote(name = NEW_NOTE): SigmaDocument {
  const doc = createBlankDocument(name);
  const { paper } = storedInkPreferences();
  return paper === "none" ? doc : { ...doc, pageLayout: { ...doc.pageLayout!, background: paper } };
}
