import { sendToTablet } from "./host";
import { canvasSpace } from "./ink-geometry";
import type { NextSheets } from "./next-sheets";
import { besidePencil, isWriting } from "./pencil-down";
import { still } from "./views";

/** So far the paper goes past the end of the last page, in points of the screen, before the next one stays. */
export const READY_PX = 96;
/** The next sheet can be seen after this way. */
const FADE_PX = 24;
/** The paper rests when it has not moved for so long, nor for so many frames. */
const REST_MS = 100, REST_FRAMES = 3;
/** No single scroll goes farther. The next sheet only waits below the last one when the end is nearer than this. */
const FAR_PX = 15_000;
const SLIDE_MS = 240;
/** A wheel or a trackpad has let go when nothing has come from it for so long. */
const WHEEL_MS = 150;
/** A stroke which begins in this time belongs to the same writing. */
const WRITING_MS = 300;
/** What the app tells of a hand can come after the page has heard that it left. No other hand has moved the paper so soon. */
const LATE_MS = 80;

/**
 * How many pages there are once the paper has come to rest at `top`. `own`: pages of the note, which stay. `all`: with the
 * blank sheets below them. `end`: where the paper ends with so many pages, less than 0 when all of it is in sight.
 * Those which have gone out of sight below are taken away, and one is added when a hand pulled the end far enough.
 */
export function pagesAtRest({ own, all, top, end, pulled }: { own: number; all: number; top: number; end(pages: number): number; pulled: boolean }): number {
  let pages = all;
  while (pages > own && top - end(pages - 1) < READY_PX) pages--;
  return pulled && pages === all && top - Math.max(0, end(all)) >= READY_PX ? all + 1 : pages;
}

export interface SheetParts {
  canvas: HTMLElement;
  /** Everything below the last page which is laid out: it begins where the canvas ends. */
  below: HTMLElement;
  /** The place of the sheet which only comes up, as the last one in it: what lands there lands on the paper. */
  spot: HTMLElement;
  /** That sheet as it is seen, on the glass over the paper (`paper-glass.ts`). */
  coming: HTMLElement;
}
export interface SheetState { zoom: number; stride: number; height: number; /** Pages which are laid out. */ laidOut: number; /** A finger writes, so two move the paper. */ finger: boolean }
interface Scroll { hand: boolean; moved: boolean; zoom: number; top: number; since: number; frames: number }

/**
 * The next sheet comes up from below while a hand scrolls past the end of the last page: pale as long as it would go back
 * again, and as paper once it stays (`READY_PX`). The way for it is there from when a hand takes hold of the paper, so that
 * a fast flick goes on into it. What stays is decided when the paper rests, or when a hand stops it. One scroll adds one
 * sheet at most. Sheets on which nothing was written go when they are scrolled out of sight.
 */
