import type { OverlayShape, SigmaDocument } from "@/features/document";
import type { ProblemDisplayFilter, ProblemDisplayPart } from "@/features/rendering/core";
import { mapInkStrokes, withBodyShapes } from "@/lib/notebook-ink";
import type { MeasuredBlock } from "../overlay-canvas/anchor";
import { attachUnanchoredShapesToMeasuredBlocks } from "../overlay-canvas/reanchor-model";

/** Which parts of the problems the note shows: the same choice as under 「表示」 of the editor of the material. It is not kept with the note. */
export interface ShownParts {
  filter: ProblemDisplayFilter;
  toggle(part: ProblemDisplayPart): void;
  /** The figures and strokes which are hidden with the other parts. */
  hidden: ReadonlySet<string>;
  /** Where the text which is shown lies on the paper. */
  blocks(): MeasuredBlock[];
}

const shapesOf = (doc: SigmaDocument) => doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];

/** The note as it is seen, for the tools which look for something on it. It is never written back. */
export function seenNote(doc: SigmaDocument, hidden: ReadonlySet<string> | undefined): SigmaDocument {
  if (!hidden?.size) return doc;
  const shapes = shapesOf(doc), seen = shapes.filter(s => !hidden.has(s.id)), ink = mapInkStrokes(doc, stroke => hidden.has(stroke.id) ? null : stroke);
  return seen.length === shapes.length ? ink : withBodyShapes(ink, seen);
}

/**
 * What was placed or moved while parts are hidden hangs on the text it lies next to now. With all parts shown the editor
 * does so by itself. With some hidden it leaves everything loose as it is, for the place of that is one on the whole
 * paper, and what somebody else has just placed is not known from what was placed here.
 */
export function hangPlaced(before: SigmaDocument, next: SigmaDocument, { hidden, blocks }: Pick<ShownParts, "hidden" | "blocks">, stride: number): SigmaDocument {
  if (next === before) return next;
  const all = shapesOf(next), were = new Map(shapesOf(before).map(s => [s.id, s])), now = new Map(all.map(s => [s.id, s]));
  const stays = (s: OverlayShape): boolean => {
    const group = s.parentId ? now.get(s.parentId) : undefined;
    if (group?.type === "group") return stays(group);
    const was = were.get(s.id);
    return s.type === "inkLayer" || hidden.has(s.id) || (!!was && !was.anchor && was.x === s.x && was.y === s.y);
  };
  const placed = all.filter(s => !stays(s)), hung = attachUnanchoredShapesToMeasuredBlocks(placed, blocks(), stride);
  if (hung === placed) return next;
  for (const s of hung) now.set(s.id, s);
  return withBodyShapes(next, all.map(s => now.get(s.id)!));
}
