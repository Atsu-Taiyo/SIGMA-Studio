import { createPortal } from "react-dom";
import { shownClientRects } from "../page-canvas/layout-snapshot";
import type { CanvasSpace } from "./ink-geometry";

/** Found words are marked here, in the space of the paper. `now`: the ones which are shown. */
export interface FoundMark { x: number; y: number; w: number; h: number; now: boolean }

export const sameMarks = (a: readonly FoundMark[], b: readonly FoundMark[]) => a.length === b.length && a.every((mark, i) => mark.now === b[i].now
  && (["x", "y", "w", "h"] as const).every(side => Math.abs(mark[side] - b[i][side]) < .1));

/** The mark over a part of the screen. */
export const markOver = ({ left, top, width, height }: DOMRect, { rect, scale }: CanvasSpace, now: boolean): FoundMark =>
  ({ x: (left - rect.left) / scale, y: (top - rect.top) / scale, w: width / scale, h: height / scale, now });

/** Where the letters of a line are drawn on the screen, one piece for each line of the paper. */
export function piecesOf(line: HTMLElement, letters: Range): DOMRect[] {
  const pieces: DOMRect[] = [];
  for (const rect of Array.from(letters.getClientRects()).filter(rect => rect.width > 0)) {
    const last = pieces.at(-1);
    // The format may change in the middle of the words.
    if (last && Math.abs(last.top - rect.top) < rect.height / 2) {
      const left = Math.min(last.left, rect.left), top = Math.min(last.top, rect.top);
      pieces[pieces.length - 1] = new DOMRect(left, top, Math.max(last.right, rect.right) - left, Math.max(last.bottom, rect.bottom) - top);
    } else pieces.push(rect);
  }
  return pieces.flatMap(piece => shownClientRects(line, piece));
}

export function FoundMarks({ canvas, marks }: { canvas: HTMLElement; marks: readonly FoundMark[] }) {
  return createPortal(marks.map(({ x, y, w, h, now }, i) =>
    <span key={i} className={now ? "notebook-found" : "notebook-found search-match-highlight"} data-now={now || undefined} style={{ left: x, top: y, width: w, height: h }}/>), canvas);
}
