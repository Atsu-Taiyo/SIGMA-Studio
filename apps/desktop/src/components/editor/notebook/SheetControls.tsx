import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type Ref, type RefObject } from "react";
import { Button } from "@/components/ui/Button";
import { Icon, useIconName } from "@/components/ui/Icon";
import { Segmented } from "@/components/ui/Segmented";
import { Slider } from "@/components/ui/Slider";
import { useT } from "@/lib/i18n/react";
import { ColorPickerDialog } from "../ColorPickerDialog";
import type { SheetView } from "./ColorSheet";
import { INK_COLORS } from "./ink-preferences";
import { AddColorButton, ColorButton } from "./InkButtons";
import { besidePencil } from "./pencil-down";
import { changeSheet, SHEET_INKS, useSheetPreferences } from "./sheet-preferences";
import { LIFT_MS } from "./use-sheet-touch";

/**
 * The two buttons of the colored sheet, at the end of the bar or as one line of "…" (`named`): its picture takes it out and
 * puts it away with one press, and the arrow beside it opens its settings. Held down while the sheet is out, the picture
 * lifts it until it is let go: the whole sheet has no other place for that.
 */
export function SheetButtons({ out, turn, view, anchor, open, settings, named }: {
  /** It is out on this note. */
  out: boolean; turn(): void; view: RefObject<SheetView | null>;
  /** The settings open at this button. */
  anchor?: Ref<HTMLButtonElement>; open: boolean; settings(): void;
  named?: boolean;
}) {
  const t = useT("editor"), nameOf = useIconName(), { ink } = useSheetPreferences();
  const held = useRef(false), end = useRef(() => {});
  const press = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const { currentTarget: button, pointerId } = e;
    end.current();
    held.current = false;
    if (!out || e.button !== 0 || (e.pointerType === "touch" && besidePencil())) return;
    // A mouse is heard outside of the window as well.
    if (e.pointerType === "mouse") try { button.setPointerCapture(pointerId); } catch { /* It has let go already. */ }
    const lift = (up: boolean) => {
      view.current?.lift(up);
      // The list this is a line of lies over the page as well, and steps aside. It hears no more of the finger then.
      button.closest("[data-toolbar-popover]")?.toggleAttribute("data-aside", up);
    };
    const timer = window.setTimeout(() => { held.current = true; lift(true); }, LIFT_MS);
    const letGo = (e: PointerEvent) => { if (e.pointerId === pointerId) end.current(); };
    end.current = () => {
      end.current = () => {};
      window.clearTimeout(timer);
      if (held.current) lift(false);
      for (const type of ["pointerup", "pointercancel"] as const) window.removeEventListener(type, letGo, true);
    };
    for (const type of ["pointerup", "pointercancel"] as const) window.addEventListener(type, letGo, true);
  };
  /** Letting go of a long press is not a press. */
  const click = (e: ReactMouseEvent) => { if (held.current && e.detail) held.current = false; else turn(); };
  useEffect(() => () => end.current(), []);
  const name = nameOf("colorSheet"), settingsName = t("notebook.sheetSettings");
  const face = out ? { "--sheet-face": `color-mix(in srgb, ${ink} 55%, transparent)` } as CSSProperties : undefined;
  const buttons = <>
    <Button tone="ghost" iconOnly={!named} aria-label={name} title={named ? undefined : name} aria-pressed={out} data-held={out || undefined} style={face}
      onPointerDown={press} onClick={click}>
      <Icon name="colorSheet" size={named ? 16 : 18}/>{named && name}</Button>
    <Button tone="ghost" iconOnly className="notebook-sheet-settings" aria-label={settingsName} title={settingsName}
      ref={anchor} aria-haspopup="dialog" aria-expanded={open} aria-pressed={open} onClick={settings}><Icon name="openDown" size={14}/></Button>
  </>;
  return named ? <div className="notebook-sheet-line">{buttons}</div> : buttons;
}

/** What can be set of the colored sheet, each choice kept at once and seen on the page. `show` brings the sheet to where it is seen. */
export function SheetSettings({ show, view }: { show(): void; view: RefObject<SheetView | null> }) {
  const t = useT("editor"), { mode, ink, density } = useSheetPreferences();
  const [picking, setPicking] = useState(false);
  // A color which was still being made goes with the settings.
  useEffect(() => { const sheet = view; return () => sheet.current?.tint(); }, [view]);
  if (picking) return <ColorPickerDialog color={ink} opacity={undefined} side="right"
    onDraftChange={({ color }) => view.current?.tint(color)} onCancel={() => { view.current?.tint(); setPicking(false); }}
    onSubmit={color => { changeSheet({ ink: color.toLowerCase() }); view.current?.tint(); setPicking(false); }}/>;
  const inks = SHEET_INKS.some(value => value === ink) ? SHEET_INKS : [...SHEET_INKS, ink];
  return <>
    <Segmented role="group" aria-label={t("notebook.sheetMode")} fill>
      {([["full", t("notebook.sheetFull")], ["part", t("notebook.sheetPart")]] as const).map(([kind, name]) =>
        <button key={kind} type="button" aria-pressed={kind === mode} onClick={() => { changeSheet({ mode: kind }); show(); }}>{name}</button>)}
    </Segmented>
    <p>{t(mode === "full" ? "notebook.sheetFullHint" : "notebook.sheetPartHint")}</p>
    <div className="notebook-swatches">
      {inks.map(value => <ColorButton key={value} value={value} label={t("notebook.color", { value: Math.max(0, INK_COLORS.pen.indexOf(value)) + 1 })}
        selected={value === ink} choose={() => changeSheet({ ink: value })}/>)}
      <AddColorButton label={t("notebook.sheetOtherColor")} onClick={() => setPicking(true)}/>
    </div>
    <label>
      <span>{t("notebook.sheetDensity")}</span>
      <Slider min={0} max={100} step={5} value={Math.round(density * 100)} aria-label={t("notebook.sheetDensity")}
        onChange={e => changeSheet({ density: Number(e.currentTarget.value) / 100 })}/>
    </label>
  </>;
}
