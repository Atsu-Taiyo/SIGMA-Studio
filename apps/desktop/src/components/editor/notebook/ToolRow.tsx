import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Icon, useIconName } from "@/components/ui/Icon";
import type { NamedIcon } from "@/components/ui/icons";
import { useT } from "@/lib/i18n/react";
import { formatFontSize } from "../editor-shell/toolbar-formatting";
import { ToolbarPopover } from "../ToolbarPopover";
import { barWidth, type BarWidth } from "./bar-items";
import { islandsRoom } from "./bottom-room";
import { EraserSettingsButton, EraserSizes, EraserSlider, type EraserSettingsControl } from "./EraserSettings";
import { basicColors, colorsInSight, ERASABLE, INK_COLORS, ownColors, paletteOf, type InkKey, type InkPreferences, type PointerMode } from "./ink-preferences";
import { AddColorButton, ColorButton } from "./InkButtons";
import { AddColor, InkPopover } from "./InkChoices";
import { IslandInks } from "./IslandInks";
import { FIRST_FIGURES } from "./figure-tools";
import { Opens } from "./island-dock";
import { foldedGroups, inkSight, menuTextSight, type InkSight } from "./island-room";
import { onPaperPress } from "./page-panel";
import { FigureChoices, type FigureListControl } from "./ToolOptions";
import type { TextFormat } from "./text-format";
import { WRITE_KINDS, type Hand, type WriteKind } from "./tool-state";
import { REACTION_TEMPLATE } from "@/lib/inline-math-templates";
import { onceConverted } from "./use-text-boxes";

type Change = (next: Partial<InkPreferences>) => void;

/** How the eraser rubs out, how the lasso goes around, and what stays of the light of the red pointer: each with its picture and name. */
export const ERASER_WAYS = [["stroke", "eraseLine"], ["partial", "erasePart"]] as const satisfies readonly (readonly [InkPreferences["eraser"], NamedIcon])[];
export const LASSO_WAYS = [[false, "freehand"], [true, "rectangle"]] as const satisfies readonly (readonly [boolean, NamedIcon])[];
export const POINTER_WAYS = [["dot", "pointerDot"], ["fading", "pointerFading"], ["lasting", "pointerLasting"]] as const satisfies readonly (readonly [PointerMode, NamedIcon])[];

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
 * What a row shows of an ink in `room`, and how wide it gets with any kind of the same tool. Each kind of "write"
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

/** Choices with a picture, and with their name (`named`) or with the name to read and as a hint. */
function Kinds<T>({ items, value, choose, named }: { items: readonly (readonly [T, NamedIcon])[]; value: T; choose(value: T): void; named?: boolean }) {
  const nameOf = useIconName();
  return items.map(([id, name]) => named
    ? <Button key={name} tone="ghost" className="notebook-kind" aria-pressed={id === value} onClick={() => choose(id)}><Icon name={name} size={18}/>{nameOf(name)}</Button>
    : <Button key={name} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={nameOf(name)} title={nameOf(name)}
      aria-pressed={id === value} onClick={() => choose(id)}><Icon name={name} size={18}/></Button>);
}

/** Buttons which have no room: one with the picture of what is chosen, which opens them. */
function Folded({ label, face, children }: { label: string; face: ReactNode; children(close: () => void): ReactNode }) {
  const anchor = useRef<HTMLButtonElement>(null), opens = useContext(Opens);
  const [open, setOpen] = useState(false);
  // Written on with this open, the paper takes the stroke, and this closes.
  useEffect(() => open ? onPaperPress(document.body, () => setOpen(false)) : undefined, [open]);
  return <>
    <Button tone="ghost" iconOnly ref={anchor} className="notebook-folded" aria-label={label} title={label} aria-expanded={open}
      onClick={() => setOpen(!open)}>{face}<Icon name="openDown" size={14}/></Button>
    {open && <ToolbarPopover open anchorRef={anchor} onClose={() => setOpen(false)} placement={opens} within={islandsRoom} ariaLabel={label} zIndex={250}>
      <div className="notebook-pop" data-menu="folded" data-notebook-control="">{children(() => setOpen(false))}</div>
    </ToolbarPopover>}
  </>;
}

