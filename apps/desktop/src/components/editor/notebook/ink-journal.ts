import type { InkStroke } from "@/features/drawing";
import { notebookHost, sendToTablet } from "./host";

/**
 * The app keeps each stroke on its side from the moment the pencil leaves the glass until the file of the note has it
 * (`InkJournal.swift`), so that a crash of the page or of the app loses none. Only the strokes go over, never the note.
 */
let session = "";
let kept: string[] = [];

/** A note was opened. `strokes` are those the app kept from before and the file does not have yet. */
export function openJournal(next: string, strokes: readonly string[] = []) {
  session = next;
  kept = [...strokes];
}
/** The strokes to put back, once, in the order they were written. */
export function keptStrokes(): InkStroke[] {
  const strokes = kept;
  kept = [];
  return strokes.flatMap(json => {
    try {
      const stroke = JSON.parse(json) as InkStroke;
      return stroke?.id && stroke.props?.points?.length ? [stroke] : [];
    } catch { return []; }
  });
}
const send = (operation: "add" | "taken" | "drop", rest: { id?: string; json?: string; ids?: string[] }) => {
  if (session && notebookHost()) sendToTablet({ action: "ink", operation, session, ...rest });
};
/** Written and on the screen, not yet in the note. */
export const journalStroke = (stroke: InkStroke) => send("add", { id: stroke.id, json: JSON.stringify(stroke) });
/** In the note now. The app lets them go once a saved file has them. */
export const journalTaken = (ids: string[]) => { if (ids.length) send("taken", { ids }); };
/** Undone or erased before a file had them: they do not come back. */
export const journalDropped = (ids: string[]) => { if (ids.length) send("drop", { ids }); };
