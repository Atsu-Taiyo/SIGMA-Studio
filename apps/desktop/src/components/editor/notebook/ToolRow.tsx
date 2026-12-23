import { useEffect, useRef, useState, type ReactNode } from "react";
import { AArrowDown, AArrowUp, Bold, ChevronDown, CircleDashed, Highlighter, Italic, Lasso, Pencil, PenLine, PenTool, PanelTop, Palette, ScanLine, Shapes, Sigma, Slash, SlidersHorizontal, SquareDashed, Underline, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";
import { formatFontSize } from "../editor-shell/toolbar-formatting";
import { ToolbarPopover } from "../ToolbarPopover";
import { barWidth, IN_SIGHT, widthsInSight, type BarWidth } from "./bar-items";
import { chooseColor, currentColor, ERASABLE, ERASER_SIZES, INK_COLORS, INK_WIDTHS, paletteOf, type Erasable, type InkChoices, type InkKey, type InkPreferences } from "./ink-preferences";
import { FigureChoices } from "./ToolOptions";
import type { TextFormat } from "./text-format";
import type { TextPage } from "./TextFormatRows";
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

export function ColorButton({ value, label, selected, disabled, choose }: { value: string; label: string; selected: boolean; disabled?: boolean; choose(): void }) {
  return <Button tone="ghost" iconOnly className="notebook-color" disabled={disabled} aria-label={label} title={label}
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
  width: BarWidth; text?: NotebookText;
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
    <Kinds compact={width === "narrow"} items={[["stroke", t("notebook.stroke"), Slash], ["partial", t("notebook.partial"), CircleDashed]] as const}
      value={preferences.eraser} choose={eraser => change({ eraser })}/>
    <i/>
    <EraserSizes preferences={preferences} change={change}/>
    <i/>
    <Erases preferences={preferences} change={change} folded={width === "narrow"}/>
  </div>;
  if (hand === "lasso") return <div className="notebook-row" data-row="lasso">
    <Kinds compact={width === "narrow"} items={[[false, t("notebook.freehand"), Lasso], [true, t("notebook.rectangle"), SquareDashed]] as const}
      value={preferences.rectangle} choose={rectangle => change({ rectangle })}/>
  </div>;
  if (hand === "shape") return <div className="notebook-row" data-row="shape" data-width={width}>
    <FigureChoices preferences={preferences} change={change} more={moreFigures}/>
    <Inks inkKey="shape" preferences={preferences} change={change} width={width}/>
  </div>;
  return text ? <TextRow text={text} width={width}/> : null;
}

export function EraserSizes({ preferences, change }: { preferences: InkPreferences; change: Change }) {
  const t = useT("editor");
  return <>
    {ERASER_SIZES.map(size => <Button key={size} tone="ghost" iconOnly className="notebook-eraser-size" aria-label={t("notebook.eraserSize", { value: size })}
      title={t("notebook.eraserSize", { value: size })} aria-pressed={size === preferences.eraserSize} onClick={() => change({ eraserSize: size })}>
      <span style={{ width: 4 + size * .75, height: 4 + size * .75 }}/></Button>)}
  </>;
}

const ERASABLE_ICONS: Record<Erasable, LucideIcon> = { pen: PenLine, pencil: Pencil, highlighter: Highlighter, tape: ScanLine, shape: Shapes };
/** What the eraser takes, each on or off. In a narrow window they are under one button. */
export function Erases({ preferences, change, folded }: { preferences: InkPreferences; change: Change; folded: boolean }) {
  const t = useT("editor"), labels = useKindLabels();
  const names: Record<Erasable, string> = { pen: t("notebook.pen"), pencil: labels.pencil, highlighter: labels.highlighter, tape: labels.tape, shape: t("notebook.shape") };
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const toggles = <div className="notebook-erases" role="group" aria-label={t("notebook.whatToErase")}>
    {ERASABLE.map(k => { const Icon = ERASABLE_ICONS[k], label = t("notebook.erases", { name: names[k] });
      return <Button key={k} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={label} title={label} aria-pressed={preferences.erases[k]}
        onClick={() => change({ erases: { ...preferences.erases, [k]: !preferences.erases[k] } })}><Icon size={18}/></Button>; })}
  </div>;
  if (!folded) return toggles;
  return <>
    <Button tone="ghost" iconOnly ref={anchor} aria-label={t("notebook.whatToErase")} title={t("notebook.whatToErase")} aria-expanded={open}
      onClick={() => setOpen(!open)}><ChevronDown size={18}/></Button>
    {open && <ToolbarPopover open anchorRef={anchor} onClose={() => setOpen(false)} align="right" ariaLabel={t("notebook.whatToErase")} zIndex={250}>
      <div className="notebook-pop" data-menu="erases" data-notebook-control="">{toggles}</div>
    </ToolbarPopover>}
  </>;
}

/** What the row of the text tool reaches of the editor: the format of the text being written, a formula in it, and the ribbon. */
export interface NotebookText extends TextFormat {
  math(): void;
  /** The whole ribbon of the editor, for everything else. */
  ribbon(): void;
  /** All settings, in a panel beside the text (on the tablet). Without it the other formats are under "more". */
  panel?(page: TextPage, open: (page?: TextPage) => void): ReactNode;
}
/**
 * Size and color in sight; bold, italic, underline and math as well on the tablet, where all the rest is in the panel.
 * The text keeps its selection.
 */
function TextRow({ text: { text, math, ribbon, panel }, width }: { text: NotebookText; width: BarWidth }) {
  const t = useT("editor");
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false), [page, setPage] = useState<TextPage>();
  const colors = INK_COLORS.pen.slice(0, width === "narrow" ? 1 : IN_SIGHT[width].colors === Infinity ? INK_COLORS.pen.length : 6);
  const shown = width === "narrow" ? [text.textColor] : colors, off = !!panel && !text.enabled;
  const size = text.fontSize === null ? "–" : formatFontSize(text.fontSize);
  const color = (value: string) => <ColorButton key={value} value={value} label={t("notebook.color", { value: INK_COLORS.pen.indexOf(value) + 1 })}
    selected={!off && value.toLowerCase() === text.textColor.toLowerCase()} disabled={off} choose={() => text.setTextColor(value)}/>;
  const marks = ([["bold", Bold], ["italic", Italic], ["underline", Underline]] as const).map(([mark, Icon]) =>
    <Button key={mark} tone="ghost" iconOnly className="notebook-kind-icon" disabled={off} aria-label={t(`notebook.${mark}`)} title={t(`notebook.${mark}`)}
      aria-pressed={text[mark]} onClick={() => text.toggleInline(mark)}><Icon size={18}/></Button>);
  const keep = (e: { preventDefault(): void }) => e.preventDefault();
  return <div className="notebook-row" data-row="text" onPointerDown={keep} onMouseDown={keep}>
    <Button tone="ghost" iconOnly disabled={off} aria-label={t("notebook.textSmaller")} title={t("notebook.textSmaller")} onClick={() => text.stepFontSize(-1)}><AArrowDown size={18}/></Button>
    {panel ? <Button tone="ghost" iconOnly className="notebook-text-size" disabled={off} aria-label={`${t("notebook.textSize")} ${size}`} title={t("notebook.textSize")} onClick={() => setPage("size")}>{size}</Button>
      : <span className="notebook-text-size" aria-label={t("notebook.textSize")}>{size}</span>}
    <Button tone="ghost" iconOnly disabled={off} aria-label={t("notebook.textLarger")} title={t("notebook.textLarger")} onClick={() => text.stepFontSize(1)}><AArrowUp size={18}/></Button>
    <i/>
    {shown.map(color)}
    {panel ? <>
      <Button tone="ghost" iconOnly disabled={off} aria-label={t("notebook.moreColors")} title={t("notebook.moreColors")} onClick={() => setPage("color")}><Palette size={18}/></Button>
      <i/>
      {width !== "narrow" && marks}
      <Button tone="ghost" iconOnly aria-label={t("notebook.math")} title={t("notebook.math")} onClick={math}><Sigma size={18}/></Button>
      <Button tone="ghost" className="notebook-kind" aria-pressed={!!page} onClick={() => setPage(page ? undefined : "all")}><SlidersHorizontal size={18}/>{t("notebook.format")}</Button>
      {page && panel(page, setPage)}
    </> : <>
      <Button tone="ghost" iconOnly ref={anchor} aria-label={t("notebook.moreText")} title={t("notebook.moreText")} aria-expanded={open}
        onClick={() => setOpen(!open)}><ChevronDown size={18}/></Button>
      {open && <ToolbarPopover open anchorRef={anchor} onClose={() => setOpen(false)} align="right" ariaLabel={t("notebook.moreText")} zIndex={250}>
        <div className="notebook-pop" data-menu="text" data-notebook-control="" onPointerDown={keep} onMouseDown={keep}>
          <div className="notebook-swatches">{marks}</div>
          {width === "narrow" && <div className="notebook-swatches" data-count={colors.length}>{INK_COLORS.pen.map(color)}</div>}
          <Button tone="ghost" onClick={() => { setOpen(false); math(); }}><Sigma size={18}/>{t("notebook.math")}</Button>
          <Button tone="ghost" onClick={() => { setOpen(false); ribbon(); }}><PanelTop size={18}/>{t("notebook.ribbon")}</Button>
        </div>
      </ToolbarPopover>}
    </>}
  </div>;
}