/**
 * The row of a tool with ways to choose from. In the bar of the PC they have their names while the row fits in `room`
 * with them. How wide it is then depends on the language, and is seen while they are there. Else it is as in an island.
 */
function WaysRow({ hand, bar, room, children }: { hand: Hand; bar?: boolean; room: number; children(named: boolean): ReactNode }) {
  const t = useT("editor"), row = useRef<HTMLDivElement>(null), [width, setWidth] = useState(0), named = !!bar && width <= room;
  useLayoutEffect(() => { if (named) setWidth(row.current!.offsetWidth); }, [named, t]);
  return <div ref={row} className="notebook-row" data-row={hand}>{children(named)}</div>;
}

/**
 * What belongs to the tool in hand, in an island over the paper of the iPad and in the bar of the PC. For "write" it is
 * the five kinds, as pictures only, then the widths and the colors of the kind in hand. The kinds start at the same place
 * whatever is chosen, so a second tap never lands on another button.
 */
export function ToolRow({ hand, preferences, change, takeHand, figures, room, bar, text, tapes, eraser, trails }: {
  hand: Hand; preferences: InkPreferences; change: Change; takeHand(hand: Hand): void; figures: FigureListControl;
  /** How wide it can be. */
  room: number;
  /** In the bar of the PC: with room for it, the ways of the lasso, of the eraser and of the pointer have their names, and all that can be set of the eraser is in sight. */
  bar?: boolean; text?: NotebookText;
  /** Shows or hides all tapes, where there are some, after the colors of the tape. It takes the room of so many buttons. */
  tapes?: { button: ReactNode; wide: number };
  /** Opens the settings of the eraser, beside its sizes in an island. */
  eraser?: EraserSettingsControl;
  /** Clears the trails of the red pointer, while some lie on the paper for good (`last`). */
  trails?: { last: boolean; clear(): void };
}) {
  const t = useT("editor"), nameOf = useIconName();
  if (WRITE_KINDS.includes(hand as WriteKind)) {
    const kind = hand as WriteKind, sight = sightOf(kind, preferences, room, tapes?.wide);
    const kinds = (chosen?: () => void) => WRITE_KINDS.map(k =>
      <Button key={k} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={nameOf(k)} title={nameOf(k)}
        aria-pressed={k === kind} onClick={() => { takeHand(k); chosen?.(); }}><Icon name={k} size={18}/></Button>);
    return <div className="notebook-row" data-row="write">
      {sight.lead === 1 ? <Folded label={t("notebook.penKind", { name: nameOf(kind) })} face={<Icon name={kind} size={18}/>}>{close => <div className="notebook-swatches">{kinds(close)}</div>}</Folded> : kinds()}
      <IslandInks key={kind} inkKey={kind} preferences={preferences} change={change} sight={sight}/>
      {kind === "tape" && tapes?.button}
    </div>;
  }
  if (hand === "eraser") return <WaysRow key={hand} hand={hand} bar={bar} room={room}>{named => {
    const all = bar && (named || !foldedGroups(room, [ERASER_WAYS.length, preferences.eraserSize.widths.length, ERASABLE.length]).some(Boolean));
    return eraser && !all ? <IslandEraser preferences={preferences} change={change} control={eraser} room={room}/> : <>
      <Kinds named={named} items={ERASER_WAYS} value={preferences.eraser} choose={eraser => change({ eraser })}/>
      <i/>
      <EraserSizes preferences={preferences} change={change}/>
      <i/>
      <Erases preferences={preferences} change={change}/>
    </>;
  }}</WaysRow>;
  if (hand === "lasso") return <WaysRow key={hand} hand={hand} bar={bar} room={room}>{named =>
    <Kinds<boolean> named={named} items={LASSO_WAYS} value={preferences.rectangle} choose={rectangle => change({ rectangle })}/>}</WaysRow>;
  if (hand === "pointer") {
    const ways = (named: boolean, chosen?: () => void) => <Kinds<PointerMode> named={named} items={POINTER_WAYS} value={preferences.pointer} choose={pointer => { change({ pointer }); chosen?.(); }}/>;
    const [, way] = POINTER_WAYS.find(([mode]) => mode === preferences.pointer)!, clear = nameOf("clearTrails");
    // What clears the trails keeps its place while there are none.
    return <WaysRow key={hand} hand={hand} bar={bar} room={room}>{named => <>
      {!named && foldedGroups(room, [POINTER_WAYS.length, 1])[0]
        ? <Folded label={t("notebook.pointerKind", { name: nameOf(way) })} face={<Icon name={way} size={18}/>}>{close => <div className="notebook-swatches">{ways(false, close)}</div>}</Folded> : ways(named)}
      <i/>
      <Button tone="ghost" disabled={!trails?.last} onClick={trails?.clear} {...(named ? { className: "notebook-kind" } : { iconOnly: true, "aria-label": clear, title: clear })}>
        <Icon name="clearTrails" size={18}/>{named && clear}</Button>
    </>}</WaysRow>;
  }
  if (hand === "shape") {
    const sight = sightOf("shape", preferences, room);
    return <div className="notebook-row" data-row="shape">
      <FigureChoices preferences={preferences} change={change} list={figures} folded={sight.lead === 1}/>
      <IslandInks inkKey="shape" preferences={preferences} change={change} sight={sight}/>
    </div>;
  }
  return !text ? null : bar ? <TextRow text={text} room={room} preferences={preferences} change={change}/> : <TextInserts text={text}/>;
}

