import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { flushSync } from "react-dom";
import { holdPaper, paperOf, releasePaper, viewAnchor, type ZoomAnchor } from "../editor-shell/paper-zoom";
import { clampZoom } from "../editor-shell/zoom";
import { withGlass } from "../page-canvas/paper-glass";
import { isWriting } from "./pencil-down";
import { isShiftFinger } from "./second-finger";
import { ROOM_EASE, ROOM_MS, still, storedView, storeView, ZOOM_MS, type NotebookView, type ScreenPoint } from "./views";

interface PageView extends NotebookView { makeRoom(change: () => void): void }

const MARGIN_PX = 16;
const LARGEST_FIT = 135;

/** `began` is sent again whenever a finger comes back, so that the page never jumps to a new middle. */
export type PinchDetail = { phase: "began" | "changed"; scale: number; x: number; y: number } | { phase: "ended" };

function pageWidth(canvas: HTMLElement) {
  return parseFloat(getComputedStyle(canvas).width) || canvas.offsetWidth;
}
/** Where the page has its place: between what floats at the sides of the paper, which says so with `scroll-padding`. */
function roomOf(scroller: HTMLElement) {
  const { scrollPaddingLeft, scrollPaddingRight } = getComputedStyle(scroller), left = parseFloat(scrollPaddingLeft) || 0;
  return { left, width: scroller.clientWidth - left - (parseFloat(scrollPaddingRight) || 0) };
}
export function fitZoom(canvas: HTMLElement) {
  const scroller = canvas.closest<HTMLElement>(".editor-canvas"), width = pageWidth(canvas);
  return scroller?.clientWidth && width ? Math.min(LARGEST_FIT, clampZoom(Math.floor((roomOf(scroller).width - MARGIN_PX) / width * 100))) : 100;
}

/**
 * A page drawn smaller for a moment would shorten the way to scroll, and lose the place. `keep` returns what gives the room
 * back, where nobody else has asked for it since. The box stays beside the paper: were it only put there for a pinch, WebKit
 * would paint all of the paper anew as it begins.
 */
function roomToScroll(scroller: HTMLElement) {
  const box = document.createElement("div");
  Object.assign(box.style, { position: "absolute", left: "0", top: "0", visibility: "hidden", pointerEvents: "none" });
  let last = 0;
  const size = (width: number, height: number) => { box.style.width = width + "px"; box.style.height = height + "px"; };
  return { box, keep: () => {
    const mine = ++last;
    size(scroller.scrollWidth, scroller.scrollHeight);
    return () => { if (mine === last) size(0, 0); };
  } };
}

