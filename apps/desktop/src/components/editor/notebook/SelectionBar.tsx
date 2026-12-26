import { useContext, useLayoutEffect, useRef, useState, type ComponentProps, type ComponentPropsWithRef, type ReactElement, type ReactNode, type Ref } from "react";
import { Button, type ButtonProps } from "@/components/ui/Button";
import { Icon, useIconName } from "@/components/ui/Icon";
import type { NamedIcon } from "@/components/ui/icons";
import { TouchTools } from "../editor-shell/selection-toolbar/controls";
import { EditorToolbarIconButton } from "../EditorToolbar";
import type { Area } from "./figures";
import { placeBar } from "./bar-place";
import { besideDock, ISLANDS_AT_TOP } from "./bottom-room";

/** After the page was moved under the actions, they are put right this much later. */
export const SETTLED_MS = 120;
/** Where a place of the paper is on the screen. */
export function onScreen(canvas: HTMLElement, { left, top, width, height }: Area, scale: number) {
  const paper = canvas.getBoundingClientRect();
  return new DOMRect(paper.left + left * scale, paper.top + top * scale, width * scale, height * scale);
}

/**
 * What floats at a place of the paper, and keeps its size at any zoom. `card`: on the iPad this is the card which the editor
 * of the material has for a selection (`.selection-action-popover--card`), with places as large as a finger: what is in it
 * makes its rows and the lines between them, as there. `bare`: that card for figures, whose pictures follow one another in one
 * row, without words beside them; they are read aloud, and the hints show them (`ToolHints`).
 */
export function BarFrame({ scale, label, bare = false, card = false, touch, panel, children, ...rest }: Omit<ComponentPropsWithRef<"div">, "className" | "style"> & {
  scale: number; label: string; bare?: boolean; card?: boolean; touch: ComponentProps<typeof TouchTools>["value"]; panel?: ReactNode;
}) {
  return <div {...rest} className={bare || card ? "notebook-actions selection-action-popover selection-action-popover--card" : "notebook-actions"} data-bare={bare || undefined}
    data-notebook-control="" role="toolbar" aria-label={label} style={{ transform: `scale(${1 / scale})` }}>
    <TouchTools value={bare || card ? touch : null}>{card ? children : <div className="notebook-action-row">{children}</div>}</TouchTools>
    {panel}
  </div>;
}

/**
 * The actions for a selection. They keep their size at any zoom, and lie close to it on the visible part of the paper
 * without covering it. `panel` is a second row, such as the colors. What opens from it goes away from the selection.
 */
export function SelectionBar({ canvas, area, scale, label, bare = false, gap, panel, children }: {
  canvas: HTMLElement; area: Area; scale: number; label: string; bare?: boolean; gap?: number; panel?: ReactNode; children: ReactNode;
}) {
  const bar = useRef<HTMLDivElement>(null), [side, setSide] = useState<"top" | "bottom">("top");
  const { left, top, width, height } = area;
  useLayoutEffect(() => {
    const el = bar.current!, view = canvas.closest<HTMLElement>(".editor-canvas");
    if (!view) return;
    const place = () => {
      const paper = canvas.getBoundingClientRect(), chosen = onScreen(canvas, { left, top, width, height }, scale);
      const taken = Array.from(document.querySelectorAll(ISLANDS_AT_TOP), other => other.getBoundingClientRect());
      const { left: from, top: under, right, bottom } = besideDock(view.getBoundingClientRect());
      const at = placeBar(chosen, { width: el.offsetWidth, height: el.offsetHeight }, new DOMRect(from, under, right - from, bottom - under), taken, gap);
      el.style.left = (at.left - paper.left) / scale + "px";
      el.style.top = (at.top - paper.top) / scale + "px";
      setSide(at.top + el.offsetHeight / 2 > chosen.top + chosen.height / 2 ? "bottom" : "top");
    };
    place();
    let timer = 0;
    const scrolled = () => { window.clearTimeout(timer); timer = window.setTimeout(place, SETTLED_MS); };
    view.addEventListener("scroll", scrolled, { passive: true });
    window.addEventListener("resize", scrolled);
    // The second row is not equally high for each thing it offers.
    const sized = new ResizeObserver(place);
    sized.observe(el);
    return () => { sized.disconnect(); window.clearTimeout(timer); view.removeEventListener("scroll", scrolled); window.removeEventListener("resize", scrolled); };
  }, [canvas, left, top, width, height, scale, gap]);
  return <BarFrame ref={bar} scale={scale} label={label} bare={bare} panel={panel} touch={{ side, clearOf: () => onScreen(canvas, area, scale) }}>{children}</BarFrame>;
}

/**
 * A picture with a short word below it. On the iPad it is a button of the card, and `round` puts it on a dark circle.
 * `icon`: what it does (`components/ui/icons.ts`), which gives it the picture and the name, or a picture of its own.
 */
export function BarButton({ icon, label, act, pressed, round, ref, ...rest }: Omit<ButtonProps, "children" | "tone" | "className" | "onClick"> & {
  act(): void; pressed?: boolean; round?: boolean; ref?: Ref<HTMLButtonElement>;
} & ({ icon: NamedIcon; label?: string } | { icon: ReactElement; label: string })) {
  const nameOf = useIconName(), touch = useContext(TouchTools);
  if (typeof icon === "string") { label ??= nameOf(icon); icon = <Icon name={icon}/>; }
  if (touch) return <EditorToolbarIconButton {...rest} buttonRef={ref} className="selection-toolbar-button" title={label} aria-label={label}
    active={pressed} aria-pressed={pressed} data-round={round || undefined} onClick={act}>{icon}</EditorToolbarIconButton>;
  return <Button {...rest} ref={ref} tone="ghost" className="notebook-action" aria-pressed={pressed} onClick={act}>{icon}<span>{label}</span></Button>;
}