/**
 * The eraser in an island, or in a narrow bar: its three sizes, and the button for all else that can be set of it. The size
 * in hand, pressed again, is set finely, as the width of a pen is (`IslandInks`). Where the three have no room, they are in what opens then.
 */
function IslandEraser({ preferences, change, control, room }: { preferences: InkPreferences; change: Change; control: EraserSettingsControl; room: number }) {
  const t = useT("editor"), anchor = useRef<HTMLButtonElement>(null), [open, setOpen] = useState(false);
  const [folded] = foldedGroups(room, [preferences.eraserSize.widths.length, 1]);
  return <>
    <EraserSizes preferences={preferences} change={change} folded={folded} fine={{ anchor, open, toggle: () => setOpen(!open) }}/>
    <i/>
    <EraserSettingsButton preferences={preferences} control={control}/>
    {open && <InkPopover anchorRef={anchor} label={t("notebook.fineEraser")} close={() => setOpen(false)}>
      {folded && <div className="notebook-swatches"><EraserSizes preferences={preferences} change={change}/></div>}
      <EraserSlider preferences={preferences} change={change} show={control.show}/>
    </InkPopover>}
  </>;
}

/** What the eraser takes, each on or off, on the bar of the PC. */
function Erases({ preferences, change }: { preferences: InkPreferences; change: Change }) {
  const t = useT("editor"), nameOf = useIconName();
  return <div className="notebook-erases" role="group" aria-label={t("notebook.whatToErase")}>
    {ERASABLE.map(k => { const label = t("notebook.erases", { name: nameOf(k) });
      return <Button key={k} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={label} title={label} aria-pressed={preferences.erases[k]}
        onClick={() => change({ erases: { ...preferences.erases, [k]: !preferences.erases[k] } })}><Icon name={k} size={18}/></Button>; })}
  </div>;
}

