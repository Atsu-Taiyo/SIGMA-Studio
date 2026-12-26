import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { InkStyle, OverlayPoint } from "@/features/document";
import type { InkLine } from "@/features/drawing";
import { createInkLine } from "@/lib/notebook-ink";
import type { Figure } from "./figures";
import { canvasSpace, isMarker } from "./ink-geometry";
import { LiveInk } from "./live-ink";
import { landsOn, placeRing, shapeElement } from "./use-ink-gestures";

/** Nothing comes up under the tip between the strokes of a word. */
const AFTER_MS = 400;
/** A pencil which goes away from the glass does not always say so. The hand never keeps one this still in the air. */
export const GONE_MS = 600;
/** On the figures which a tap takes. The editor of the material has a mark of its own for the one a click takes. */
const MARKED = "data-notebook-takes";

/** What the ink leaves where it is put down: a dot, or a short piece of a band. It lies around the origin. */
export function inkMark(brush: InkStyle["brush"], color: string, width: number): InkLine {
  const reach = isMarker(brush) ? width * .3 : .1;
  return createInkLine([{ x: -reach, y: 0 }, { x: reach, y: 0 }], brush, color, width);
}

/**
 * What the pencil would do where it hovers above the paper: the width and the color of the tool in hand, the eraser as
 * large as it is, and the figures which a tap would take. It never chooses anything. A finger and a mouse do not get
 * it, and it is gone from the moment the pencil lands until the hand has stopped writing.
 *
 * It has to be called before `useInkGestures`: it hears the pencil first, and leaves a clean page to the stroke.
 */
export function useHoverMark(options: {
  canvas: HTMLElement | null; enabled: boolean;
  /** Changes with everything that the mark shows. */
  tool: string;
  ink?: InkLine;
  /** The radius of the eraser, while it is in hand. */
  eraser?: number; ring: RefObject<HTMLElement | null>;
  /** The figures on the page (`Selection.takeable`), for a tool which takes them with a tap, and those it takes at a place. */
  figures(): readonly (readonly Figure[])[];
  takes?(point: OverlayPoint, figures: readonly (readonly Figure[])[]): readonly string[];
  /** The red pointer, while it is in hand: it shines where the pencil hovers, also between two strokes. */
  light?(at?: OverlayPoint): void;
  /** The pencil writes over what is chosen (`useInkGestures`). */
  loose: boolean;
}) {
  const { canvas, enabled, tool, ink, eraser } = options;
  const latest = useRef(options);
  /** Where the figures are drawn. Asked once, until something changes. */
  const known = useRef<ReturnType<typeof options.figures>>(undefined);
  const hide = useRef(() => {});
  /** Settings > Apple Pencil: whether the tool is shown where the pencil hovers. */
  const previews = useRef(true);
  useLayoutEffect(() => { latest.current = options; known.current = undefined; });
  // The tool in hand is another one: its mark comes with the next movement.
  useLayoutEffect(() => () => hide.current(), [tool, ink, eraser]);
  useEffect(() => {
    const preview = (e: Event) => { previews.current = (e as CustomEvent<boolean>).detail; if (!previews.current) hide.current(); };
    window.addEventListener("sigma-hover-preview", preview);
    return () => window.removeEventListener("sigma-hover-preview", preview);
  }, []);

  useEffect(() => {
    if (!canvas || !enabled) return;
    let at: { x: number; y: number } | undefined, frame = 0, timer = 0, writtenAt = -Infinity, down = false;
    const mark = new LiveInk(canvas), marked = new Set<Element>();
    let drawn: InkLine | undefined, ringed = false;
    const outline = (ids: readonly string[]) => {
      const now = new Set<Element>(ids.flatMap(id => shapeElement(canvas, id) ?? []));
      for (const el of marked) if (!now.has(el)) { el.removeAttribute(MARKED); marked.delete(el); }
      for (const el of now) { el.setAttribute(MARKED, ""); marked.add(el); }
    };
    const off = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      at = undefined; known.current = undefined;
      mark.remove(); drawn = undefined;
      latest.current.light?.();
      if (ringed && latest.current.ring.current) latest.current.ring.current.hidden = true;
      ringed = false;
      outline([]);
    };
    const show = () => {
      if (!at) return;
      const { ink, eraser, ring, figures, takes, light } = latest.current, space = canvasSpace(canvas), point = space.point(at.x, at.y);
      if (previews.current && ink) {
        if (drawn !== ink) { mark.show(ink); drawn = ink; }
        mark.moveTo(point);
      }
      if (previews.current && eraser) { placeRing(ring.current, point, eraser, space.scale); ringed = true; }
      if (previews.current) light?.(point);
      outline(takes ? takes(point, known.current ??= figures()) : []);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "pen") return;
      // What is chosen already is moved by the pencil, unless it is loose. Nothing is written there.
      const free = () => { const place = landsOn(canvas, e); return place === "paper" || (place === "frame" && latest.current.loose); };
      const wrote = !latest.current.light && performance.now() - writtenAt < AFTER_MS;
      if (e.buttons || down || wrote || !free()) { if (at) off(); return; }
      at = { x: e.clientX, y: e.clientY };
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(show);
      window.clearTimeout(timer);
      timer = window.setTimeout(off, GONE_MS);
    };
    const press = () => { if (at) off(); };
    const lift = (e: PointerEvent) => { if (e.pointerType === "pen") writtenAt = performance.now(); };
    const writing = (e: Event) => {
      down = (e as CustomEvent<boolean>).detail;
      if (down) press(); else writtenAt = performance.now();
    };
    hide.current = press;
    window.addEventListener("pointermove", move, { capture: true, passive: true });
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("pointerup", lift, true);
    window.addEventListener("pointercancel", lift, true);
    window.addEventListener("sigma-writing", writing);
    return () => {
      off();
      hide.current = () => {};
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointerup", lift, true);
      window.removeEventListener("pointercancel", lift, true);
      window.removeEventListener("sigma-writing", writing);
    };
  }, [canvas, enabled]);
}
