import { useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Slider } from "@/components/ui/Slider";
import { useT } from "@/lib/i18n/react";
import type { OverlayDash } from "@/features/document";
import { ColorPickerDialog } from "../ColorPickerDialog";
import { dashToStrokeDasharray } from "../overlay-canvas/render-attrs";
import { ToolbarPopover } from "../ToolbarPopover";
import { islandsRoom } from "./bottom-room";
import { addColor, INK_COLORS, INK_WIDTHS, ownColors, WIDTH_RANGE, type DrawingTool, type InkPreferences } from "./ink-preferences";
import { ColorButton } from "./InkButtons";
import { Opens } from "./island-dock";
import { onToolPress } from "./page-panel";

/** What opens from a button for the inks and the eraser: from the settings of a tool, and from the bar of what is chosen. */
export function InkPopover({ anchorRef, label, right, close, children }: { anchorRef: RefObject<HTMLButtonElement | null>; label: string; right?: boolean; close(): void; children: ReactNode }) {
  const closing = useRef(close);
  useLayoutEffect(() => { closing.current = close; });
  // Written on with this open, the paper takes the stroke, and this closes.
  useEffect(() => onToolPress(() => closing.current()), []);
  return <ToolbarPopover open anchorRef={anchorRef} onClose={close} placement={useContext(Opens)} within={islandsRoom} align={right ? "right" : undefined} ariaLabel={label} zIndex={250}>
    <div className="notebook-pop" data-menu="inks" data-notebook-control="">{children}</div>
  </ToolbarPopover>;
}

/** The slider for a width of a pen or a size of the eraser, and what it is set to. */
export function FineSlider({ range, says, ...slider }: Omit<ComponentProps<typeof Slider>, "min" | "max" | "step"> & { range: { min: number; max: number; step: number }; says: number }) {
  return <div className="notebook-width-fine"><Slider {...range} aria-valuetext={String(says)} {...slider}/><span>{says}</span></div>;
}
/**
 * A width as a line of the color in hand, as thick as on a page in its own size, and the slider for it. A figure has
 * the five `steps` of the pen, and its line is dashed as it is drawn. `settle` is told when the slider is let go.
 */
export function FineWidth({ palette, steps, width, color, dash = "solid", change, settle }: {
  palette: DrawingTool; steps: boolean; width: number; color: string; dash?: OverlayDash; change(width: number): void; settle?: () => void;
}) {
  const t = useT("editor"), five = INK_WIDTHS.pen;
  const [on, off] = dashToStrokeDasharray(dash)?.split(" ").map(Number) ?? [];
  return <>
    <div className="notebook-width-line" aria-hidden="true" style={{ height: WIDTH_RANGE[palette].max + 16 }}>
      <span style={{ height: width, background: on ? `repeating-linear-gradient(90deg, ${color} 0 ${on}px, transparent 0 ${on + off}px)` : color }}/></div>
    <FineSlider range={steps ? { min: 0, max: five.length - 1, step: 1 } : WIDTH_RANGE[palette]} value={steps ? five.indexOf(width) : width} says={width} aria-label={t("notebook.fineWidth")}
      onChange={e => { const value = Number(e.currentTarget.value); change(steps ? five[value] : value); }} onPointerUp={settle} onKeyUp={settle} onBlur={settle}/>
  </>;
}

/** What "＋" after the colors of a text or of what is chosen opens: all colors. What is taken there for the first time comes after the others from then on. */
export function AddColor({ anchorRef, palette, color, preferences, change, take, close }: {
  anchorRef: RefObject<HTMLButtonElement | null>; palette: DrawingTool; color?: string;
  preferences: InkPreferences; change(next: Partial<InkPreferences>): void; take(color: string): void; close(): void;
}) {
  const t = useT("editor"), own = ownColors(preferences, palette);
  const choose = (value: string) => { change(addColor(preferences, palette, value)); take(value); close(); };
  return <InkPopover anchorRef={anchorRef} right label={t("notebook.addColor")} close={close}>
    <MoreColors start={color ?? own[0]} take={choose}>
      <div className="notebook-swatches">{[...new Set([...INK_COLORS[palette], ...own])].map(value =>
        <ColorButton key={value} value={value} label={t("notebook.color", { value: INK_COLORS[palette].indexOf(value) + 1 || value })} selected={value === color} choose={() => choose(value)}/>)}</div>
    </MoreColors>
  </InkPopover>;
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
