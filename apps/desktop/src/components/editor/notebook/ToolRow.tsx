import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Icon, useIconName } from "@/components/ui/Icon";
import type { NamedIcon } from "@/components/ui/icons";
import { useT } from "@/lib/i18n/react";
import { formatFontSize } from "../editor-shell/toolbar-formatting";
import { ToolbarPopover } from "../ToolbarPopover";
import { barWidth, type BarWidth } from "./bar-items";
import { basicColors, colorsInSight, ERASABLE, ERASER_SIZES, INK_COLORS, INK_WIDTHS, ownColors, paletteOf, widthOf, withWidth, type InkKey, type InkPreferences } from "./ink-preferences";
import { ColorButton, WidthButton } from "./InkButtons";
import { IslandInks } from "./IslandInks";
import { FIRST_FIGURES } from "./figure-tools";
import { foldedGroups, inkSight, textSight, type InkSight } from "./island-room";
import { FigureChoices } from "./ToolOptions";
import type { TextFormat } from "./text-format";
import type { TextPage } from "./TextFormatRows";
import { WRITE_KINDS, type Hand, type WriteKind } from "./tool-state";

type Change = (next: Partial<InkPreferences>) => void;

/** How the eraser rubs out, and how the lasso goes around: each with its picture and name. */
export const ERASER_WAYS = [["stroke", "eraseLine"], ["partial", "erasePart"]] as const satisfies readonly (readonly [InkPreferences["eraser"], NamedIcon])[];
export const LASSO_WAYS = [[false, "freehand"], [true, "rectangle"]] as const satisfies readonly (readonly [boolean, NamedIcon])[];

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

/** Their buttons: the figures needed most, and the one for all others (`FigureChoices`). */
const FIGURES = FIRST_FIGURES.length + 1;
/**
 * What an island shows of an ink in `room`, and how wide it gets with any kind of the same tool. Each kind of "write"
 * shows as many kinds and widths as the one with the most colors: their buttons stay where they are when another kind
 * is taken. `beside`: other buttons at the end, which only the tape has.
 */
export function sightOf(inkKey: InkKey, preferences: InkPreferences, room: number, beside = 0): InkSight & { widest: number } {
  const counts = (key: InkKey) => ({ lead: key === "shape" ? FIGURES : WRITE_KINDS.length, widths: preferences[key].widths.length,
    basic: basicColors(paletteOf(key)).length, colors: ownColors(preferences, paletteOf(key)).length });
  const all = counts(inkKey);
  if (inkKey === "shape") { const sight = inkSight(room, all); return { ...sight, widest: sight.width }; }
  const most = inkSight(room, WRITE_KINDS.map(counts).reduce((one, other) => other.colors > one.colors ? other : one), beside);
  return { ...inkSight(most.width, all, inkKey === "tape" ? beside : 0, most), widest: most.width };
}

/** All widths and colors of a kind (or of the figures) on the bar of the PC. */
function Inks({ inkKey, preferences, change }: { inkKey: InkKey; preferences: InkPreferences; change: Change }) {
  const t = useT("editor"), current = preferences[inkKey], palette = paletteOf(inkKey);
  return <>
    <i/>
    {INK_WIDTHS[palette].map(value => <WidthButton key={value} palette={palette} value={value} selected={value === widthOf(current)}
      choose={() => change({ [inkKey]: withWidth(current, value) })}/>)}
    <i/>
    {INK_COLORS[palette].map((value, i) => <ColorButton key={value} value={value} label={t("notebook.color", { value: i + 1 })}
      selected={value === current.color} choose={() => change({ [inkKey]: { ...current, color: value } })}/>)}
  </>;
}

/** Choices with a picture and a name. In an island the picture only, with the name to read and as a hint. */
function Kinds<T>({ items, value, choose, compact }: { items: readonly (readonly [T, NamedIcon])[]; value: T; choose(value: T): void; compact?: boolean }) {
  const nameOf = useIconName();
  return items.map(([id, name]) => compact
    ? <Button key={name} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={nameOf(name)} title={nameOf(name)}
      aria-pressed={id === value} onClick={() => choose(id)}><Icon name={name} size={18}/></Button>
    : <Button key={name} tone="ghost" className="notebook-kind" aria-pressed={id === value} onClick={() => choose(id)}><Icon name={name} size={18}/>{nameOf(name)}</Button>);
}