export function followScroll({ canvas, below, spot, coming }: SheetParts, sheets: NextSheets, state: () => SheetState) {
  const scroller = canvas.closest<HTMLElement>(".editor-canvas"), stack = canvas.closest<HTMLElement>(".page-stack");
  if (!scroller || !stack) return;
  const watch = new AbortController(), { signal } = watch;
  const fingers = new Set<number>();
  /** The app says that its scroll view has a hand on it. A touch which stops the paper is not always told to the page. */
  let byApp = false;
  let pinching = false, wheeled = -Infinity, lifted = -Infinity;
  /** From when a hand takes hold of the paper, or the paper moves by itself, until it rests. */
  let scroll: Scroll | undefined;
  let slide: { from: number; to: number; at: number; then(): void } | undefined;
  /** The next sheet waits below the last one, or is in sight. `ready`: it would stay. */
  let up = false, ready = false;
  let frame = 0, timer = 0;

  const held = () => fingers.size >= (state().finger ? 2 : 1) || byApp || pinching || performance.now() - wheeled < WHEEL_MS;
  const writes = () => besidePencil() || isWriting(canvas);
  const go = () => { frame ||= window.requestAnimationFrame(step); };
  const halt = () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); frame = 0; };
  const begin = (hand: boolean): Scroll => ({ hand, moved: false, zoom: state().zoom, top: scroller.scrollTop, since: performance.now(), frames: 0 });

  const measure = () => {
    const { zoom, stride, height } = state(), { own, all } = sheets.pages(), scale = zoom / 100;
    const room = parseFloat(getComputedStyle(stack).paddingBottom) || 0;
    const top = canvas.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const end = (pages: number) => top + ((pages - 1) * stride + height + room) * scale - scroller.clientHeight;
    return { own, all, end, scale, stride, room, gap: stride - height };
  };
  /** The way to scroll goes on for the sheets which are not laid out yet, and for the one which comes up. */
  const place = () => {
    // Asked with every change of the note. There is mostly nothing below it.
    const more = Math.max(0, sheets.pages().all - state().laidOut);
    spot.style.display = coming.style.display = up ? "block" : "none";
    // It stays there without a size: were it to come and go with each scroll, WebKit would paint all of the paper anew.
    if (!up && !more) { below.style.height = "0"; return; }
    const { all, end, scale, stride, room } = measure();
    // Also where all pages are in sight at once, there is the whole way of one page to pull.
    below.style.height = `${(more + (up ? 1 : 0)) * stride + room + (up ? Math.max(0, -end(all)) / scale : 0)}px`;
    draw();
  };
  const draw = () => {
    if (!up) return;
    const { all, end, scale, room, gap } = measure(), last = Math.max(0, end(all)), over = scroller.scrollTop - last;
    // A part of it would be in sight below the last page before the paper has moved. It comes from below the screen.
    const early = Math.min(room * scale, Math.max(0, last - end(all) + (room - gap) * scale));
    coming.style.setProperty("--early", `${early * (1 - Math.min(1, Math.max(0, over / READY_PX))) / scale}px`);
    coming.style.setProperty("--seen", String(Math.min(1, Math.max(0, over / FADE_PX))));
    const next = over >= READY_PX && !pinched();
    if (next === ready) return;
    ready = next;
    coming.toggleAttribute("data-ready", ready);
    if (held()) sendToTablet({ action: "pull", armed: ready });
  };
  const pinched = () => !!scroll && Math.abs(state().zoom / scroll.zoom - 1) > .05;
  const lower = () => { up = false; ready = false; coming.removeAttribute("data-ready"); place(); };

  const step = () => {
    frame = 0;
    if (slide) { glide(slide); return; }
    if (!scroll) return;
    follow(scroll);
    if (held() || performance.now() - scroll.since < REST_MS || scroll.frames < REST_FRAMES) go(); else rest();
  };
  /** Where the paper has gone by now. */
  const follow = (scroll: Scroll) => {
    // Only the picture of the paper moves while fingers pinch it, and until it has settled.
    const top = scroller.scrollTop, busy = pinching || stack.getAnimations().length > 0;
    if (top !== scroll.top || busy) { scroll.moved ||= scroll.hand; Object.assign(scroll, { top, since: performance.now(), frames: 0 }); } else scroll.frames++;
    if (!busy) draw();
  };
  const glide = ({ from, to, at, then }: NonNullable<typeof slide>) => {
    const share = still() ? 1 : Math.min(1, (performance.now() - at) / SLIDE_MS);
    scroller.scrollTop = to + (from - to) * (1 - share) ** 3;
    draw();
    if (share < 1) { go(); return; }
    slide = undefined;
    then();
  };
  /** `written`: the pencil has written since. Then the paper does not move under the hand. */
  const rest = (written = false) => {
    if (writes()) { timer = window.setTimeout(rest, WRITING_MS, true); return; }
    const { own, all, end } = measure(), top = scroller.scrollTop, pulled = up && !!scroll?.moved && !pinched();
    const wanted = pagesAtRest({ own, all, top, end, pulled }), pages = wanted < all && caretBelow(wanted) ? all : wanted, to = Math.max(0, end(pages));
    const moves = top - to > .5;
    scroll = undefined;
    if (written && (pages < all || moves)) return;
    if (pages > all) sheets.resize(pages);
    const settle = () => { sheets.resize(pages); lower(); };
    if (!moves) { settle(); return; }
    slide = { from: top, to, at: performance.now(), then: settle };
    go();
  };
  /** Text is about to be written on a page after so many. */
  const caretBelow = (pages: number) => {
    const at = getSelection()?.anchorNode, block = at instanceof Element ? at : at?.parentElement;
    if (!block || !canvas.contains(block) || !document.activeElement?.closest("[contenteditable=true]")) return false;
    const { box, stride } = canvasSpace(canvas);
    return Math.floor((box(block.getBoundingClientRect()).y + .5) / stride) >= pages;
  };

  /** `stops`: a hand came down on the paper. The sheet which it went past until then has stayed, and this is another scroll. */
  const hold = (stops: boolean) => {
    halt();
    if (stops && scroll) {
      // It can have moved on since the last frame.
      follow(scroll);
      if (ready && scroll.moved && !pinched()) sheets.resize(sheets.pages().all + 1);
    }
    if (!scroll || stops) scroll = begin(true);
    slide = undefined;
    scroll.hand = true;
    const { all, end } = measure();
    if (!up && Math.max(0, end(all)) - scroller.scrollTop < FAR_PX) up = true;
    place();
    go();
  };

  const down = (event: TouchEvent) => {
    if (besidePencil()) return;
    const before = held();
    for (const touch of event.changedTouches) {
      const { target } = touch;
      if ((touch as Touch & { touchType?: string }).touchType === "stylus" || !(target instanceof Element) || !scroller.contains(target)) continue;
      fingers.add(touch.identifier);
      // What a finger pressed can be drawn anew meanwhile. Then only its old element hears of the end.
      for (const type of ["touchend", "touchcancel"] as const) (target as HTMLElement).addEventListener(type, lift, { signal });
    }
    if (!before && held()) hold(true);
  };
  const lift = (event: TouchEvent) => {
    const there = new Set(Array.from(event.touches, ({ identifier }) => identifier));
    for (const id of fingers) if (!there.has(id)) { fingers.delete(id); lifted = performance.now(); }
  };
  const wheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey) return;
    const goesOn = !!scroll && held();
    wheeled = performance.now();
    if (!goesOn) hold(false);
  };
  const byHand = (event: Event) => {
    const now = (event as CustomEvent<boolean>).detail, before = held();
    if (now && besidePencil()) return;
    byApp = now;
    if (!before && now) hold(performance.now() - lifted > LATE_MS);
  };
  const pinch = (event: Event) => {
    const { phase } = (event as CustomEvent<{ phase: string }>).detail;
    if (phase === "ended") { pinching = false; return; }
    if (pinching) return;
    pinching = true;
    if (!scroll) hold(false);
  };
  /** The pencil is on the glass. The hand beside it holds nothing, and what is on the way stays where it is. */
  const pencil = (event: Event) => {
    if (!(event as CustomEvent<boolean>).detail) return;
    fingers.clear();
    byApp = pinching = false;
    if (!scroll && !slide) return;
    halt();
    slide = undefined;
    timer = window.setTimeout(rest, WRITING_MS, true);
  };
  /** Something else moves the paper: a page chosen in the list, a place which was looked for. */
  const moves = () => {
    if (scroll || slide) return;
    const { own, all } = sheets.pages();
    if (all > own) { scroll = begin(false); go(); }
  };

  scroller.addEventListener("touchstart", down, { capture: true, passive: true, signal });
  for (const type of ["touchend", "touchcancel"] as const) window.addEventListener(type, lift, { capture: true, passive: true, signal });
  scroller.addEventListener("wheel", wheel, { passive: true, signal });
  scroller.addEventListener("scroll", moves, { passive: true, signal });
  window.addEventListener("sigma-hold", byHand, { signal });
  window.addEventListener("sigma-pinch", pinch, { signal });
  window.addEventListener("sigma-writing", pencil, { signal });
  return { /** The pages, the zoom or the sheets have changed. */ place, stop: () => { halt(); watch.abort(); } };
}
