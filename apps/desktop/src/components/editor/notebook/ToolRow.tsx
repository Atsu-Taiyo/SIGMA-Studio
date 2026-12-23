import { useEffect, useRef, useState, type ReactNode } from "react";
import { AArrowDown, AArrowUp, Bold, ChevronDown, CircleDashed, Highlighter, Italic, Lasso, ListChecks, Pencil, PenLine, PenTool, PanelTop, Palette, ScanLine, Shapes, Sigma, Slash, SlidersHorizontal, SquareDashed, Underline, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";
import { formatFontSize } from "../editor-shell/toolbar-formatting";
import { ToolbarPopover } from "../ToolbarPopover";
import { barWidth, widthsInSight, type BarWidth } from "./bar-items";
import { chooseColor, currentColor, ERASABLE, ERASER_SIZES, INK_COLORS, INK_WIDTHS, paletteOf, type Erasable, type InkChoices, type InkKey, type InkPreferences } from "./ink-preferences";
import { FIRST_FIGURES } from "./figure-tools";
import { foldedGroups, inkSight, textSight, type InkSight } from "./island-room";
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

/** Their buttons: the figures needed most, and the one for all others (`FigureChoices`). */
const FIGURES = FIRST_FIGURES.length + 1;
/**
 * What an island shows of an ink in `room`, and how wide it gets with any kind of the same tool. Each kind of "write"
 * shows as many kinds and widths as the one with the most colors: their buttons stay where they are when another kind
 * is taken. `beside`: other buttons at the end, which only the tape has.
 */
export function sightOf(inkKey: InkKey, preferences: InkPreferences, room: number, beside = 0): InkSight & { widest: number } {
  const counts = (key: InkKey) => ({ lead: key === "shape" ? FIGURES : WRITE_KINDS.length, widths: INK_WIDTHS[paletteOf(key)].length, colors: preferences[key].colors.length });
  const all = counts(inkKey);
  if (inkKey === "shape") { const sight = inkSight(room, all); return { ...sight, widest: sight.width }; }
  const most = inkSight(room, { ...all, colors: Math.max(...WRITE_KINDS.map(kind => counts(kind).colors)) }, beside);
  return { ...inkSight(most.width, all, inkKey === "tape" ? beside : 0, most), widest: most.width };
}

/** The widths and colors of a kind (or of the figures): those in sight, and the rest under "more". On the PC all are in sight. */
function Inks({ inkKey, preferences, change, sight }: { inkKey: InkKey; preferences: InkPreferences; change: Change; sight?: InkSight }) {
  const t = useT("editor");
  const current = preferences[inkKey], palette = paletteOf(inkKey), all = INK_WIDTHS[palette];
  const set = (next: InkChoices) => change({ [inkKey]: inkKey === "shape" ? { ...preferences.shape, ...next } : next });
  const shownColors = sight?.colors === 1 ? [current.color] : current.colors.slice(0, sight?.colors).map((_, i) => i);
  const shownWidths = sight ? widthsInSight(all, current.width, sight.widths) : all;
  const more = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const colorLabel = (value: string) => t("notebook.color", { value: current.colors.indexOf(value) + 1 });
  const rest = shownColors.length < current.colors.length || shownWidths.length < all.length;
  return <>
    {shownWidths.length > 0 && <i/>}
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

/** Choices with a picture and a name. In an island the picture only, with the name to read and as a hint. */
function Kinds<T>({ items, value, choose, compact }: { items: readonly (readonly [T, string, LucideIcon])[]; value: T; choose(value: T): void; compact?: boolean }) {
  return items.map(([id, label, Icon]) => compact
    ? <Button key={label} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={label} title={label}
      aria-pressed={id === value} onClick={() => choose(id)}><Icon size={18}/></Button>
    : <Button key={label} tone="ghost" className="notebook-kind" aria-pressed={id === value} onClick={() => choose(id)}><Icon size={18}/>{label}</Button>);
}

/** Buttons which have no room in an island: one with the picture of what is chosen, which opens them. */
function Folded({ label, face, children }: { label: string; face: ReactNode; children(close: () => void): ReactNode }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <Button tone="ghost" iconOnly ref={anchor} className="notebook-folded" aria-label={label} title={label} aria-expanded={open}
      onClick={() => setOpen(!open)}>{face}<ChevronDown size={14}/></Button>
    {open && <ToolbarPopover open anchorRef={anchor} onClose={() => setOpen(false)} ariaLabel={label} zIndex={250}>
      <div className="notebook-pop" data-menu="folded" data-notebook-control="">{children(() => setOpen(false))}</div>
    </ToolbarPopover>}
  </>;
}

/**
 * What belongs to the tool in hand. For "write" it is the five kinds, as pictures only, then the widths and the colors
 * of the kind in hand. The kinds start at the same place whatever is chosen, so a second tap never lands on another
 * button.
 */
export function ToolRow({ hand, preferences, change, takeHand, moreFigures, room, text, tapes }: {
  hand: Hand; preferences: InkPreferences; change: Change; takeHand(hand: Hand): void; moreFigures(): void;
  /** In an island over the paper: how wide it can be. On the PC all is in the bar, with names. */
  room?: number; text?: NotebookText;
  /** Shows or hides all tapes, where there are some. It is after the colors of the tape. */
  tapes?: ReactNode;
}) {
  const t = useT("editor"), labels = useKindLabels(), island = room !== undefined;
  if (WRITE_KINDS.includes(hand as WriteKind)) {
    const kind = hand as WriteKind, sight = island ? sightOf(kind, preferences, room, tapes ? 1 : 0) : undefined;
    const kinds = (chosen?: () => void) => WRITE_KINDS.map(k => { const Icon = KIND_ICONS[k];
      return <Button key={k} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={labels[k]} title={labels[k]}
        aria-pressed={k === kind} onClick={() => { takeHand(k); chosen?.(); }}><Icon size={18}/></Button>; });
    const Face = KIND_ICONS[kind];
    return <div className="notebook-row" data-row="write">
      {sight?.lead === 1 ? <Folded label={t("notebook.penKind", { name: labels[kind] })} face={<Face size={18}/>}>{close => <div className="notebook-swatches">{kinds(close)}</div>}</Folded> : kinds()}
      <Inks inkKey={kind} preferences={preferences} change={change} sight={sight}/>
      {kind === "tape" && tapes}
    </div>;
  }
  if (hand === "eraser") {
    const [ways, sizes, erases] = island ? foldedGroups(room, [2, ERASER_SIZES.length, ERASABLE.length]) : [];
    const modes = [["stroke", t("notebook.stroke"), Slash], ["partial", t("notebook.partial"), CircleDashed]] as const;
    const [, mode, Face] = modes.find(([id]) => id === preferences.eraser)!;
    return <div className="notebook-row" data-row="eraser">
      {ways ? <Folded label={`${t("notebook.eraserMode")} ${mode}`} face={<Face size={18}/>}>{close =>
        <div className="notebook-swatches"><Kinds compact items={modes} value={preferences.eraser} choose={eraser => { change({ eraser }); close(); }}/></div>}</Folded>
        : <Kinds compact={island} items={modes} value={preferences.eraser} choose={eraser => change({ eraser })}/>}
      <i/>
      {sizes ? <Folded label={t("notebook.eraserSize", { value: preferences.eraserSize })} face={<EraserSize size={preferences.eraserSize}/>}>{close =>
        <div className="notebook-swatches"><EraserSizes preferences={preferences} change={next => { change(next); close(); }}/></div>}</Folded>
        : <EraserSizes preferences={preferences} change={change}/>}
      <i/>
      <Erases preferences={preferences} change={change} folded={!!erases}/>
    </div>;
  }
  if (hand === "lasso") return <div className="notebook-row" data-row="lasso">
    <Kinds compact={island} items={[[false, t("notebook.freehand"), Lasso], [true, t("notebook.rectangle"), SquareDashed]] as const}
      value={preferences.rectangle} choose={rectangle => change({ rectangle })}/>
  </div>;
  if (hand === "shape") {
    const sight = island ? sightOf("shape", preferences, room) : undefined;
    return <div className="notebook-row" data-row="shape">
      <FigureChoices preferences={preferences} change={change} more={moreFigures} folded={sight?.lead === 1}/>
      <Inks inkKey="shape" preferences={preferences} change={change} sight={sight}/>
    </div>;
  }
  return text ? <TextRow text={text} room={room}/> : null;
}

/** The size of the eraser, drawn as large as it is. */
function EraserSize({ size }: { size: number }) {
  return <span className="notebook-eraser-face" style={{ width: 4 + size * .75, height: 4 + size * .75 }}/>;
}
export function EraserSizes({ preferences, change }: { preferences: InkPreferences; change: Change }) {
  const t = useT("editor");
  return <>
    {ERASER_SIZES.map(size => <Button key={size} tone="ghost" iconOnly className="notebook-eraser-size" aria-label={t("notebook.eraserSize", { value: size })}
      title={t("notebook.eraserSize", { value: size })} aria-pressed={size === preferences.eraserSize} onClick={() => change({ eraserSize: size })}>
      <EraserSize size={size}/></Button>)}
  </>;
}

const ERASABLE_ICONS: Record<Erasable, LucideIcon> = { pen: PenLine, pencil: Pencil, highlighter: Highlighter, tape: ScanLine, shape: Shapes };
/** What the eraser takes, each on or off. Where there is no room they are under one button. */
export function Erases({ preferences, change, folded }: { preferences: InkPreferences; change: Change; folded: boolean }) {
  const t = useT("editor"), labels = useKindLabels();
  const names: Record<Erasable, string> = { pen: t("notebook.pen"), pencil: labels.pencil, highlighter: labels.highlighter, tape: labels.tape, shape: t("notebook.shape") };
  const toggles = <div className="notebook-erases" role="group" aria-label={t("notebook.whatToErase")}>
    {ERASABLE.map(k => { const Icon = ERASABLE_ICONS[k], label = t("notebook.erases", { name: names[k] });
      return <Button key={k} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={label} title={label} aria-pressed={preferences.erases[k]}
        onClick={() => change({ erases: { ...preferences.erases, [k]: !preferences.erases[k] } })}><Icon size={18}/></Button>; })}
  </div>;
  return folded ? <Folded label={t("notebook.whatToErase")} face={<ListChecks size={18}/>}>{() => toggles}</Folded> : toggles;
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
 * Size and color in sight; bold, italic, underline and math as well on the tablet, as far as there is room, where all the
 * rest is in the panel. The text keeps its selection.
 */
function TextRow({ text: { text, math, ribbon, panel }, room }: { text: NotebookText; room?: number }) {
  const t = useT("editor");
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false), [page, setPage] = useState<TextPage>();
  const sight = room === undefined ? undefined : textSight(room, INK_COLORS.pen.length), off = !!panel && !text.enabled;
  const size = text.fontSize === null ? "–" : formatFontSize(text.fontSize);
  const colors = INK_COLORS.pen.slice(0, sight?.colors).map((value, i) => <ColorButton key={value} value={value} label={t("notebook.color", { value: i + 1 })}
    selected={!off && value.toLowerCase() === text.textColor.toLowerCase()} disabled={off} choose={() => text.setTextColor(value)}/>);
  const marks = ([["bold", Bold], ["italic", Italic], ["underline", Underline]] as const).map(([mark, Icon]) =>
    <Button key={mark} tone="ghost" iconOnly className="notebook-kind-icon" disabled={off} aria-label={t(`notebook.${mark}`)} title={t(`notebook.${mark}`)}
      aria-pressed={text[mark]} onClick={() => text.toggleInline(mark)}><Icon size={18}/></Button>);
  const smaller = <Button tone="ghost" iconOnly disabled={off} aria-label={t("notebook.textSmaller")} title={t("notebook.textSmaller")} onClick={() => text.stepFontSize(-1)}><AArrowDown size={18}/></Button>;
  const larger = <Button tone="ghost" iconOnly disabled={off} aria-label={t("notebook.textLarger")} title={t("notebook.textLarger")} onClick={() => text.stepFontSize(1)}><AArrowUp size={18}/></Button>;
  const keep = (e: { preventDefault(): void }) => e.preventDefault();
  return <div className="notebook-row" data-row="text" onPointerDown={keep} onMouseDown={keep}>{sight ? <>
    {sight.arrows && smaller}
    <Button tone="ghost" iconOnly className="notebook-text-size" disabled={off} aria-label={`${t("notebook.textSize")} ${size}`} title={t("notebook.textSize")} onClick={() => setPage("size")}>{size}</Button>
    {sight.arrows && larger}
    <i/>
    {sight.colors > 0 && colors}
    <Button tone="ghost" iconOnly className={sight.colors ? undefined : "notebook-color"} disabled={off} aria-label={t("notebook.moreColors")} title={t("notebook.moreColors")} onClick={() => setPage("color")}>
      {sight.colors ? <Palette size={18}/> : <span style={{ background: text.textColor }}/>}</Button>
    <i/>
    {sight.marks && marks}
    {sight.math && <Button tone="ghost" iconOnly aria-label={t("notebook.math")} title={t("notebook.math")} onClick={math}><Sigma size={18}/></Button>}
    <Button tone="ghost" iconOnly className="notebook-kind-icon" aria-label={t("notebook.format")} title={t("notebook.format")} aria-pressed={!!page} onClick={() => setPage(page ? undefined : "all")}><SlidersHorizontal size={18}/></Button>
    {page && panel?.(page, setPage)}
  </> : <>
    {smaller}
    <span className="notebook-text-size" aria-label={t("notebook.textSize")}>{size}</span>
    {larger}
    <i/>
    {colors}
    <Button tone="ghost" iconOnly ref={anchor} aria-label={t("notebook.moreText")} title={t("notebook.moreText")} aria-expanded={open}
      onClick={() => setOpen(!open)}><ChevronDown size={18}/></Button>
    {open && <ToolbarPopover open anchorRef={anchor} onClose={() => setOpen(false)} align="right" ariaLabel={t("notebook.moreText")} zIndex={250}>
      <div className="notebook-pop" data-menu="text" data-notebook-control="" onPointerDown={keep} onMouseDown={keep}>
        <div className="notebook-swatches">{marks}</div>
        <Button tone="ghost" onClick={() => { setOpen(false); math(); }}><Sigma size={18}/>{t("notebook.math")}</Button>
        <Button tone="ghost" onClick={() => { setOpen(false); ribbon(); }}><PanelTop size={18}/>{t("notebook.ribbon")}</Button>
      </div>
    </ToolbarPopover>}
  </>}</div>;
}
