import { useSyncExternalStore } from "react";

/**
 * Whether the list of pages is open. From this width of the window it stands beside the paper; in a narrower one the
 * paper would get too small, and the list lies over its edge.
 */
const BESIDE_PX = 1080;
const STORAGE_KEY = "sigma-notebook-pages";

export interface PagePanel { form: "beside" | "over"; open: boolean }

const CLOSED: PagePanel = { form: "over", open: false };
/** Each form is remembered by itself: a list left open beside the paper does not cover it when the iPad is turned. */
let kept: Record<PagePanel["form"], boolean> | undefined;
let panel = CLOSED;
const listeners = new Set<() => void>();

function read() {
  try { return { beside: false, over: false, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") }; }
  catch { return { beside: false, over: false }; }
}
function keep(next: NonNullable<typeof kept>) {
  kept = next;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* It is remembered until the app ends. */ }
}
function look() {
  const form = window.innerWidth >= BESIDE_PX ? "beside" : "over";
  // Opened over the paper, it stays open when the window gets wide enough for both.
  if (form !== panel.form && panel.open && form === "beside" && !kept!.beside) keep({ ...kept!, beside: true });
  if (panel.form === form && panel.open === kept![form]) return;
  panel = { form, open: kept![form] };
  for (const changed of listeners) changed();
}
function subscribe(changed: () => void) {
  if (!listeners.size) window.addEventListener("resize", look);
  listeners.add(changed);
  return () => {
    listeners.delete(changed);
    if (!listeners.size) window.removeEventListener("resize", look);
  };
}
function get() {
  if (!kept) { kept = read(); look(); }
  return panel;
}

export function showPages(open: boolean) {
  const { form } = get();
  keep({ ...kept!, [form]: open });
  look();
}
/** One for all notes: the tabs behind the one in front have it open as well. */
export const usePagePanel = () => useSyncExternalStore(subscribe, get, () => CLOSED);

const PRESSED = "notebook-paper-press";
/** The tools take the presses on the paper, and nobody else hears them: they tell of them here. */
export const paperPressed = (canvas: HTMLElement | null) => canvas?.dispatchEvent(new Event(PRESSED, { bubbles: true }));
/** A press which a tool has taken. A popover hears all the others by itself (`ToolbarPopover`). */
export function onToolPress(act: () => void) {
  document.body.addEventListener(PRESSED, act);
  return () => document.body.removeEventListener(PRESSED, act);
}
/** A press on the paper or on the ground around it. */
export function onPaperPress(canvas: HTMLElement, act: () => void) {
  const press = (e: PointerEvent) => { if (e.target instanceof Element && e.target.closest(".editor-canvas")) act(); };
  canvas.addEventListener(PRESSED, act);
  document.addEventListener("pointerdown", press);
  return () => { canvas.removeEventListener(PRESSED, act); document.removeEventListener("pointerdown", press); };
}
/** A press anywhere but in `inside`, also on the paper. */
export function onPressOutside(canvas: HTMLElement, inside: HTMLElement, act: () => void) {
  const press = (e: PointerEvent) => { if (e.target instanceof Node && !inside.contains(e.target)) act(); };
  canvas.addEventListener(PRESSED, act);
  document.addEventListener("pointerdown", press, true);
  return () => { canvas.removeEventListener(PRESSED, act); document.removeEventListener("pointerdown", press, true); };
}
