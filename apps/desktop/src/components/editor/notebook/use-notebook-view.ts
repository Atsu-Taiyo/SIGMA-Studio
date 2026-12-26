import { useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { clampZoom } from "@/components/editor/editor-shell/zoom";

const STORAGE_KEY = "sigma-notebook-views";
const KEPT_NOTES = 200;
const MARGIN_PX = 16;
const LARGEST_FIT = 135;

interface StoredView { top: number; left: number; zoom?: number; at: number }
export interface PinchDetail { phase: "began" | "changed" | "ended"; scale: number; x: number; y: number }

function storedViews(): Record<string, StoredView> {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") ?? {}; } catch { return {}; }
}
function storeView(docId: string, view: StoredView) {
  const views = Object.entries({ ...storedViews(), [docId]: view }).sort((a, b) => b[1].at - a[1].at).slice(0, KEPT_NOTES);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(views))); } catch { /* Only the position is lost. */ }
}

function pageWidth(canvas: HTMLElement) {
  return parseFloat(getComputedStyle(canvas).width) || canvas.offsetWidth;
}
export function fitZoom(canvas: HTMLElement) {
  const room = canvas.closest(".editor-canvas")?.clientWidth ?? 0;
  const width = pageWidth(canvas);
  return room && width ? Math.min(LARGEST_FIT, clampZoom(Math.floor((room - MARGIN_PX) / width * 100))) : 100;
}

/** The page fills the width, a note reopens where it was left, and a pinch follows the fingers. */
export function useNotebookView({ canvas, docId, zoom, magnify, enabled }: {
  canvas: HTMLElement | null; docId: string; zoom: number; magnify(zoom: number): void; enabled: boolean;
}) {
  const latest = useRef({ zoom, magnify });
  useLayoutEffect(() => { latest.current = { zoom, magnify }; });
  const restored = useRef<string>(undefined);

  useLayoutEffect(() => {
    const scroller = canvas?.closest<HTMLElement>(".editor-canvas");
    if (!canvas || !scroller || !enabled) return;
    const fits = () => Math.abs(latest.current.zoom - fitted) <= 1;
    let fitted = fitZoom(canvas);
    let frame = 0, timer = 0;

    const view = storedViews()[docId];
    if (restored.current !== docId) {
      restored.current = docId;
      latest.current.magnify(view?.zoom ?? fitted);
      const until = performance.now() + 2500;
      const place = () => {
        if (!view) return;
        const scale = canvas.getBoundingClientRect().width / pageWidth(canvas) || 1;
        const top = view.top * scale;
        scroller.scrollTop = top;
        scroller.scrollLeft = view.left * scale;
        // The later pages exist once the body has been measured.
        if (Math.abs(scroller.scrollTop - top) > 2 && performance.now() < until) frame = requestAnimationFrame(place);
      };
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(place); });
    }
    const stopPlacing = () => cancelAnimationFrame(frame);
    const remember = () => {
      window.clearTimeout(timer);
      const scale = canvas.getBoundingClientRect().width / pageWidth(canvas) || 1;
      storeView(docId, { top: scroller.scrollTop / scale, left: scroller.scrollLeft / scale,
        ...(fits() ? {} : { zoom: latest.current.zoom }), at: Date.now() });
    };
    const later = () => { window.clearTimeout(timer); timer = window.setTimeout(remember, 300); };
    const resized = new ResizeObserver(() => {
      const next = fitZoom(canvas);
      const follow = fits();
      if (next === fitted) return;
      fitted = next;
      if (follow) latest.current.magnify(next);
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
  }, [canvas, docId, enabled]);

  useEffect(() => {
    const scroller = canvas?.closest<HTMLElement>(".editor-canvas");
    const stack = canvas?.closest<HTMLElement>(".page-stack");
    if (!canvas || !scroller || !stack || !enabled) return;
    let pinch: { zoom: number; scale: number; left: number; top: number; stackLeft: number; stackTop: number; x: number; y: number } | undefined;
    const move = (e: Event) => {
      const { phase, scale, x, y } = (e as CustomEvent<PinchDetail>).detail;
      if (phase === "began" || !pinch) {
        const page = canvas.getBoundingClientRect(), outer = stack.getBoundingClientRect();
        pinch = { zoom: latest.current.zoom, scale: page.width / pageWidth(canvas), left: page.left, top: page.top,
          stackLeft: outer.left, stackTop: outer.top, x, y };
        stack.style.willChange = "transform";
        if (phase === "began") return;
      }
      const wanted = clampZoom(pinch.zoom * scale);
      const fitted = fitZoom(canvas);
      const next = phase === "ended" && Math.abs(wanted - fitted) < 5 ? fitted : wanted;
      const factor = (phase === "ended" ? next : Math.max(20, pinch.zoom * scale)) / pinch.zoom;
      if (phase !== "ended") {
        // Only the picture is scaled while the fingers move. The page is drawn again once, at the end.
        const shiftX = x - pinch.stackLeft - (pinch.x - pinch.stackLeft) * factor;
        const shiftY = y - pinch.stackTop - (pinch.y - pinch.stackTop) * factor;
        stack.style.transform = `translate(${shiftX}px, ${shiftY}px) scale(${pinch.scale * factor})`;
        return;
      }
      const at = { x: (pinch.x - pinch.left) * factor, y: (pinch.y - pinch.top) * factor };
      flushSync(() => latest.current.magnify(next));
      stack.style.removeProperty("transform");
      stack.style.removeProperty("will-change");
      const page = canvas.getBoundingClientRect();
      scroller.scrollLeft += page.left - (x - at.x);
      scroller.scrollTop += page.top - (y - at.y);
      pinch = undefined;
    };
    window.addEventListener("sigma-pinch", move);
    return () => window.removeEventListener("sigma-pinch", move);
  }, [canvas, enabled]);
}
