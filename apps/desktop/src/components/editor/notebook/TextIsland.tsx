import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type FocusEvent, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { SigmaAiMark } from "@/components/branding/provider-logos";
import { useT } from "@/lib/i18n/react";
import { ToolDivider, ToolLabelButton, TOOLBAR_ICON_SIZE } from "../editor-shell/selection-toolbar/controls";
import { TextSelectionTools } from "../editor-shell/selection-toolbar/TextSelectionTools";
import { SelectionCommentButton } from "../page-canvas/SelectionActionPopover";
import { besideDock, bottomRoom, ISLANDS_AT_TOP } from "./bottom-room";
import { placeBeside, type Rect } from "./bar-place";
import { problemButtons } from "./problem-signs";
import { keyboardOnScreen, seenBottom } from "./screen-keyboard";
import { BarButton, BarFrame, SETTLED_MS } from "./SelectionBar";
import { heldFormat, type SendFormat, type TextFormat } from "./text-format";
import { TextFormatPanel } from "./TextFormatPanel";
import type { TextPage } from "./TextFormatRows";
import { onceConverted } from "./use-text-boxes";
import { linesAround, selectedLetters, useWrittenFormat, writtenAreas } from "./written-text";

/** What lies over the paper already: the islands below the bar, the tools of a table, and the settings of a header. */
const OTHERS = `${ISLANDS_AT_TOP}, .overlay-table-floating-toolbar, .page-running-options-card`;
/** In a paper narrower than this, the last row of the card has no room beside the first one. */
const NARROW_PX = 300;
/** Where there are fingers, the iPad has a menu of its own for the letters which are selected. */
const touched = () => window.matchMedia("(any-pointer: coarse)").matches;
const meets = (a: Rect, b: Rect) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

/** The paper which is seen above the keyboard, beside the settings of the tool. */
function paperInSight(view: HTMLElement): Rect {
  const { left, top, right, bottom } = besideDock(view.getBoundingClientRect());
  // Its place at the edge of the screen (`bottomRoom`) counts from there, and 8 of it are kept by `placeBeside`.
  return { left, top, width: right - left, height: Math.min(bottom, seenBottom(), window.innerHeight - bottomRoom() + 8) - top };
}

/** What can be done with the letters which are selected, besides their format. */
export interface LetterActions {
  /** Asks SIGMA AI about them. */
  ask(): void;
  /** Left out while a comment is being written, and until it is known where one would go. */
  comment?(): void;
}

/**
 * The format of the text being written, in an island right beside it: the card which the editor of the material has for a
 * selection, with the same tools in the same rows. The last of them, the question and the comment, is there while letters are
 * selected. It lies above the text, or below it where there is no room or where it would hide the text around a box, never on
 * the line which is written; it goes with the paper, and it comes after the text when lines are added, but not with each
 * letter. The text keeps the caret, what is selected and the keyboard whatever is pressed here.
 */
export function TextIsland({ canvas, scale, toolbar, send, around, letters, more, close }: {
  canvas: HTMLElement; scale: number; toolbar: TextFormat; send?: SendFormat;
  /** What stays free as a whole with the text in it: the bubble of a callout. */
  around?(): DOMRect | undefined;
  letters?: LetterActions;
  /** Opens all settings (`TextFormatPanel`), which come in the place of this. */
  more(): void;
  /** Ends the writing, where a tap beside the text does not. */
  close?(): void;
}) {
  const t = useT("editor");
  const { format, selected, back } = useWrittenFormat({ canvas, toolbar, send });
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
      // Out of sight with its line, it comes back with it. So it begins as well, when the caret comes back from a dialog to a line far
      // from there; one which the keyboard covers comes above it soon.
      if (written && line && meets(line, placed ? seen : view.getBoundingClientRect())) {
        const paper = canvas.getBoundingClientRect(), text = document.activeElement, now = beside === text ? el.getBoundingClientRect() : undefined;
        const others = Array.from(document.querySelectorAll(OTHERS), other => other.getBoundingClientRect()).filter(other => other.height);
        const selection = selectedLetters(canvas), dots = problemButtons(canvas).map(button => button.getBoundingClientRect());
        const placeAs = (low: boolean) => {
          el.toggleAttribute("data-low", low);
          const size = { width: el.offsetWidth, height: el.offsetHeight };
          return placeBeside(own ? [own, ...written] : written, size, seen, others, now, [...linesAround(canvas, 2 * size.height), ...dots], selection, !!selection && touched());
        };
        let at = placeAs(false);
        // Where three rows have no place above or below the letters, or none beside the menu of iPadOS, as at some lines over the
        // keyboard in landscape, the last one goes up to the first (`tablet.css`).
        if (at.crowded && seen.width > NARROW_PX) {
          const low = placeAs(true);
          if ((low.crowded ?? 0) < at.crowded) at = low; else el.removeAttribute("data-low");
        }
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
  return <BarFrame ref={bar} scale={scale} label={t("notebook.textFormat")} card data-text="" data-letters={(selected && !!letters) || undefined} onPointerDown={keep} onMouseDown={keep} onFocus={focused}
    touch={{ side, clearOf: () => writtenAreas(canvas)?.at(-1) ?? new DOMRect(), keepFocus: true }}>
    <TextSelectionTools text={format.text} scope="shape" corner={close && <BarButton icon="close" act={close}/>} more={<BarButton icon="more" label={t("notebook.moreText")} act={more}/>}/>
    {selected && letters && <>
      <ToolDivider/>
      <ToolLabelButton label={t("notebook.askSigma")} onClick={letters.ask}><SigmaAiMark size={TOOLBAR_ICON_SIZE}/></ToolLabelButton>
      {letters.comment && <SelectionCommentButton onClick={letters.comment}/>}
    </>}
  </BarFrame>;
}

/**
 * The format of what the text tool writes: in the island beside it, or all settings in the panel, which goes with the writing.
 * What is changed waits for the end of a conversion. `writing`: a text on the paper is written in, and nothing else is in hand.
 */
export function WrittenFormat({ writing, canvas, scale, toolbar, letters, page, open, paragraph }: Pick<ComponentProps<typeof TextIsland>, "canvas" | "scale" | "toolbar" | "letters"> & {
  writing?: string; page?: TextPage; open(page?: TextPage): void; paragraph: ComponentProps<typeof TextFormatPanel>["paragraph"];
}) {
  useEffect(() => { if (!writing) open(undefined); }, [writing, open]);
  if (!writing) return null;
  const held = heldFormat(toolbar, onceConverted);
  return page ? <TextFormatPanel canvas={canvas} toolbar={held} page={page} open={open} close={() => open(undefined)} paragraph={paragraph}/>
    : createPortal(<TextIsland canvas={canvas} scale={scale} toolbar={held} letters={letters} more={() => open("all")}/>, canvas);
}
