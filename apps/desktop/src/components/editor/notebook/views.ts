const STORAGE_KEY = "sigma-notebook-views";
const KEPT_NOTES = 200;

/** Where a note was left. A board also has a zoom of its own, a page only when it does not fill the width. */
export interface StoredView { top: number; left: number; zoom?: number; at: number }

export function storedView(docId: string): StoredView | undefined { return all()[docId]; }
function all(): Record<string, StoredView> {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") ?? {}; } catch { return {}; }
}
export function storeView(docId: string, view: Omit<StoredView, "at">) {
  const views = Object.entries({ ...all(), [docId]: { ...view, at: Date.now() } })
    .sort((a, b) => b[1].at - a[1].at).slice(0, KEPT_NOTES);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(views))); } catch { /* Only the position is lost. */ }
}

/** A point on the screen. What lies there stays there while the zoom changes. */
export interface ScreenPoint { x: number; y: number }
export interface NotebookView {
  /** Around a point, or around the middle of what is visible. */
  zoomTo(zoom: number, at?: ScreenPoint): void;
  /** The whole width of the page, or everything on the board. */
  fit(): void;
  /** Two taps of a finger: closer at that place, and back again. */
  zoomIn(at: ScreenPoint): void;
  /** Moves a board until this part of the screen is in its middle. */
  bring?(part: DOMRect): void;
  /** The last finger landed on a board which was still gliding, and stopped it. */
  stopped?(): boolean;
}

export const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export const ZOOM_MS = 200;
/** What takes room beside the paper comes and goes together with it. */
export const ROOM_MS = 200, ROOM_EASE = "cubic-bezier(.2, 0, 0, 1)";

/** Where the fingers were, and when. */
export interface Passed extends ScreenPoint { time: number }
/** The speed left after one millisecond, as in the scroll views of iPadOS. */
const FRICTION = .998;
/** Fingers throw what they move as fast as they went at the end, unless they rested before they left. */
const THROW_MS = 80, REST_MS = 60;
export const passed = (trail: readonly Passed[], at: Passed) => [...trail.filter(p => at.time - p.time < THROW_MS), at];
/**
 * What fingers have thrown which left at `leftAt`. Each call tells how far it went since the last one, until it `rests`.
 * That time is the one of the event, as in the trail: a busy page hears of it later, and the fingers have not rested meanwhile.
 */
export function thrown(trail: readonly Passed[], leftAt: number) {
  const first = trail[0], end = trail[trail.length - 1], lasted = end ? end.time - first.time : 0;
  if (still() || !lasted || leftAt - end.time > REST_MS) return;
  let x = (end.x - first.x) / lasted, y = (end.y - first.y) / lasted, at = performance.now();
  if (Math.hypot(x, y) < .15) return;
  return () => {
    const time = performance.now() - at, left = FRICTION ** time, way = (left - 1) / Math.log(FRICTION), by = { x: x * way, y: y * way };
    at += time;
    x *= left;
    y *= left;
    return { ...by, rests: Math.hypot(x, y) < .02 };
  };
}
