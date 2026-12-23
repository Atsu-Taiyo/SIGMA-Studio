import { useT } from "@/lib/i18n/react";
import { createContext, useContext, useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import { Button, type ButtonProps } from "@/components/ui/Button";
import type { Area } from "./figures";
import { INK_COLORS, INK_WIDTHS, type DrawingTool } from "./ink-preferences";
import { placeBar } from "./bar-place";
import { ColorButton, WidthButton } from "./InkButtons";

/** After the page was moved under the actions, they are put right this much later. */
const SETTLED_MS = 120;
/** Whether the buttons are pictures alone. */
const Bare = createContext(false);

/**
 * The actions for a selection. They keep their size at any zoom, and lie close to it on the visible part of the paper
 * without covering it. `panel` is a second row, such as the colors. `bare`: on the iPad the pictures have no words below
 * them; they are read aloud, and the hints show them (`ToolHints`).
 */
export function SelectionBar({ canvas, area, scale, label, bare = false, panel, under = 0, children }: {
  canvas: HTMLElement; area: Area; scale: number; label: string; bare?: boolean; panel?: ReactNode; children: ReactNode;
  /** What is taken below the selection, on the screen: a grip hangs there. */
  under?: number;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const { left, top, width, height } = area;
  useLayoutEffect(() => {
    const el = bar.current!, view = canvas.closest<HTMLElement>(".editor-canvas");
    if (!view) return;
    const place = () => {
      const paper = canvas.getBoundingClientRect();
      const taken = Array.from(document.querySelectorAll(".notebook-island"), other => other.getBoundingClientRect());
      const at = placeBar({ left: paper.left + left * scale, top: paper.top + top * scale, width: width * scale, height: height * scale + under },
        { width: el.offsetWidth, height: el.offsetHeight }, view.getBoundingClientRect(), taken);
      el.style.left = (at.left - paper.left) / scale + "px";
      el.style.top = (at.top - paper.top) / scale + "px";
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
  }, [canvas, left, top, width, height, scale, under]);
  return <div ref={bar} className="notebook-actions" data-bare={bare || undefined} data-notebook-control="" role="toolbar" aria-label={label} style={{ transform: `scale(${1 / scale})` }}>
    <Bare value={bare}><div className="notebook-action-row">{children}</div></Bare>
    {panel}
  </div>;
}

/** A picture with a short word below it, or alone. `round`: with a circle around it. */
export function BarButton({ label, icon, act, pressed, round, ref, ...rest }: Omit<ButtonProps, "children" | "tone" | "className" | "onClick"> & {
  label: string; icon: ReactNode; act(): void; pressed?: boolean; round?: boolean; ref?: Ref<HTMLButtonElement>;
}) {
  const bare = useContext(Bare), name = rest["aria-label"] ?? label;
  return <Button {...rest} ref={ref} tone="ghost" className="notebook-action" aria-pressed={pressed} onClick={act}
    {...(bare && { iconOnly: true, "aria-label": name, title: name, "data-round": round || undefined })}>{icon}{!bare && <span>{label}</span>}</Button>;
}

/** The colors and the widths for what is chosen, the same ones as for the tool it was made with. The iPad has `ChosenInks`. */
export function SelectionStyle({ palette, color, width, widths, setColor, setWidth }: {
  palette: DrawingTool; color?: string; width?: number; widths: boolean; setColor(value: string): void; setWidth(width: number): void;
}) {
  const t = useT("editor");
  return <div className="notebook-action-style">
    <div>{INK_COLORS[palette].map((value, i) => <ColorButton key={value} value={value} label={t("notebook.color", { value: i + 1 })} selected={value === color} choose={() => setColor(value)}/>)}</div>
    {widths && <div>{INK_WIDTHS[palette].map(value => <WidthButton key={value} palette={palette} value={value} selected={value === width} choose={() => setWidth(value)}/>)}</div>}
  </div>;
}
