import { useT } from "@/lib/i18n/react";
import { useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import { Palette } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/Button";
import type { Area } from "./figures";
import { INK_COLORS, INK_WIDTHS, type DrawingTool } from "./ink-preferences";
import { placeBar } from "./bar-place";
import { ColorButton, WidthButton } from "./ToolRow";

/** After the page was moved under the actions, they are put right this much later. */
const SETTLED_MS = 120;

/**
 * The actions for a selection. They keep their size at any zoom, and lie close to it on the visible part of the paper
 * without covering it. `panel` is a second row, such as the colors.
 */
export function SelectionBar({ canvas, area, scale, label, panel, under = 0, children }: {
  canvas: HTMLElement; area: Area; scale: number; label: string; panel?: ReactNode; children: ReactNode;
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
      const taken = Array.from(document.querySelectorAll(".notebook-palette:not([hidden])"), other => other.getBoundingClientRect());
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
  return <div ref={bar} className="notebook-actions" data-notebook-control="" role="toolbar" aria-label={label} style={{ transform: `scale(${1 / scale})` }}>
    <div className="notebook-action-row">{children}</div>
    {panel}
  </div>;
}

/** A picture with a short word below it. */
export function BarButton({ label, icon, act, pressed, ref, ...rest }: Omit<ButtonProps, "children" | "tone" | "className" | "onClick"> & {
  label: string; icon: ReactNode; act(): void; pressed?: boolean; ref?: Ref<HTMLButtonElement>;
}) {
  return <Button {...rest} ref={ref} tone="ghost" className="notebook-action" aria-pressed={pressed} onClick={act}>{icon}<span>{label}</span></Button>;
}

/** The colors and the widths for what is chosen, the same ones as for the tool it was made with. */
export function SelectionStyle({ palette, color, step, widths, setColor, setWidth, more }: {
  palette: DrawingTool; color?: string; step?: number; widths: boolean; setColor(value: string): void; setWidth(step: number): void;
  /** All other colors, in the panel. */
  more?: () => void;
}) {
  const t = useT("editor");
  return <div className="notebook-action-style">
    <div>{INK_COLORS[palette].map((value, i) => <ColorButton key={value} value={value} label={t("notebook.color", { value: i + 1 })} selected={value === color} choose={() => setColor(value)}/>)}
      {more && <Button tone="ghost" iconOnly aria-label={t("notebook.moreColors")} title={t("notebook.moreColors")} onClick={more}><Palette size={18}/></Button>}</div>
    {widths && <div>{INK_WIDTHS[palette].map((value, i) => <WidthButton key={value} palette={palette} value={value} selected={i === step} choose={() => setWidth(i)}/>)}</div>}
  </div>;
}
