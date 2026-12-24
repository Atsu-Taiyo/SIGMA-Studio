import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Slider } from "@/components/ui/Slider";
import { useT } from "@/lib/i18n/react";
import { ColorPickerDialog } from "../ColorPickerDialog";
import { ToolbarPopover } from "../ToolbarPopover";
import { INK_WIDTHS, WIDTH_RANGE, type DrawingTool } from "./ink-preferences";
import { onToolPress } from "./page-panel";

/** What opens from a button for the inks and the eraser: from the settings of a tool, and from the bar of what is chosen. */
export function InkPopover({ anchorRef, label, right, close, children }: { anchorRef: RefObject<HTMLButtonElement | null>; label: string; right?: boolean; close(): void; children: ReactNode }) {
  const closing = useRef(close);
  useLayoutEffect(() => { closing.current = close; });
  // Written on with this open, the paper takes the stroke, and this closes.
  useEffect(() => onToolPress(() => closing.current()), []);
  return <ToolbarPopover open anchorRef={anchorRef} onClose={close} align={right ? "right" : undefined} ariaLabel={label} zIndex={250}>
    <div className="notebook-pop" data-menu="inks" data-notebook-control="">{children}</div>
  </ToolbarPopover>;
}

/** The slider for a width of a pen or a size of the eraser, and what it is set to. */
export function FineSlider({ range, says, ...slider }: Omit<ComponentProps<typeof Slider>, "min" | "max" | "step"> & { range: { min: number; max: number; step: number }; says: number }) {
  return <div className="notebook-width-fine"><Slider {...range} aria-valuetext={String(says)} {...slider}/><span>{says}</span></div>;
}
/**
 * A width as a line of the color in hand, as thick as on a page in its own size, and the slider for it. A figure has
 * the five `steps` of the pen. `settle` is told when the slider is let go.
 */
export function FineWidth({ palette, steps, width, color, change, settle }: {
  palette: DrawingTool; steps: boolean; width: number; color: string; change(width: number): void; settle?: () => void;
}) {
  const t = useT("editor"), five = INK_WIDTHS.pen;
  return <>
    <div className="notebook-width-line" aria-hidden="true" style={{ height: WIDTH_RANGE[palette].max + 16 }}><span style={{ height: width, background: color }}/></div>
    <FineSlider range={steps ? { min: 0, max: five.length - 1, step: 1 } : WIDTH_RANGE[palette]} value={steps ? five.indexOf(width) : width} says={width} aria-label={t("notebook.fineWidth")}
      onChange={e => { const value = Number(e.currentTarget.value); change(steps ? five[value] : value); }} onPointerUp={settle} onKeyUp={settle} onBlur={settle}/>
  </>;
}

/** All colors, as `children`, and a free one, which begins at `start`. */
export function MoreColors({ start, take, children }: { start: string; take(color: string): void; children: ReactNode }) {
  const t = useT("editor"), [picking, setPicking] = useState(false);
  if (picking) return <ColorPickerDialog color={start} opacity={undefined} side="right" onDraftChange={() => {}} onCancel={() => setPicking(false)} onSubmit={color => take(color.toLowerCase())}/>;
  return <>
    {children}
    <Button tone="ghost" onClick={() => setPicking(true)}><Icon name="color" size={14}/>{t("notebook.freeColor")}</Button>
  </>;
}