/** What the row of the text tool reaches of the editor: the format of the text being written, a formula in it, and the ribbon. */
export interface NotebookText extends TextFormat {
  math(tex?: string): void;
  /** The whole ribbon of the editor, for everything else. */
  ribbon(): void;
}
const keepText = (e: { preventDefault(): void }) => e.preventDefault();
/** In an island over the paper: what the text tool has besides the format, which is right beside the text (`TextIsland`). */
function TextInserts({ text: { math, ribbon } }: { text: NotebookText }) {
  const nameOf = useIconName();
  return <div className="notebook-row" data-row="text" onPointerDown={keepText} onMouseDown={keepText}>{([["math", () => onceConverted(math)], ["reaction", () => onceConverted(() => math(REACTION_TEMPLATE.tex))], ["ribbon", ribbon]] as const).map(([name, act]) =>
    <Button key={name} tone="ghost" iconOnly aria-label={nameOf(name)} title={nameOf(name)} onClick={act}><Icon name={name} size={18}/></Button>)}</div>;
}
/** Size and the colors of the pen in sight in the bar of the PC, and the other formats under "more". The text keeps its selection. */
function TextRow({ text: { text, math, ribbon }, room, preferences, change }: { text: NotebookText; room: number; preferences: InkPreferences; change: Change }) {
  const t = useT("editor"), nameOf = useIconName();
  const anchor = useRef<HTMLButtonElement>(null), addAnchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false), [adding, setAdding] = useState(false);
  const size = text.fontSize === null ? "–" : formatFontSize(text.fontSize);
  const now = text.textColor.toLowerCase();
  // All other colors are beside the row: in them, `keepText` would hold the focus back from what is typed, and a slider still.
  return <><div className="notebook-row" data-row="text" onPointerDown={keepText} onMouseDown={keepText}>
    <Button tone="ghost" iconOnly aria-label={t("notebook.textSmaller")} title={t("notebook.textSmaller")} onClick={() => text.stepFontSize(-1)}><Icon name="less" size={18}/></Button>
    <span className="notebook-text-size" aria-label={t("notebook.textSize")}>{size}</span>
    <Button tone="ghost" iconOnly aria-label={t("notebook.textLarger")} title={t("notebook.textLarger")} onClick={() => text.stepFontSize(1)}><Icon name="plus" size={18}/></Button>
    <i/>
    {colorsInSight(ownColors(preferences, "pen"), now, menuTextSight(room)).map(value => <ColorButton key={value} value={value}
      label={t("notebook.color", { value: INK_COLORS.pen.indexOf(value) + 1 || value })} selected={value === now} choose={() => text.setTextColor(value)}/>)}
    <AddColorButton ref={addAnchor} label={t("notebook.addColor")} aria-expanded={adding} onClick={() => setAdding(!adding)}/>
    <i/>
    <Button tone="ghost" iconOnly ref={anchor} aria-label={t("notebook.moreText")} title={t("notebook.moreText")} aria-expanded={open}
      onClick={() => setOpen(!open)}><Icon name="openDown" size={18}/></Button>
    {open && <ToolbarPopover open anchorRef={anchor} onClose={() => setOpen(false)} align="right" ariaLabel={t("notebook.moreText")} zIndex={250}>
      <div className="notebook-pop" data-menu="text" data-notebook-control="" onPointerDown={keepText} onMouseDown={keepText}>
        <div className="notebook-swatches">{(["bold", "italic", "underline"] as const).map(mark =>
          <Button key={mark} tone="ghost" iconOnly className="notebook-kind-icon" aria-label={nameOf(mark)} title={nameOf(mark)}
            aria-pressed={text[mark]} onClick={() => text.toggleInline(mark)}><Icon name={mark} size={18}/></Button>)}</div>
        <Button tone="ghost" onClick={() => { setOpen(false); math(); }}><Icon name="math"/>{nameOf("math")}</Button>
        <Button tone="ghost" onClick={() => { setOpen(false); math(REACTION_TEMPLATE.tex); }}><Icon name="reaction"/>{nameOf("reaction")}</Button>
        <Button tone="ghost" onClick={() => { setOpen(false); ribbon(); }}><Icon name="ribbon"/>{nameOf("ribbon")}</Button>
      </div>
    </ToolbarPopover>}
  </div>{adding && <AddColor anchorRef={addAnchor} palette="pen" color={now} preferences={preferences} change={change} take={text.setTextColor} close={() => setAdding(false)}/>}</>;
}
