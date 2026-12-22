import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { flushSync } from "react-dom";
import { centerOf, holdPaper, paperOf, releasePaper, type ZoomAnchor } from "../editor-shell/paper-zoom";
import { clampZoom } from "../editor-shell/zoom";
import { still, storedView, storeView, ZOOM_MS, type NotebookView, type ScreenPoint } from "./views";

const MARGIN_PX = 16;
const LARGEST_FIT = 135;

/** `began` is sent again whenever a finger comes back, so that the page never jumps to a new middle. */
export type PinchDetail = { phase: "began" | "changed"; scale: number; x: number; y: number } | { phase: "ended" };

function pageWidth(canvas: HTMLElement) {
  return parseFloat(getComputedStyle(canvas).width) || canvas.offsetWidth;
}
export function fitZoom(canvas: HTMLElement) {
  const room = canvas.closest(".editor-canvas")?.clientWidth ?? 0;
  const width = pageWidth(canvas);
  return room && width ? Math.min(LARGEST_FIT, clampZoom(Math.floor((room - MARGIN_PX) / width * 100))) : 100;
}

/** A page drawn smaller for a moment would shorten the way to scroll, and lose the place. Returns what gives the room back. */
function keepRoom(scroller: HTMLElement, stack: HTMLElement) {
  const room = document.createElement("div");
  Object.assign(room.style, { position: "absolute", left: "0", top: "0", visibility: "hidden", pointerEvents: "none",
    width: scroller.scrollWidth + "px", height: scroller.scrollHeight + "px" });
  stack.parentElement!.append(room);
  return () => room.remove();
}

