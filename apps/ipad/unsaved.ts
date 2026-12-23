import type { SigmaDocument } from "@/features/document";
import { collectSelectedOverlayAssets, isInk } from "@/features/drawing";
import { inkShapes } from "@/lib/notebook-ink";
import { addShapes } from "@/lib/notebook-pages";

/**
 * A note is read again when another device changed its file. `screen` is the note as it was on the page then, and
 * `filed` what the file had of it. Strokes are kept by the app (`ink-journal.ts`), the rest is looked after here.
 */

/** New figures and pictures go on in the note as it is now. One which was taken away on the other device stays away. */
export function withUnsavedFigures(read: SigmaDocument, screen: SigmaDocument, filed: SigmaDocument): SigmaDocument {
  const there = new Set([...inkShapes(read), ...inkShapes(filed)].map(s => s.id));
  const own = inkShapes(screen).filter(s => !isInk(s) && !there.has(s.id));
  return own.length ? addShapes(read, own, collectSelectedOverlayAssets(own, screen.pageLayout?.overlay?.overlaySnapshot?.assets ?? {})) : read;
}

/** Something else was changed on the page: text, or a figure which was there. The other device's change stays instead. */
export function losesEdit(screen: SigmaDocument, filed: SigmaDocument): boolean {
  if (screen === filed) return false;
  if (screen.content !== filed.content || screen.metadata !== filed.metadata || screen.comments !== filed.comments) return true;
  const known = new Set(inkShapes(filed).map(s => s.id));
  const rest = ({ pageLayout: layout }: SigmaDocument) => JSON.stringify({ ...layout, overlay: { ...layout?.overlay, updatedAt: undefined, overlaySnapshot: undefined } })
    // The page finds the text next to a figure by itself.
    + JSON.stringify(inkShapes({ pageLayout: layout } as SigmaDocument).filter(s => !isInk(s) && known.has(s.id)).map(s => ({ ...s, anchor: undefined })));
  return rest(screen) !== rest(filed);
}
