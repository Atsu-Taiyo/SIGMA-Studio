import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type FocusEvent, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { useT } from "@/lib/i18n/react";
import { TextSelectionTools } from "../editor-shell/selection-toolbar/TextSelectionTools";
import { besideDock, bottomRoom, ISLANDS_AT_TOP } from "./bottom-room";
import { placeBeside, type Rect } from "./bar-place";
import { keyboardOnScreen, seenBottom } from "./screen-keyboard";
import { BarButton, BarFrame, SETTLED_MS } from "./SelectionBar";
import { heldFormat, type SendFormat, type TextFormat } from "./text-format";
import { TextFormatPanel } from "./TextFormatPanel";
import type { TextPage } from "./TextFormatRows";
import { onceConverted } from "./use-text-boxes";
import { linesAround, useWrittenFormat, writtenAreas } from "./written-text";

/** What lies over the paper already: the islands below the bar, the tools of a table, and the settings of a header. */
const OTHERS = `${ISLANDS_AT_TOP}, .overlay-table-floating-toolbar, .page-running-options-card`;
const meets = (a: Rect, b: Rect) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

/** The paper which is seen above the keyboard, beside the settings of the tool. */
function paperInSight(view: HTMLElement): Rect {
  const { left, top, right, bottom } = besideDock(view.getBoundingClientRect());
  // Its place at the edge of the screen (`bottomRoom`) counts from there, and 8 of it are kept by `placeBeside`.
  return { left, top, width: right - left, height: Math.min(bottom, seenBottom(), window.innerHeight - bottomRoom() + 8) - top };
}

/**
 * The format of the text being written, in an island right beside it: the tools which the card of the editor of the material
 * has for a selection, in the bar which the iPad has for what is chosen (`SelectionBar`). It lies above the text, or below it
 * where there is no room or where it would hide the text around a box, never on the line which is written; it goes with the paper,
 * and it comes after the text when lines are added, but not with each letter. The text keeps the caret, what is selected and the
 * keyboard whatever is pressed here.
 */
export function TextIsland({ canvas, scale, toolbar, send, around, more, close }: {
  canvas: HTMLElement; scale: number; toolbar: TextFormat; send?: SendFormat;
  /** What stays free as a whole with the text in it: the bubble of a callout. */
  around?(): DOMRect | undefined;
  /** Opens all settings (`TextFormatPanel`), which come in the place of this. */
  more(): void;
  /** Ends the writing, where a tap beside the text does not. */
  close?(): void;
}) {
  const t = useT("editor");
  const { format, back } = useWrittenFormat({ canvas, toolbar, send });
  const bar = useRef<HTMLDivElement>(null), look = useRef(around);
  const [side, setSide] = useState<"top" | "bottom">("top");
  useLayoutEffect(() => { look.current = around; });

  useLayoutEffect(() => {
    const el = bar.current!, view = canvas.closest<HTMLElement>(".editor-canvas");
    if (!view) return;
    let placed: "top" | "bottom" | undefined, beside: Element | null = null, converts = false, timer = 0;
    /** Not before it has its place, not beside a formula being written, and not where the words to choose from may lie with an attached keyboard. */
    const show = () => {
      const formula = !!document.activeElement?.closest("math-field"), words = converts && placed === "bottom" && !keyboardOnScreen();
      el.style.visibility = placed && !formula && !words ? "" : "hidden";
    };
    const place = () => {
      window.clearTimeout(timer); timer = 0;
      const own = look.current?.(), written = writtenAreas(canvas), line = written?.at(-1), seen = paperInSight(view);
      // Out of sight with its line, it comes back with it.
      if (written && line && (!placed || meets(line, seen))) {
        const paper = canvas.getBoundingClientRect(), size = { width: el.offsetWidth, height: el.offsetHeight };
        const others = Array.from(document.querySelectorAll(OTHERS), other => other.getBoundingClientRect()).filter(other => other.height);
        const text = document.activeElement, now = beside === text ? el.getBoundingClientRect() : undefined;
        const at = placeBeside(own ? [own, ...written] : written, size, seen, others, now, linesAround(canvas, 2 * size.height));
        el.style.left = (at.left - paper.left) / scale + "px";
        el.style.top = (at.top - paper.top) / scale + "px";
        placed = at.side; beside = text;
        setSide(at.side);
      }
      show();
    };
    const settle = () => { window.clearTimeout(timer); timer = window.setTimeout(place, SETTLED_MS); };
    // While someone types it waits, unless the line comes under it. To another text it goes at once.
    const written = () => {
      const line = writtenAreas(canvas)?.at(-1);
      if (line && (beside !== document.activeElement || meets(line, el.getBoundingClientRect()))) place(); else settle();
    };
    // With the focus alone the caret is not yet where the finger was: beside that place, the island could come under the finger.
    // A conversion does not go along to another text, and its end is not always told.
    const moved = () => { converts = false; show(); settle(); };
    const conversion = (e: Event) => { converts = e.type !== "compositionend"; show(); };
    place();
    const sized = new ResizeObserver(place), screen = window.visualViewport;
    sized.observe(el);
    const events = [[document, "selectionchange", written], [view, "scroll", settle], [window, "resize", settle], [screen, "resize", settle], [screen, "scroll", settle],
      [canvas, "focusin", moved], [canvas, "focusout", show], [window, "compositionstart", conversion], [window, "compositionend", conversion]] as const;
    for (const [target, type, heard] of events) target?.addEventListener(type, heard, { passive: true });
    return () => {
      window.clearTimeout(timer);
      sized.disconnect();
      for (const [target, type, heard] of events) target?.removeEventListener(type, heard);
    };
  }, [canvas, scale]);

  // A press takes nothing from the text. Only the fields of what opens from here, such as the search for a font, are written in,
  // and when they close, the text is written on: the keyboard stays.
  const keep = (e: SyntheticEvent) => { if (!(e.target instanceof Element && e.target.closest("input, textarea, select"))) e.preventDefault(); };
  const focused = (e: FocusEvent) => { if (bar.current?.contains(e.target)) back(); };
  return <BarFrame ref={bar} scale={scale} label={t("notebook.textFormat")} bare data-text="" onPointerDown={keep} onMouseDown={keep} onFocus={focused}
    touch={{ side, clearOf: () => writtenAreas(canvas)?.at(-1) ?? new DOMRect(), keepFocus: true }}>
    <TextSelectionTools text={format.text} scope="shape" more={<>
      <BarButton icon="more" label={t("notebook.moreText")} act={more}/>
      {close && <BarButton icon="close" act={close}/>}
    </>}/>
  </BarFrame>;
}

/**
 * The format of what the text tool writes: in the island beside it, or all settings in the panel, which goes with the writing.
 * What is changed waits for the end of a conversion. `writing`: a text on the paper is written in, and nothing else is in hand.
 */
export function WrittenFormat({ writing, canvas, scale, toolbar, page, open, paragraph }: Pick<ComponentProps<typeof TextIsland>, "canvas" | "scale" | "toolbar"> & {
  writing?: string; page?: TextPage; open(page?: TextPage): void; paragraph: ComponentProps<typeof TextFormatPanel>["paragraph"];
}) {
  useEffect(() => { if (!writing) open(undefined); }, [writing, open]);
  if (!writing) return null;
  const held = heldFormat(toolbar, onceConverted);
  return page ? <TextFormatPanel canvas={canvas} toolbar={held} page={page} open={open} close={() => open(undefined)} paragraph={paragraph}/>
    : createPortal(<TextIsland canvas={canvas} scale={scale} toolbar={held} more={() => open("all")}/>, canvas);
}