/** Buttons which have no room in an island: one with the picture of what is chosen, which opens them. */
function Folded({ label, face, children }: { label: string; face: ReactNode; children(close: () => void): ReactNode }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <Button tone="ghost" iconOnly ref={anchor} className="notebook-folded" aria-label={label} title={label} aria-expanded={open}
      onClick={() => setOpen(!open)}>{face}<Icon name="openDown" size={14}/></Button>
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
  const t = useT("editor"), nameOf = useIconName(), island = room !== undefined;
  if (WRITE_KINDS.includes(hand as WriteKind)) {
    const kind = hand as WriteKind, sight = island ? sightOf(kind, preferences, room, tapes ? 1 : 0) : undefined;
    const kinds = (chosen?: () => void) => WRITE_KINDS.map(k =>
      <Button key={k} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={nameOf(k)} title={nameOf(k)}
        aria-pressed={k === kind} onClick={() => { takeHand(k); chosen?.(); }}><Icon name={k} size={18}/></Button>);
    return <div className="notebook-row" data-row="write">
      {sight?.lead === 1 ? <Folded label={t("notebook.penKind", { name: nameOf(kind) })} face={<Icon name={kind} size={18}/>}>{close => <div className="notebook-swatches">{kinds(close)}</div>}</Folded> : kinds()}
      {sight ? <IslandInks key={kind} inkKey={kind} preferences={preferences} change={change} sight={sight}/> : <Inks inkKey={kind} preferences={preferences} change={change}/>}
      {kind === "tape" && tapes}
    </div>;
  }
  if (hand === "eraser") {
    const [ways, sizes, erases] = island ? foldedGroups(room, [2, ERASER_SIZES.length, ERASABLE.length]) : [];
    const [, way] = ERASER_WAYS.find(([id]) => id === preferences.eraser)!;
    return <div className="notebook-row" data-row="eraser">
      {ways ? <Folded label={`${t("notebook.eraserMode")} ${nameOf(way)}`} face={<Icon name={way} size={18}/>}>{close =>
        <div className="notebook-swatches"><Kinds compact items={ERASER_WAYS} value={preferences.eraser} choose={eraser => { change({ eraser }); close(); }}/></div>}</Folded>
        : <Kinds compact={island} items={ERASER_WAYS} value={preferences.eraser} choose={eraser => change({ eraser })}/>}
      <i/>
      {sizes ? <Folded label={t("notebook.eraserSize", { value: preferences.eraserSize })} face={<EraserSize size={preferences.eraserSize}/>}>{close =>
        <div className="notebook-swatches"><EraserSizes preferences={preferences} change={next => { change(next); close(); }}/></div>}</Folded>
        : <EraserSizes preferences={preferences} change={change}/>}
      <i/>
      <Erases preferences={preferences} change={change} folded={!!erases}/>
    </div>;
  }
  if (hand === "lasso") return <div className="notebook-row" data-row="lasso">
    <Kinds<boolean> compact={island} items={LASSO_WAYS} value={preferences.rectangle} choose={rectangle => change({ rectangle })}/>
  </div>;
  if (hand === "shape") {
    const sight = island ? sightOf("shape", preferences, room) : undefined;
    return <div className="notebook-row" data-row="shape">
      <FigureChoices preferences={preferences} change={change} more={moreFigures} folded={sight?.lead === 1}/>
      {sight ? <IslandInks inkKey="shape" preferences={preferences} change={change} sight={sight}/> : <Inks inkKey="shape" preferences={preferences} change={change}/>}
    </div>;
  }
  return text ? <TextRow text={text} room={room} own={ownColors(preferences, "pen")}/> : null;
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

/** What the eraser takes, each on or off. Where there is no room they are under one button. */
export function Erases({ preferences, change, folded }: { preferences: InkPreferences; change: Change; folded: boolean }) {
  const t = useT("editor"), nameOf = useIconName();
  const toggles = <div className="notebook-erases" role="group" aria-label={nameOf("whatToErase")}>
    {ERASABLE.map(k => { const label = t("notebook.erases", { name: nameOf(k) });
      return <Button key={k} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={label} title={label} aria-pressed={preferences.erases[k]}
        onClick={() => change({ erases: { ...preferences.erases, [k]: !preferences.erases[k] } })}><Icon name={k} size={18}/></Button>; })}
  </div>;
  return folded ? <Folded label={nameOf("whatToErase")} face={<Icon name="whatToErase" size={18}/>}>{() => toggles}</Folded> : toggles;
}

/** What the row of the text tool reaches of the editor: the format of the text being written, a formula in it, and the ribbon. */
export interface NotebookText extends TextFormat {
  math(): void;
  /** The whole ribbon of the editor, for everything else. */
  ribbon(): void;
  /** All settings, in a panel beside the text (on the tablet). Without it the other formats are under "more". */
  panel?: { page?: TextPage; open(page?: TextPage): void; view: ReactNode };
}
/**
 * Size and color in sight; bold, italic, underline and math as well on the tablet, as far as there is room, where all the
 * rest is in the panel. The text keeps its selection.
 */
function TextRow({ text: { text, math, ribbon, panel }, room, own }: { text: NotebookText; room?: number; own: readonly string[] }) {
  const t = useT("editor"), nameOf = useIconName();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false), page = panel?.page, setPage = (next?: TextPage) => panel?.open(next);
  const sight = room === undefined ? undefined : textSight(room, own.length), off = !!panel && !text.enabled;
  const size = text.fontSize === null ? "–" : formatFontSize(text.fontSize);
  const now = text.textColor.toLowerCase();
  const colors = (sight ? colorsInSight(own, now, sight.colors) : INK_COLORS.pen).map(value => <ColorButton key={value} value={value}
    label={t("notebook.color", { value: INK_COLORS.pen.indexOf(value) + 1 || value })} selected={!off && value === now} disabled={off} choose={() => text.setTextColor(value)}/>);
  const marks = (["bold", "italic", "underline"] as const).map(mark =>
    <Button key={mark} tone="ghost" iconOnly className="notebook-kind-icon" disabled={off} aria-label={nameOf(mark)} title={nameOf(mark)}
      aria-pressed={text[mark]} onClick={() => text.toggleInline(mark)}><Icon name={mark} size={18}/></Button>);
  const smaller = <Button tone="ghost" iconOnly disabled={off} aria-label={t("notebook.textSmaller")} title={t("notebook.textSmaller")} onClick={() => text.stepFontSize(-1)}><Icon name="less" size={18}/></Button>;
  const larger = <Button tone="ghost" iconOnly disabled={off} aria-label={t("notebook.textLarger")} title={t("notebook.textLarger")} onClick={() => text.stepFontSize(1)}><Icon name="plus" size={18}/></Button>;
  const keep = (e: { preventDefault(): void }) => e.preventDefault();
  return <div className="notebook-row" data-row="text" onPointerDown={keep} onMouseDown={keep}>{sight ? <>
    {sight.arrows && smaller}
    <Button tone="ghost" iconOnly className="notebook-text-size" disabled={off} aria-label={`${t("notebook.textSize")} ${size}`} title={t("notebook.textSize")} onClick={() => setPage("size")}>{size}</Button>
    {sight.arrows && larger}
    <i/>
    {sight.colors > 0 && colors}
    <Button tone="ghost" iconOnly className={sight.colors ? undefined : "notebook-color"} disabled={off} aria-label={t("notebook.moreColors")} title={t("notebook.moreColors")} onClick={() => setPage("color")}>
      {sight.colors ? <Icon name="color" size={18}/> : <span style={{ background: text.textColor }}/>}</Button>
    <i/>
    {sight.marks && marks}
    {sight.math && <Button tone="ghost" iconOnly aria-label={nameOf("math")} title={nameOf("math")} onClick={math}><Icon name="math" size={18}/></Button>}
    <Button tone="ghost" iconOnly className="notebook-kind-icon" aria-label={nameOf("format")} title={nameOf("format")} aria-pressed={!!page} onClick={() => setPage(page ? undefined : "all")}><Icon name="format" size={18}/></Button>
    {panel?.view}
  </> : <>
    {smaller}
    <span className="notebook-text-size" aria-label={t("notebook.textSize")}>{size}</span>
    {larger}
    <i/>
    {colors}
    <Button tone="ghost" iconOnly ref={anchor} aria-label={t("notebook.moreText")} title={t("notebook.moreText")} aria-expanded={open}
      onClick={() => setOpen(!open)}><Icon name="openDown" size={18}/></Button>
    {open && <ToolbarPopover open anchorRef={anchor} onClose={() => setOpen(false)} align="right" ariaLabel={t("notebook.moreText")} zIndex={250}>
      <div className="notebook-pop" data-menu="text" data-notebook-control="" onPointerDown={keep} onMouseDown={keep}>
        <div className="notebook-swatches">{marks}</div>
        <Button tone="ghost" onClick={() => { setOpen(false); math(); }}><Icon name="math"/>{nameOf("math")}</Button>
        <Button tone="ghost" onClick={() => { setOpen(false); ribbon(); }}><Icon name="ribbon"/>{nameOf("ribbon")}</Button>
      </div>
    </ToolbarPopover>}
  </>}</div>;
}