/** The page fills the width, a note reopens where it was left, and the zoom keeps the place it starts from. */
export function useNotebookView({ canvas, docId, zoom, magnify, enabled, inset }: {
  canvas: HTMLElement | null; docId: string; zoom: number; magnify(zoom: number, at?: ZoomAnchor): void; enabled: boolean;
  /** How far below the bar the first page lies when a note is opened for the first time, at a scale of the page. */
  inset(scale: number): number;
}): PageView | undefined {
  const latest = useRef({ zoom, magnify, inset });
  useLayoutEffect(() => { latest.current = { zoom, magnify, inset }; });
  const restored = useRef<string>(undefined);
  /** The zoom at which the page fills its room. */
  const fitted = useRef(100);
  /** While the paper glides to another room (`makeRoom`): brings it there at once. */
  const gliding = useRef<() => void>(undefined);

  const view = useMemo(() => {
    const scroller = canvas?.closest<HTMLElement>(".editor-canvas");
    const stack = canvas?.closest<HTMLElement>(".page-stack");
    if (!canvas || !scroller || !stack || !enabled) return;
    /** The picture of the paper, with the glass over it: where it is seen, in the place of where it rests. */
    const sheets = withGlass(stack), { box, keep: keepRoom } = roomToScroll(scroller);
    const show = (transform: string) => { for (const { style } of sheets) style.transform = transform; };
    const halt = () => { for (const sheet of sheets) for (const running of sheet.getAnimations()) running.cancel(); };
    const glide = (from: string, to: string, timing: KeyframeAnimationOptions) =>
      Promise.all(sheets.map(sheet => sheet.animate([{ transform: from }, { transform: to }], timing).finished));
    /**
     * The paper rests in another place or size, and is drawn sharp there: it gives up the surface which it had for moving.
     * What floats beside a figure follows it as after scrolling, which this may do without.
     */
    const moved = () => { stack.style.removeProperty("will-change"); scroller.dispatchEvent(new Event("scroll")); };
    /** Draw the page once at its new size, with the held point where it is now, and glide there. */
    const settle = (next: number, held: Required<ZoomAnchor> | null, duration: number) => {
      const before = canvas.getBoundingClientRect();
      // Changed again in the middle of a glide: the page goes on from where it is seen, but is measured where it rests.
      halt();
      show("");
      if (next !== latest.current.zoom) flushSync(() => latest.current.magnify(next, held ?? undefined));
      if (held) releasePaper(scroller, held);
      if (still()) { moved(); return; }
      const after = canvas.getBoundingClientRect(), frame = stack.getBoundingClientRect();
      const width = pageWidth(canvas), small = before.width / width, full = after.width / width;
      const x = before.left - frame.left - (after.left - frame.left) / full * small;
      const y = before.top - frame.top - (after.top - frame.top) / full * small;
      if (Math.abs(before.left - after.left) + Math.abs(before.top - after.top) + Math.abs(before.width - after.width) < 1) { moved(); return; }
      const free = keepRoom();
      glide(`translate(${x}px, ${y}px) scale(${small})`, `scale(${full})`, { duration, easing: "cubic-bezier(.2, 0, 0, 1)" })
        .then(() => { free(); moved(); }, free);
    };
    const zoomTo = (next: number, at?: ScreenPoint) => {
      gliding.current?.();
      settle(clampZoom(next), holdPaper(scroller, at && { clientX: at.x, clientY: at.y }), ZOOM_MS);
    };
    const fits = () => Math.abs(latest.current.zoom - fitted.current) <= 1;
    /** Without a place of its own the page keeps the line at the top of the screen. The space above the first page keeps its height. */
    const top = (): ZoomAnchor => ({ clientX: viewAnchor(scroller).clientX,
      clientY: Math.max(scroller.getBoundingClientRect().top, canvas.getBoundingClientRect().top) });
    /**
     * `change` takes room beside the paper, or gives it back. The paper glides along as a picture, as while fingers
     * pinch it, and is drawn at its new size once: when it is there and the pencil has left the glass.
     */
    const makeRoom = (change: () => void) => {
      gliding.current?.();
      const { zoom } = latest.current, follow = fits(), from = canvas.getBoundingClientRect();
      gliding.current = () => {};
      change();
      // A page with a size of its own stays where it is, as far as it can.
      if (!follow) scroller.scrollLeft += canvas.getBoundingClientRect().left - from.left;
      const next = follow ? fitZoom(canvas) : zoom, page = canvas.getBoundingClientRect(), frame = stack.getBoundingClientRect(), line = top().clientY, room = roomOf(scroller);
      const to = follow ? { left: scroller.getBoundingClientRect().left + room.left + (room.width - pageWidth(canvas) * next / 100) / 2, top: line - (line - page.top) * next / zoom } : page;
      const place = (left: number, top: number, size: number) => `translate(${left - frame.left - (page.left - frame.left) * size / zoom}px, ${
        top - frame.top - (page.top - frame.top) * size / zoom}px) scale(${size / 100})`;
      const free = keepRoom();
      let timer = 0;
      const arrive = () => {
        gliding.current = undefined;
        window.clearTimeout(timer);
        halt();
        const held = holdPaper(scroller, top());
        free();
        if (scroller.clientWidth) fitted.current = fitZoom(canvas);
        settle(follow ? fitted.current : latest.current.zoom, held, ZOOM_MS);
      };
      const rest = () => { if (gliding.current !== arrive) return; if (isWriting(canvas)) timer = window.setTimeout(rest, 120); else arrive(); };
      gliding.current = arrive;
      show(place(to.left, to.top, next));
      if (still()) timer = window.setTimeout(rest, 50);
      else glide(place(from.left, from.top, zoom), place(to.left, to.top, next), { duration: ROOM_MS, easing: ROOM_EASE }).then(rest, () => {});
    };
    return {
      scroller, stack, box, show, halt, keepRoom, settle, zoomTo, fits, top, makeRoom,
      fit: () => zoomTo(fitZoom(canvas)),
      zoomIn: (at: ScreenPoint) => {
        const fitted = fitZoom(canvas), { zoom } = latest.current;
        zoomTo(zoom < fitted * .95 ? fitted : zoom < fitted * 1.5 ? fitted * 2 : fitted, at);
      },
    };
  }, [canvas, enabled]);

  useLayoutEffect(() => {
    if (!view) return;
    view.stack.parentElement!.append(view.box);
    return () => view.box.remove();
  }, [view]);

  useLayoutEffect(() => {
    if (!canvas || !view) return;
    const { scroller, fits, top } = view;
    fitted.current = fitZoom(canvas);
    let frame = 0, timer = 0;

    const kept = storedView(docId);
    if (restored.current !== docId) {
      restored.current = docId;
      if (!kept) scroller.scrollBy(0, canvas.getBoundingClientRect().top - scroller.getBoundingClientRect().top - latest.current.inset(fitted.current / 100));
      latest.current.magnify(kept?.zoom ?? fitted.current, top());
      const until = performance.now() + 2500;
      const place = () => {
        if (!kept) return;
        const scale = paperOf(scroller)?.scale ?? 1;
        const top = kept.top * scale;
        scroller.scrollTop = top;
        scroller.scrollLeft = kept.left * scale;
        // The later pages exist once the body has been measured.
        if (Math.abs(scroller.scrollTop - top) > 2 && performance.now() < until) frame = requestAnimationFrame(place);
      };
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(place); });
    }
    const stopPlacing = () => cancelAnimationFrame(frame);
    const remember = () => {
      window.clearTimeout(timer);
      timer = 0;
      const scale = paperOf(scroller)?.scale ?? 1;
      storeView(docId, { top: scroller.scrollTop / scale, left: scroller.scrollLeft / scale, ...(fits() ? {} : { zoom: latest.current.zoom }) });
    };
    const later = () => { window.clearTimeout(timer); timer = window.setTimeout(remember, 300); };
    const resized = new ResizeObserver(() => {
      if (gliding.current) return;
      const next = fitZoom(canvas);
      const follow = fits();
      if (next === fitted.current) return;
      fitted.current = next;
      if (follow) latest.current.magnify(next, top());
    });
    resized.observe(scroller);
    scroller.addEventListener("scroll", later, { passive: true });
    scroller.addEventListener("pointerdown", stopPlacing, true);
    window.addEventListener("pagehide", remember);
    document.addEventListener("visibilitychange", remember);
    return () => {
      stopPlacing();
      // The tools go when another tab comes to the front, and place the paper again when they come back.
      if (timer) remember();
      resized.disconnect();
      scroller.removeEventListener("scroll", later);
      scroller.removeEventListener("pointerdown", stopPlacing, true);
      window.removeEventListener("pagehide", remember);
      document.removeEventListener("visibilitychange", remember);
    };
  }, [canvas, docId, view]);

  useEffect(() => {
    if (!canvas || !view) return;
    const { stack } = view;
    type Place = { left: number; top: number; zoom: number };
    let basis: Place & { scale: number; x: number; y: number } | undefined;
    let now: Place & { x: number; y: number } | undefined;
    let origin = { left: 0, top: 0 }, frameAt = origin;
    let free = () => {}, elsewhere = false;
    const move = (e: Event) => {
      const detail = (e as CustomEvent<PinchDetail>).detail;
      // A native pinch reaches window from anywhere: also while something covers the note, and on a page list over the paper.
      if (!now && detail.phase === "began") elsewhere = isShiftFinger() || !!document.elementFromPoint(detail.x, detail.y)?.closest(".notebook-side");
      if (!now && (elsewhere || canvas.closest("[inert]"))) return;
      if (detail.phase === "ended") {
        if (!now) return;
        const { x, y, left, top, zoom } = now, fitted = fitZoom(canvas), wanted = clampZoom(zoom);
        basis = now = undefined;
        free();
        // A page let go close to the width of the screen takes exactly that width.
        view.settle(Math.abs(wanted - fitted) < 5 ? fitted : wanted,
          { clientX: x, clientY: y, page: { x: (x - left) * 100 / zoom, y: (y - top) * 100 / zoom } }, 160);
        return;
      }
      const { phase, scale, x, y } = detail;
      if (!now) {
        gliding.current?.();
        // Take hold of the page where it is, also in the middle of a glide.
        view.halt();
        const page = canvas.getBoundingClientRect(), frame = stack.getBoundingClientRect(), zoom = latest.current.zoom;
        now = { left: page.left, top: page.top, zoom, x, y };
        origin = { left: (page.left - frame.left) * 100 / zoom, top: (page.top - frame.top) * 100 / zoom };
        frameAt = { left: frame.left, top: frame.top };
        free = view.keepRoom();
        stack.style.willChange = "transform";
      }
      if (phase === "began" || !basis) { basis = { ...now, scale, x, y }; now = { ...now, x, y }; return; }
      // Only the picture is scaled while the fingers move. The page is drawn again once, at the end.
      const zoom = Math.max(20, basis.zoom * scale / basis.scale), factor = zoom / basis.zoom;
      now = { zoom, x, y, left: x - (basis.x - basis.left) * factor, top: y - (basis.y - basis.top) * factor };
      view.show(`translate(${now.left - frameAt.left - origin.left * zoom / 100}px, ${now.top - frameAt.top - origin.top * zoom / 100}px) scale(${zoom / 100})`);
    };
    window.addEventListener("sigma-pinch", move);
    return () => { free(); gliding.current = undefined; window.removeEventListener("sigma-pinch", move); };
  }, [canvas, view]);
  return view;
}