/** The page fills the width, a note reopens where it was left, and the zoom keeps the place it starts from. */
export function useNotebookView({ canvas, docId, zoom, magnify, enabled }: {
  canvas: HTMLElement | null; docId: string; zoom: number; magnify(zoom: number, at?: ZoomAnchor): void; enabled: boolean;
}): NotebookView | undefined {
  const latest = useRef({ zoom, magnify });
  useLayoutEffect(() => { latest.current = { zoom, magnify }; });
  const restored = useRef<string>(undefined);

  const view = useMemo(() => {
    const scroller = canvas?.closest<HTMLElement>(".editor-canvas");
    const stack = canvas?.closest<HTMLElement>(".page-stack");
    if (!canvas || !scroller || !stack || !enabled) return;
    /** Draw the page once at its new size, with the held point where it is now, and glide there. */
    const settle = (next: number, held: Required<ZoomAnchor> | null, duration: number) => {
      const before = canvas.getBoundingClientRect();
      stack.style.removeProperty("transform");
      stack.style.removeProperty("will-change");
      if (next !== latest.current.zoom) flushSync(() => latest.current.magnify(next, held ?? undefined));
      if (held) releasePaper(scroller, held);
      if (still()) return;
      const after = canvas.getBoundingClientRect(), frame = stack.getBoundingClientRect();
      const width = pageWidth(canvas), small = before.width / width, full = after.width / width;
      const x = before.left - frame.left - (after.left - frame.left) / full * small;
      const y = before.top - frame.top - (after.top - frame.top) / full * small;
      if (Math.abs(before.left - after.left) + Math.abs(before.top - after.top) + Math.abs(before.width - after.width) < 1) return;
      const free = keepRoom(scroller, stack);
      stack.animate([{ transform: `translate(${x}px, ${y}px) scale(${small})` }, { transform: `scale(${full})` }],
        { duration, easing: "cubic-bezier(.2, 0, 0, 1)" }).finished.then(free, free);
    };
    const zoomTo = (next: number, at?: ScreenPoint) =>
      settle(clampZoom(next), holdPaper(scroller, at ? { clientX: at.x, clientY: at.y } : centerOf(scroller)), ZOOM_MS);
    return {
      scroller, stack, settle, zoomTo,
      fit: () => zoomTo(fitZoom(canvas)),
      zoomIn: (at: ScreenPoint) => {
        const fitted = fitZoom(canvas), { zoom } = latest.current;
        zoomTo(zoom < fitted * .95 ? fitted : zoom < fitted * 1.5 ? fitted * 2 : fitted, at);
      },
    };
  }, [canvas, enabled]);

  useLayoutEffect(() => {
    if (!canvas || !view) return;
    const { scroller } = view;
    const fits = () => Math.abs(latest.current.zoom - fitted) <= 1;
    /** Without a place of its own the page keeps the line at the top of the screen. The space above the first page keeps its height. */
    const top = (): ZoomAnchor => ({ clientX: centerOf(scroller).clientX,
      clientY: Math.max(scroller.getBoundingClientRect().top, canvas.getBoundingClientRect().top) });
    let fitted = fitZoom(canvas);
    let frame = 0, timer = 0;

    const kept = storedView(docId);
    if (restored.current !== docId) {
      restored.current = docId;
      latest.current.magnify(kept?.zoom ?? fitted, top());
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
      const scale = paperOf(scroller)?.scale ?? 1;
      storeView(docId, { top: scroller.scrollTop / scale, left: scroller.scrollLeft / scale, ...(fits() ? {} : { zoom: latest.current.zoom }) });
    };
    const later = () => { window.clearTimeout(timer); timer = window.setTimeout(remember, 300); };
    const resized = new ResizeObserver(() => {
      const next = fitZoom(canvas);
      const follow = fits();
      if (next === fitted) return;
      fitted = next;
      if (follow) latest.current.magnify(next, top());
    });
    resized.observe(scroller);
    scroller.addEventListener("scroll", later, { passive: true });
    scroller.addEventListener("pointerdown", stopPlacing, true);
    window.addEventListener("pagehide", remember);
    document.addEventListener("visibilitychange", remember);
    return () => {
      stopPlacing();
      window.clearTimeout(timer);
      resized.disconnect();
      scroller.removeEventListener("scroll", later);
      scroller.removeEventListener("pointerdown", stopPlacing, true);
      window.removeEventListener("pagehide", remember);
      document.removeEventListener("visibilitychange", remember);
    };
  }, [canvas, docId, view]);

  useEffect(() => {
    if (!canvas || !view) return;
    const { scroller, stack } = view;
    type Place = { left: number; top: number; zoom: number };
    let basis: Place & { scale: number; x: number; y: number } | undefined;
    let now: Place & { x: number; y: number } | undefined;
    let origin = { left: 0, top: 0 }, frameAt = origin;
    let free = () => {};
    const move = (e: Event) => {
      // A native pinch still reaches window while the overview isolates the paper.
      if (!now && canvas.closest("[inert]")) return;
      const detail = (e as CustomEvent<PinchDetail>).detail;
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
        // Take hold of the page where it is, also in the middle of a glide.
        for (const running of stack.getAnimations()) running.cancel();
        const page = canvas.getBoundingClientRect(), frame = stack.getBoundingClientRect(), zoom = latest.current.zoom;
        now = { left: page.left, top: page.top, zoom, x, y };
        origin = { left: (page.left - frame.left) * 100 / zoom, top: (page.top - frame.top) * 100 / zoom };
        frameAt = { left: frame.left, top: frame.top };
        free = keepRoom(scroller, stack);
        stack.style.willChange = "transform";
      }
      if (phase === "began" || !basis) { basis = { ...now, scale, x, y }; now = { ...now, x, y }; return; }
      // Only the picture is scaled while the fingers move. The page is drawn again once, at the end.
      const zoom = Math.max(20, basis.zoom * scale / basis.scale), factor = zoom / basis.zoom;
      now = { zoom, x, y, left: x - (basis.x - basis.left) * factor, top: y - (basis.y - basis.top) * factor };
      stack.style.transform = `translate(${now.left - frameAt.left - origin.left * zoom / 100}px, ${now.top - frameAt.top - origin.top * zoom / 100}px) scale(${zoom / 100})`;
    };
    window.addEventListener("sigma-pinch", move);
    return () => { free(); window.removeEventListener("sigma-pinch", move); };
  }, [canvas, view]);
  return view;
}
