import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import type { OverlayPoint } from "@/features/document";
import type { Area } from "./figures";
import { areaOnScreen } from "./handwriting";
import { notebookHost, sendToTablet } from "./host";
import { canvasSpace } from "./ink-geometry";
import { onlyThePage } from "./only-the-page";

/** The app takes a picture at once. Should it not answer, the answer is looked at without one. */
const UNANSWERED_MS = 4000;
/** Figures come onto the paper a moment after their page has come into sight. */
const DRAWN_MS = 1000;

export interface Pictured {
  area: Area;
  /** What of it has to be seen, with these figures in it. */
  needs: Area; figures: readonly string[];
  /** The freehand line around it. Outside of that the picture is white. */
  polygon?: readonly OverlayPoint[];
}

/** Scrolls the paper no further than it has to for an area to be seen. */
function bringIntoSight(canvas: HTMLElement, view: HTMLElement, area: Area): boolean {
  const box = areaOnScreen(canvasSpace(canvas), area), room = view.getBoundingClientRect(), before = { left: view.scrollLeft, top: view.scrollTop };
  const by = (from: number, to: number, low: number, high: number) => to - from > high - low || from < low ? from - low : Math.max(0, to - high);
  view.scrollBy({ left: by(box.left, box.right, room.left, room.right), top: by(box.top, box.bottom, room.top, room.bottom), behavior: "instant" });
  return Math.abs(view.scrollLeft - before.left) + Math.abs(view.scrollTop - before.top) > 1;
}

/**
 * Has the app take a picture of a part of the paper to look at an answer with, and gives back what the app calls it: the page
 * does not get to see it, and nobody is asked a question about it. The app sees no more than the screen, so what has to be
 * on it comes into sight for that moment, and then the paper is where it was. Nothing where there is no app, or no picture.
 */
export async function pictureOfAnswer(canvas: HTMLElement, { area, needs, figures, polygon }: Pictured): Promise<string | undefined> {
  const view = canvas.closest<HTMLElement>(".editor-canvas");
  if (!notebookHost() || !view) return undefined;
  const { scrollLeft: left, scrollTop: top } = view, moved = bringIntoSight(canvas, view, needs);
  if (moved) for (const until = performance.now() + DRAWN_MS; performance.now() < until && figures.some(id => !findOverlayShapeElement(canvas, id));) await new Promise(later => requestAnimationFrame(later));
  await onlyThePage();
  try {
    return await new Promise(resolve => {
      const hear = (event: Event) => { const { purpose, id } = (event as CustomEvent<{ purpose?: string; id?: string }>).detail; if (purpose === "grade") done(id); };
      const done = (id?: string) => { window.clearTimeout(unanswered); window.removeEventListener("sigma-question", hear); resolve(id); };
      const unanswered = window.setTimeout(done, UNANSWERED_MS), space = canvasSpace(canvas), { x, y, width, height } = areaOnScreen(space, area);
      window.addEventListener("sigma-question", hear);
      sendToTablet({ action: "question", purpose: "grade", rect: { x, y, width, height }, ...(polygon && { polygon: polygon.map(space.screen) }) });
    });
  } finally {
    if (moved) view.scrollTo({ left, top, behavior: "instant" });
  }
}
