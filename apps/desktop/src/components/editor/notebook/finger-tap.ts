import type { OverlayPoint } from "@/features/document";
import { coversText, figureArea, surrounds, type Area, type Figure } from "./figures";
import type { useFingerText } from "./use-finger-text";
import type { Selection } from "./use-selection";
import type { ScreenPoint } from "./views";

/**
 * What a finger does on the paper, whatever the pencil has in hand. A tape there opens. The letters of the body which
 * are seen are edited, and beside them the figure is chosen, to be moved and changed at once. Handwriting is never
 * taken. Letters which the finger only just missed come last. Tells whether there was anything.
 */
export function fingerTap({ point, at, element }: { point: OverlayPoint; at: ScreenPoint; element: Element },
  { selection, text, seen, inside, tape, open, take }: {
    selection: Selection; text: ReturnType<typeof useFingerText>;
    /** What is seen of the paper. A figure all around it shows none of its edges: a finger only moves the page there. */
    seen?: Area;
    /** It landed in the frame of what is chosen. */
    inside: boolean;
    /** Opens the tape at the point, if there is one. */
    tape(point: OverlayPoint): boolean;
    /** Opens the one thing which is chosen: the text of a box, the cells of a table, the settings of a graph. */
    open?(): void;
    take(figure: Figure): void;
  }): boolean {
  if (tape(point)) return true;
  const hit = selection.at(point, "touch", undefined, shape => !seen || !surrounds(figureArea(shape), seen));
  const own = !!hit && selection.chosenIds.has(hit.id);
  if ((own || (inside && !hit)) && selection.takeEdge(point, "touch")) return true;
  if (inside && own && open) { open(); return true; }
  if (!(hit && coversText(hit, point)) && text.tap(element, at)) return true;
  if (hit) { if (!own) take(hit); return true; }
  if (text.tap(element, at, true)) return true;
  if (inside) open?.();
  return inside && !!open;
}
