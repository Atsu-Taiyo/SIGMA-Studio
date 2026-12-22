import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, CircleDashed, Highlighter, Lasso, Pencil, PenLine, PenTool, ScanLine, Slash, SquareDashed, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";
import { ToolbarPopover } from "../ToolbarPopover";
import { barWidth, IN_SIGHT, widthsInSight, type BarWidth } from "./bar-items";
import { chooseColor, currentColor, INK_WIDTHS, paletteOf, type InkChoices, type InkKey, type InkPreferences } from "./ink-preferences";
import { FigureChoices } from "./ToolOptions";
import { WRITE_KINDS, type Hand, type WriteKind } from "./tool-state";

type Change = (next: Partial<InkPreferences>) => void;

export const KIND_ICONS: Record<WriteKind, LucideIcon> = {
  ballpoint: PenLine, fountain: PenTool, pencil: Pencil, highlighter: Highlighter, tape: ScanLine,
};
export function useKindLabels(): Record<WriteKind, string> {
  const t = useT("editor");
  return { ballpoint: t("notebook.ballpoint"), fountain: t("notebook.fountain"), pencil: t("notebook.pencil"),
    highlighter: t("notebook.highlighter"), tape: t("notebook.tape") };
}

/** The width of the window, kept up to date. */
export function useBarWidth(): BarWidth {
  const read = () => typeof window === "undefined" ? "wide" : barWidth(window.innerWidth);
  const [width, setWidth] = useState<BarWidth>(read);
  useEffect(() => {
    const update = () => setWidth(read());
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return width;
}

export function ColorButton({ value, label, selected, choose }: { value: string; label: string; selected: boolean; choose(): void }) {
  return <Button tone="ghost" iconOnly className="notebook-color" aria-label={label} title={label}
    aria-pressed={selected} onClick={choose}><span style={{ background: value }}/></Button>;
}
export function WidthButton({ palette, value, selected, choose }: { palette: "pen" | "highlighter" | "tape"; value: number; selected: boolean; choose(): void }) {
  const t = useT("editor");
  const height = palette === "pen" ? Math.max(1, value) : Math.max(3, value / 3);
  return <Button tone="ghost" iconOnly className="notebook-size" aria-label={t("notebook.width", { value })}
    aria-pressed={selected} onClick={choose}><span style={{ height: Math.min(8, height) }}/></Button>;
}

/** The widths and colors of a kind (or of the figures): those in sight, and the rest under "more". */
function Inks({ inkKey, preferences, change, width }: { inkKey: InkKey; preferences: InkPreferences; change: Change; width: BarWidth }) {
  const t = useT("editor");
  const current = preferences[inkKey], palette = paletteOf(inkKey), all = INK_WIDTHS[palette];
  const sight = IN_SIGHT[width];
  const set = (next: InkChoices) => change({ [inkKey]: inkKey === "shape" ? { ...preferences.shape, ...next } : next });
  const shownColors = width === "narrow" ? [current.color] : current.colors.slice(0, Math.min(sight.colors, current.colors.length)).map((_, i) => i);
  const shownWidths = widthsInSight(all, current.width, sight.widths);
  const more = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const colorLabel = (value: string) => t("notebook.color", { value: current.colors.indexOf(value) + 1 });
  const rest = shownColors.length < current.colors.length || shownWidths.length < all.length;
  return <>
    <i/>
    {shownWidths.map(value => <WidthButton key={value} palette={palette} value={value} selected={value === current.width}
      choose={() => set({ ...current, width: value })}/>)}
    <i/>
    {shownColors.map(i => <ColorButton key={current.colors[i]} value={current.colors[i]} label={colorLabel(current.colors[i])}
      selected={i === current.color} choose={() => set({ ...current, color: i })}/>)}
    {rest && <Button tone="ghost" iconOnly ref={more} aria-label={t("notebook.moreInks")} title={t("notebook.moreInks")}
      aria-expanded={open} onClick={() => setOpen(!open)}><ChevronDown size={18}/></Button>}
    {open && <ToolbarPopover open anchorRef={more} onClose={() => setOpen(false)} align="right" ariaLabel={t("notebook.moreInks")} zIndex={250}>
      <div className="notebook-pop" data-menu="inks" data-notebook-control="">
        {shownWidths.length < all.length && <div className="notebook-swatches">{all.map(value => <WidthButton key={value} palette={palette} value={value}
          selected={value === current.width} choose={() => set({ ...current, width: value })}/>)}</div>}
        <div className="notebook-swatches" data-count={current.colors.length}>{current.colors.map(value =>
          <ColorButton key={value} value={value} label={colorLabel(value)} selected={value === currentColor(current)}
            choose={() => { set(chooseColor(current, value, shownColors.length === 1 ? current.colors.length : shownColors.length)); setOpen(false); }}/>)}</div>
      </div>
    </ToolbarPopover>}
  </>;
}

/** Choices with a picture and a name; in a narrow window the picture only, with the name to read and as a tip. */
function Kinds<T>({ items, value, choose, compact }: { items: readonly (readonly [T, string, LucideIcon])[]; value: T; choose(value: T): void; compact?: boolean }) {
  return items.map(([id, label, Icon]) => compact
    ? <Button key={label} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={label} title={label}
      aria-pressed={id === value} onClick={() => choose(id)}><Icon size={18}/></Button>
    : <Button key={label} tone="ghost" className="notebook-kind" aria-pressed={id === value} onClick={() => choose(id)}><Icon size={18}/>{label}</Button>);
}

/**
 * The row below the bar: what belongs to the tool in hand. For "write" it is the five kinds, as pictures only,
 * then the widths and the colors of the kind in hand. The kinds start at the same place whatever is chosen, so a
 * second tap never lands on another button.
 */
export function ToolRow({ hand, preferences, change, takeHand, moreFigures, width, text, extra }: {
  hand: Hand; preferences: InkPreferences; change: Change; takeHand(hand: Hand): void; moreFigures(): void;
  width: BarWidth; text: ReactNode;
  /** After the colors, for the kind in hand (the tape shows or hides all tapes). */
  extra?: ReactNode;
}) {
  const t = useT("editor"), labels = useKindLabels();
  if (WRITE_KINDS.includes(hand as WriteKind)) {
    const kind = hand as WriteKind;
    return <div className="notebook-row" data-row="write" data-width={width}>
      {WRITE_KINDS.map(k => { const Icon = KIND_ICONS[k];
        return <Button key={k} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={labels[k]} title={labels[k]}
          aria-pressed={k === kind} onClick={() => takeHand(k)}><Icon size={18}/></Button>; })}
      <Inks inkKey={kind} preferences={preferences} change={change} width={width}/>
      {extra}
    </div>;
  }
  if (hand === "eraser") return <div className="notebook-row" data-row="eraser">
    <Kinds compact={width === "narrow"} items={[["stroke", t("notebook.stroke"), Slash], ["partial", t("notebook.partial"), CircleDashed],
      ["highlight", t("notebook.lightOnly"), Highlighter]] as const} value={preferences.eraser} choose={eraser => change({ eraser })}/>
  </div>;
  if (hand === "lasso") return <div className="notebook-row" data-row="lasso">
    <Kinds compact={width === "narrow"} items={[[false, t("notebook.freehand"), Lasso], [true, t("notebook.rectangle"), SquareDashed]] as const}
      value={preferences.rectangle} choose={rectangle => change({ rectangle })}/>
  </div>;
  if (hand === "shape") return <div className="notebook-row" data-row="shape" data-width={width}>
    <FigureChoices preferences={preferences} change={change} more={moreFigures}/>
    <Inks inkKey="shape" preferences={preferences} change={change} width={width}/>
  </div>;
  return text ? <div className="notebook-row" data-row="text">{text}</div> : null;
}
