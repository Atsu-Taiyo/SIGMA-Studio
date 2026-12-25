import { useEffect, useState } from "react";
import type { SigmaDocument } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import { findSearchPlace } from "@/lib/search-place";
import { scrollToShownElement } from "../page-canvas/visible-block-pieces";
import { FoundMarks, markOver, sameMarks, type FoundMark } from "./found-marks";
import { placeOnPaper, type DrawnPlace } from "./found-place";
import { tellApp } from "./host";
import { canvasSpace } from "./ink-geometry";
import { scrollToArea } from "./reference-places";
import { usePaper } from "./use-paper";

/** What was shown already. A material which comes back to the front stays where it was left. */
const shown = new WeakSet<object>();
/** How long the words stay marked once they are in their place, how long the paper may take to have them, and how long in all. */
const MARKED_MS = 4000, WAIT_MS = 3000, LONGEST_MS = 15000;
/** The time in which the page could not draw does not count as waiting. */
const FRAME_MS = 100;
const TOUCHES = ["pointerdown", "wheel", "keydown"] as const;

interface Props {
  surface: HTMLElement | null;
  doc: SigmaDocument;
  /** The words with which the material was found in the library. */
  found: { readonly query: string };
  /** Moves a board, which does not scroll, by so much of the screen. */
  pan?(dx: number, dy: number): void;
}

/**
 * The place in a material which the search of the library showed: it comes to the middle of the screen and is marked for a moment,
 * as the search in a material does it. A material which was only just opened still puts its pages, its figures and the view it was
 * left with in place, so that this is done again until all of it has settled, or until the person touches the paper.
 */
export function FoundPlace({ surface, doc, found, pan }: Props) {
  const t = useT("editor"), canvas = usePaper(surface);
  const [marks, setMarks] = useState<readonly FoundMark[]>([]);
  const follow = useStableCallback((canvas: HTMLElement) => {
    const place = findSearchPlace(doc, found.query);
    if (!place) { shown.add(found); tellApp(t("notebook.referenceMissing")); return; }
    const range = document.createRange();
    let frame = 0, held = true, waited = 0, until = Infinity, last = performance.now(), panned: DOMRect | undefined;
    // A touch while the material is still opening was not meant for the paper.
    const letGo = () => { if (until < Infinity) held = false; };
    /** Whether the paper had to be moved for it. */
    const toMiddle = ({ element, part, pieces: [piece] }: DrawnPlace) => {
      if (pan) {
        // The board is drawn at its new place a little later.
        if (!piece || (panned && Math.abs(panned.left - piece.left) + Math.abs(panned.top - piece.top) < 1)) return false;
        const room = canvas.closest(".page-canvas")!.getBoundingClientRect();
        const dx = room.left + (room.width - piece.width) / 2 - piece.left, dy = room.top + (room.height - piece.height) / 2 - piece.top;
        if (Math.abs(dx) + Math.abs(dy) < 2) return false;
        panned = piece;
        pan(dx, dy);
        return true;
      }
      const scroller = canvas.closest(".editor-canvas"), before = scroller?.scrollTop ?? 0;
      scrollToShownElement(element, "instant", "center", part);
      return Math.abs((scroller?.scrollTop ?? 0) - before) > 1;
    };
    const look = () => {
      const now = performance.now(), at = placeOnPaper(canvas, doc, place, range);
      waited += Math.min(now - last, FRAME_MS);
      last = now;
      if (at && "pieces" in at) {
        shown.add(found);
        if ((held && toMiddle(at)) || until === Infinity) until = now + MARKED_MS;
        const space = canvasSpace(canvas), next = at.pieces.map(piece => markOver(piece, space, true));
        setMarks(before => sameMarks(before, next) ? before : next);
      } else if (at && held) scrollToArea(canvas, at.far, "instant");
      if (now > until || waited > LONGEST_MS) { setMarks([]); return; }
      // The rest of a long body is still on its way.
      if (until === Infinity && canvas.hasAttribute("data-body-loading")) waited = 0;
      if (until === Infinity && waited > WAIT_MS) { shown.add(found); tellApp(t("notebook.foundHidden")); return; }
      frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    for (const touch of TOUCHES) window.addEventListener(touch, letGo, true);
    return () => {
      cancelAnimationFrame(frame);
      for (const touch of TOUCHES) window.removeEventListener(touch, letGo, true);
      setMarks([]);
    };
  });
  useEffect(() => canvas && !shown.has(found) ? follow(canvas) : undefined, [canvas, found, follow]);
  return canvas && <FoundMarks canvas={canvas} marks={marks}/>;
}
