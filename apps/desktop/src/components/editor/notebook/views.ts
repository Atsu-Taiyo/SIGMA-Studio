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
  /** The last finger landed on a board which was still gliding, and stopped it. */
  stopped?(): boolean;
}

export const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export const ZOOM_MS = 200;
/** What takes room beside the paper comes and goes together with it. */
export const ROOM_MS = 200, ROOM_EASE = "cubic-bezier(.2, 0, 0, 1)";
