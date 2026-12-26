import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { notebookSections } from "@/lib/notebook";
import type { PaperBelow } from "../page-canvas/editor-contracts";
import { resolveCanvasInk } from "./ink-geometry";
import { useInkPreferences } from "./ink-preferences";
import { followScroll } from "./next-sheet-scroll";
import type { LaidOut, NextSheets } from "./next-sheets";

/**
 * The sheets below the last page of a note, drawn by the page editor under that page. One comes up while the note is
 * scrolled past its end (`followScroll`). Those which stay are pages of the note as it is shown (`NextSheets`), and are only
 * drawn here until they are laid out.
 */
export function NextSheet({ sheets, layout, stride, height, pattern, zoom, glass }: PaperBelow & { sheets: NextSheets }) {
  const below = useRef<HTMLDivElement>(null), spot = useRef<HTMLDivElement>(null), coming = useRef<HTMLDivElement>(null);
  const [{ finger }] = useInkPreferences();
  useSyncExternalStore(sheets.subscribe, sheets.get, sheets.get);
  const laid: LaidOut = { text: layout.textPageCount, figures: layout.figurePageCount, starts: layout.sectionPages, stride, height };
  const laidOut = layout.pageCount, more = Math.max(0, sheets.pages(laid).all - laidOut);
  const latest = useRef({ zoom, stride, height, laidOut, finger });
  const paper = useRef<ReturnType<typeof followScroll>>(undefined);
  // The pages first: what is placed below them asks for them.
  useLayoutEffect(() => {
    latest.current = { zoom, stride, height, laidOut, finger };
    sheets.laid = { ...laid, drawn: (strokes, note) => {
      const canvas = below.current?.closest<HTMLElement>(".page-canvas");
      return canvas ? resolveCanvasInk(canvas, strokes, notebookSections(note)) : strokes;
    } };
    paper.current?.place();
  });
  useEffect(() => {
    const canvas = below.current?.closest<HTMLElement>(".page-canvas");
    if (!canvas || !glass) return;
    paper.current = followScroll({ canvas, below: below.current!, spot: spot.current!, coming: coming.current! }, sheets, () => latest.current);
    paper.current?.place();
    return () => { paper.current?.stop(); paper.current = undefined; };
  }, [sheets, glass]);
  const place = (index: number) => ({ top: stride - height + index * stride });
  return <>
    <div ref={below} className="notebook-next" aria-hidden="true">
      {Array.from({ length: more }, (_, i) => <div key={laidOut + i} className="a4-page-sheet" style={{ ...place(i), ...pattern }}/>)}
      <div key="spot" ref={spot} className="a4-page-sheet notebook-next-place" style={place(more)}/>
    </div>
    {glass && createPortal(<div className="notebook-next" aria-hidden="true">
      <div ref={coming} className="a4-page-sheet notebook-coming" style={place(more)}><span style={pattern ?? undefined}/></div>
    </div>, glass)}
  </>;
}
