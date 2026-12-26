import {useLayoutEffect, useMemo, useState, type RefObject} from "react";
import {flushSync} from "react-dom";
import type {OverlayShape,PageOverlay,SigmaDocument} from "@/features/document";
import {notebookSections} from "@/lib/notebook";
import { isInk } from "@/features/drawing";
import {resolveCanvasInk} from "./ink-geometry";

export interface PlacedInk {
  source: PageOverlay;
  view: PageOverlay;
  /** What the pins moved: each figure as the document has it, and as it is drawn. */
  moved: ReadonlyMap<OverlayShape, OverlayShape>;
}

/** The document keeps the points of a stroke to a tenth of a pixel, its pin to more. Within that rounding it has not moved. */
const ROUNDING_PX = .06;
const at = (a: OverlayShape, b: OverlayShape, within: number) => Math.abs(a.x - b.x) < within && Math.abs(a.y - b.y) < within;

/**
 * The strokes where their pins put them. One which is still at the same place is the very figure it was before, so that
 * it is not drawn again. Nothing, when all of them are where the document has them.
 */
export function placeInk(source: PageOverlay, shapes: readonly OverlayShape[], last?: PlacedInk): PlacedInk | undefined {
  const snapshot = source.overlaySnapshot!, moved = new Map<OverlayShape, OverlayShape>();
  const placed = shapes.map((shape, i) => {
    const stored = snapshot.shapes[i];
    if (shape === stored || (shape.anchor === stored.anchor && at(shape, stored, ROUNDING_PX))) return stored;
    const before = last?.moved.get(stored), same = before && at(before, shape, .01) ? before : shape;
    moved.set(stored, same);
    return same;
  });
  if (!moved.size) return;
  if (last?.source === source && placed.every((shape, i) => shape === last.view.overlaySnapshot!.shapes[i])) return last;
  return { source, view: { ...source, overlaySnapshot: { ...snapshot, shapes: placed } }, moved };
}

/**
 * What is drawn until the pages of a new document are laid out: the strokes which did not change stay where they were.
 * The document says where a stroke was written, to a tenth of a pixel. Going back there first would draw every stroke of
 * the note twice for each one that is added.
 */
export function carryInk(overlay: PageOverlay, last: PlacedInk | undefined): PageOverlay {
  if (last?.source === overlay) return last.view;
  const snapshot = overlay.overlaySnapshot;
  if (!last || !snapshot?.shapes.some(shape => last.moved.has(shape))) return overlay;
  return { ...overlay, overlaySnapshot: { ...snapshot, shapes: snapshot.shapes.map(shape => last.moved.get(shape) ?? shape) } };
}

/**
 * Resolve pins for the editor and the print stage without dirtying the document or adding undo entries.
 * Not for a zoom: it moves nothing on the paper, and to look for the place of every stroke again takes long on a full page.
 */
export function useInkLayout(canvas:RefObject<HTMLDivElement|null>, overlay:PageOverlay, doc:SigmaDocument, revision:number) {
  const [layout, setLayout]=useState<PlacedInk>();
  useLayoutEffect(()=>{
    const root=canvas.current, snapshot=overlay.overlaySnapshot;
    if (!root || !snapshot?.shapes.some(s=>isInk(s) && s.props.ink.pin)) return;
    const frame=requestAnimationFrame(()=>{
      const shapes=resolveCanvasInk(root,snapshot.shapes,notebookSections(doc));
      // In this very frame: a stroke which was moved would show where it was written first.
      flushSync(()=>setLayout(last=>placeInk(overlay,shapes,last)));
    });
    return ()=>cancelAnimationFrame(frame);
  },[canvas,overlay,doc,revision]);
  return useMemo(()=>carryInk(overlay,layout),[overlay,layout]);
}
