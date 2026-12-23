import { useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import type { SigmaDocument } from "@/features/document";
import { toolOf, toolStore, type ToolEvent } from "./tool-state";
import { carryPen } from "./use-ink-gestures";
import { BODY_WRITING, bodyTextAt, caretInBody, FINGER_REACH, runningRegionAt } from "./use-text-boxes";
import type { ScreenPoint } from "./views";

/** A page which scrolled this short a time ago still glides: the finger stops it, and taps nothing. */
const GLIDE_MS = 150;
/** A finger which stays longer rests on the page, or is a hand. */
const TAP_MS = 500;
/** The editor puts the focus back within this time after it drew the text anew or closed a formula. */
const LEAVE_MS = 300;

/** The formula under a tap opens as a press with the text tool opens it, at the place which was tapped. */
function openFormula(x: number, y: number) {
  const under = document.elementsFromPoint(x, y).find(el => el.closest(".page-canvas .ProseMirror .inline-math-node"));
  if (!under) return false;
  for (const type of ["mousedown", "mouseup"]) {
    under.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0, detail: 1, bubbles: true, cancelable: true, composed: true, view: window }));
  }
  return true;
}

/**
 * A finger which taps the text of the body edits it there, whatever tool the pencil has (`visit` in `tool-state.ts`).
 * The editing ends, and the tool is back, when the pencil lands on the paper, when a finger taps beside the text
 * (`useTextBoxes`), or when the keyboard is put away. It has to be called before the hooks which listen to the tools:
 * the pencil which ends the editing is heard here first. A board has no `body`.
 *
 * `tap` is what a tap of a finger does: it tells whether the text there is now being edited. `edit` edits it in any case,
 * with the caret beside a formula there when that is not to be opened.
 */
export function useFingerText({ canvas, doc, enabled, body, act }: {
  canvas: HTMLElement | null; doc: SigmaDocument; enabled: boolean; body: boolean; act(event: ToolEvent): unknown;
}) {
  const latest = useRef({ note: doc.docId, act });
  useLayoutEffect(() => { latest.current = { note: doc.docId, act }; });
  /** The last finger: when it landed, how long it stayed, and whether the page was still all the while. */
  const touch = useRef({ at: -Infinity, stayed: Infinity, still: false });

  useEffect(() => {
    if (!canvas || !enabled) return;
    const surface = canvas.closest<HTMLElement>(".editor-canvas") ?? canvas;
    const store = toolStore();
    const onPaper = (target: EventTarget | null) => target instanceof Element && surface.contains(target) && !target.closest("[data-notebook-control]");
    let scrolledAt = -Infinity, timer = 0;
    /** The last press was on a button of the tools or in a menu. */
    let onControl = false;
    const scrolled = () => { scrolledAt = performance.now(); touch.current.still = false; };
    const down = (e: PointerEvent) => {
      const now = performance.now();
      onControl = !onPaper(e.target);
      if (e.pointerType === "touch") touch.current = { at: now, stayed: Infinity, still: now - scrolledAt > GLIDE_MS };
      const { visit, previous } = store.get();
      if (e.pointerType !== "pen" || !visit || onControl) return;
      // The pencil writes with its own tool from the first point on.
      e.preventDefault();
      e.stopImmediatePropagation();
      carryPen(latest.current.note, toolOf(previous), e);
      flushSync(() => { latest.current.act({ type: "edited" }); });
    };
    const up = (e: PointerEvent) => { if (e.pointerType === "touch") touch.current.stayed = performance.now() - touch.current.at; };
    // The keyboard was put away. A menu or a field of the tools takes the focus as well: the text stays in hand.
    const left = () => {
      window.clearTimeout(timer);
      if (store.get().visit) timer = window.setTimeout(() => {
        if (!onControl && (document.activeElement ?? document.body) === document.body) latest.current.act({ type: "edited" });
      }, LEAVE_MS);
    };
    surface.addEventListener("scroll", scrolled, { passive: true });
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("focusout", left, true);
    return () => {
      window.clearTimeout(timer);
      surface.removeEventListener("scroll", scrolled);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("focusout", left, true);
    };
  }, [canvas, enabled]);

  const edit = ({ x, y }: ScreenPoint, formula = true) => {
    // At once, within the tap: only then the keyboard of the iPad comes up.
    flushSync(() => { act({ type: "edit" }); });
    canvas?.setAttribute(BODY_WRITING, "");
    if (!formula || !openFormula(x, y)) caretInBody(x, y);
  };
  /** `beside`: also when the finger only just missed the text. */
  const tap = (element: Element, { x, y }: ScreenPoint, beside = false): boolean => {
    const { still, stayed } = touch.current;
    if (!canvas || !enabled || !body || !still || stayed > TAP_MS) return false;
    if (runningRegionAt(canvas, { clientX: x, clientY: y }, doc) || !bodyTextAt(element, x, y, beside ? FINGER_REACH : undefined)) return false;
    edit({ x, y });
    return true;
  };
  /** `still`: the page was still when the last finger landed, and all the while it stayed. */
  return { tap, edit, still: () => touch.current.still };
}
