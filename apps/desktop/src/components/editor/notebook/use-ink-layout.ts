import {useLayoutEffect, useState, type RefObject} from "react";
import type {PageOverlay,SigmaDocument} from "@/features/document";
import {notebookSections} from "@/lib/notebook";
import { isInk } from "@/features/drawing";
import {resolveCanvasInk} from "./ink-geometry";

/** Resolve pins for the editor and the print stage without dirtying the document or adding undo entries. */
export function useInkLayout(
  canvas:RefObject<HTMLDivElement|null>, overlay:PageOverlay, doc:SigmaDocument, revision:number, zoom:number,
) {
  const [layout, setLayout]=useState<{source: PageOverlay; view: PageOverlay}>();
  useLayoutEffect(()=>{
    const root=canvas.current, snapshot=overlay.overlaySnapshot;
    if (!root || !snapshot?.shapes.some(s=>isInk(s) && s.props.ink.pin)) return;
    const frame=requestAnimationFrame(()=>{
      const shapes=resolveCanvasInk(root,snapshot.shapes,notebookSections(doc));
      setLayout(shapes===snapshot.shapes ? undefined : {
        source:overlay,view:{...overlay,overlaySnapshot:{...snapshot,shapes}},
      });
    });
    return ()=>cancelAnimationFrame(frame);
  },[canvas,overlay,doc,revision,zoom]);
  return layout?.source===overlay ? layout.view : overlay;
}
