import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useIconName } from "@/components/ui/Icon";
import { keepTooltipOnScreen, placeTooltip, TooltipSurface } from "@/components/ui/Tooltip";
import { useT } from "@/lib/i18n/react";
import { INWARD, isUpright, type Dock } from "./island-dock";
import { isLeftHanded } from "./PencilPalette";

/** A tip above a button waits as long as the tips of the rest of the app (DESIGN.md, Tooltips). */
const WAIT_MS = 420;
/** Where the pencil does not hover, a press which stays this long shows the same hint, and does nothing else. */
const HOLD_MS = 500;
/** The finger covers the hint. When it lets go, there is this much time to read it. */
const READ_MS = 1800;
/** A pencil which goes away from the glass does not always say so. One above a button is never this still. */
const GONE_MS = 1500;
/** A hand which rests on the bar beside the pencil shows nothing. */
const PALM_MS = 500;
const MOVED_PX = 10;
/** The bar with its islands, what opens from it, the bar of what is chosen, and the buttons of the list of pages. The arc beside the tip has names of its own. */
const TOOLS = ".notebook-tools, .notebook-pop, .notebook-actions, .notebook-side > :is(header, footer), .notebook-mark, .overlay-table-floating-toolbar";
/** The buttons around the list of notes. Its notes and folders are dragged after a long press. */
export const LIBRARY_BUTTONS = ".tablet-library main > header, .tablet-find, .tablet-brand";
/** These are dragged after a long press, or do something else of their own then. */
const DRAGGED = ".note-tab, .notebook-grip, .notebook-held, [data-held]";
/** The buttons of which the name alone does not say what they do: those with words of their own, and those named as their icon is. */
const OWN_WORDS = ["home", "write", "text"] as const;
const DESCRIBED = ["undo", "redo", "eraser", "lasso", "shape", "ballpoint", "fountain", "pencil", "highlighter", "tape", "pointer", "pointerFading", "pointerLasting", "finger", "colorSheet"] as const;

/**
 * Hints for the tools: their name and what they do, when the pencil (or a pointer) hovers over a button, or after a
 * long press. The buttons stay as they are: what is said comes from their name, or from `data-hint` where the name
 * changes. iPadOS has no tips of its own.
 */
export function ToolHints({ on = TOOLS }: { on?: string }) {
  const t = useT("editor"), nameOf = useIconName();
  const details = useMemo(() => new Map<string, string>([...OWN_WORDS.map(key => [key, t(`notebook.${key}`)] as const), ...DESCRIBED.map(key => [key, nameOf(key)] as const)]
    .flatMap(([key, name]) => [name, key].map(by => [by, t(`notebook.hints.${key}`)] as const))), [t, nameOf]);
  const id = useId();
  const [{ button, pen }, setShown] = useState<{ button?: HTMLElement; pen?: boolean }>({});
  const [position, setPosition] = useState<ReturnType<typeof placeTooltip> | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  const known = useRef(details);
  useLayoutEffect(() => { known.current = details; });

  useEffect(() => {
    let timer = 0, over: HTMLElement | undefined, open: HTMLElement | undefined;
    let press: { x: number; y: number } | undefined, held: HTMLElement | undefined;
    let writing = false, wroteAt = -Infinity;
    const show = (next?: HTMLElement, by?: string) => { open = next?.isConnected ? next : undefined; setShown({ button: open, pen: by === "pen" }); setPosition(null); };
    const after = (ms: number, then: () => void) => { window.clearTimeout(timer); timer = window.setTimeout(then, ms); };
    const hide = () => { window.clearTimeout(timer); press = undefined; if (open) show(); };
    const hinted = (target: EventTarget | null) => {
      const found = target instanceof Element && target.closest(on) ? target.closest<HTMLElement>("button") : null;
      return found && contentOf(found, known.current) ? found : undefined;
    };
    const move = (e: PointerEvent) => {
      if (press) { if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > MOVED_PX) hide(); return; }
      if (e.pointerType === "touch" || e.buttons) return;
      const next = hinted(e.target), same = next === over;
      over = next;
      if (!next) { hide(); return; }
      if (open === next) { after(GONE_MS, hide); return; }
      // From one button to the next there is no wait.
      const by = e.pointerType;
      if (open) { show(next, by); after(GONE_MS, hide); return; }
      if (!same) after(WAIT_MS, () => { show(next, by); after(GONE_MS, hide); });
    };
    const down = (e: PointerEvent) => {
      hide();
      over = held = undefined;
      const on = hinted(e.target);
      if (!on || e.pointerType === "mouse" || on.closest(DRAGGED)) return;
      const palm = () => e.pointerType === "touch" && (writing || performance.now() - wroteAt < PALM_MS);
      if (palm()) return;
      press = { x: e.clientX, y: e.clientY };
      after(HOLD_MS, () => { if (press && !palm()) { held = on; show(on, e.pointerType); } });
    };
    const up = () => { if (!press) return; press = undefined; if (held) after(READ_MS, hide); else window.clearTimeout(timer); };
    // Letting go of a long press is not a tap.
    const click = (e: MouseEvent) => {
      const swallowed = held && e.target instanceof Node && held.contains(e.target);
      held = undefined;
      if (swallowed) { e.preventDefault(); e.stopImmediatePropagation(); }
    };
    const pencil = (e: Event) => { writing = (e as CustomEvent<boolean>).detail; if (!writing) wroteAt = performance.now(); };
    const listeners = [["pointermove", move], ["pointerdown", down], ["pointerup", up], ["pointercancel", hide]] as const;
    for (const [type, handler] of listeners) window.addEventListener(type, handler, true);
    window.addEventListener("click", click, true);
    window.addEventListener("sigma-writing", pencil);
    return () => {
      window.clearTimeout(timer);
      for (const [type, handler] of listeners) window.removeEventListener(type, handler, true);
      window.removeEventListener("click", click, true);
      window.removeEventListener("sigma-writing", pencil);
    };
  }, [on]);

  useLayoutEffect(() => {
    if (!button || !tip.current) return;
    const box = button.getBoundingClientRect(), size = tip.current.getBoundingClientRect();
    // From an island at an edge of the screen it goes over the paper, as what opens there.
    const dock = button.closest(".notebook-berth")?.parentElement!.dataset.dock as Dock | undefined, beside = placeTooltip(box, size, dock && INWARD[dock]);
    // The pencil and the hand cover what lies on their side, and below the tip.
    const clear = dock && isUpright(dock) ? { left: beside.left, top: box.top - size.height } : { left: isLeftHanded() ? box.left : box.right - size.width, top: beside.top };
    setPosition(pen ? { ...beside, ...keepTooltipOnScreen(clear, size) } : beside);
    button.setAttribute("aria-describedby", id);
    return () => button.removeAttribute("aria-describedby");
  }, [button, pen, id]);

  const content = button && contentOf(button, details);
  if (!content) return null;
  return createPortal(<TooltipSurface ref={tip} id={id} label={content.name} detail={content.detail} side={position?.side} position={position}/>, document.body);
}

/** What a button does not say itself. One which shows its name gets only what it does. A name which is hidden where there is little room is not shown. */
function contentOf(button: HTMLElement, details: ReadonlyMap<string, string>): { name: string; detail?: string } | undefined {
  const written = button.innerText.trim(), label = button.getAttribute("aria-label") ?? written;
  const name = button.title || label, detail = details.get(button.dataset.hint ?? label);
  if (!written || button.title && button.title !== written) return name ? { name, detail } : undefined;
  return detail ? { name: detail } : undefined;
}
