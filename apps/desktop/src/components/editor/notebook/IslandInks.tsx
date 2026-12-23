import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { Palette, Plus, Replace, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ContextMenu, ContextMenuItem } from "@/components/ui/ContextMenu";
import { Slider } from "@/components/ui/Slider";
import { useT } from "@/lib/i18n/react";
import { ColorPickerDialog } from "../ColorPickerDialog";
import { ToolbarPopover } from "../ToolbarPopover";
import { basicColors, colorsInSight, dropColor, fineWidth, INK_COLORS, INK_WIDTHS, ownColors, paletteOf, takeColor, WIDTH_RANGE, widthOf, type InkKey, type InkPreferences } from "./ink-preferences";
import { ColorButton, WidthButton } from "./InkButtons";
import type { InkSight } from "./island-room";

const HOLD_MS = 500, MOVED_PX = 10;
/** A menu opens to the right of its point. It takes this much, and the edge of the window. */
const MENU_PX = 196;

/**
 * The widths and the colors of a kind in an island: the three widths, the basic colors, those someone added, and "＋".
 *
 * - The width in hand, pressed again, is set finely.
 * - "＋" has all colors of the palette and a free one. What is taken there for the first time comes after the others.
 * - An added color which is held down can be replaced or taken away.
 *
 * What has no room in the island is in what opens from it (`inkSight`).
 */
export function IslandInks({ inkKey, preferences, change, sight }: { inkKey: InkKey; preferences: InkPreferences; change(next: Partial<InkPreferences>): void; sight: InkSight }) {
  const t = useT("editor");
  const current = preferences[inkKey], palette = paletteOf(inkKey), own = ownColors(preferences, palette);
  const [open, setOpen] = useState<"width" | "color">(), [picking, setPicking] = useState(false);
  /** The added color which the next one takes the place of. */
  const [instead, setInstead] = useState<string>();
  const [menu, setMenu] = useState<{ color: string; x: number; y: number }>();
  const widthAnchor = useRef<HTMLButtonElement>(null), colorAnchor = useRef<HTMLButtonElement>(null);
  const press = useRef<{ x: number; y: number; timer: number; held?: boolean }>(undefined);
  useEffect(() => () => window.clearTimeout(press.current?.timer), []);

  const close = () => { setOpen(undefined); setPicking(false); setInstead(undefined); };
  const take = (color: string) => { change(takeColor(preferences, inkKey, color, instead)); close(); };
  const setAt = (at: number) => change({ [inkKey]: { ...current, at } });
  const nameOf = (color: string) => t("notebook.color", { value: INK_COLORS[palette].indexOf(color) + 1 || color });

  /** Below the color, which stays in sight. */
  const openMenu = (color: string, on: Element) => { const { left, bottom } = on.getBoundingClientRect(); setMenu({ color, x: Math.max(0, Math.min(left, innerWidth - MENU_PX)), y: bottom }); };
  const letGo = () => window.clearTimeout(press.current?.timer);
  /** Held down, an added color opens its menu. Letting go of it then is not a press. */
  const hold = (color: string) => ({
    onPointerDown(e: PointerEvent) {
      letGo();
      const now: NonNullable<typeof press.current> = { x: e.clientX, y: e.clientY, timer: 0 }, on = e.currentTarget.firstElementChild!;
      now.timer = window.setTimeout(() => { now.held = true; openMenu(color, on); }, HOLD_MS);
      press.current = now;
    },
    onPointerMove(e: PointerEvent) { const from = press.current; if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > MOVED_PX) letGo(); },
    onPointerUp: letGo, onPointerCancel: letGo,
    onContextMenu(e: MouseEvent) { e.preventDefault(); openMenu(color, e.currentTarget.firstElementChild!); },
  });
  const swatch = (color: string, choose: () => void) => {
    const button = <ColorButton key={color} value={color} label={nameOf(color)} selected={color === current.color} choose={() => { if (press.current?.held) press.current = undefined; else choose(); }}/>;
    return basicColors(palette).includes(color) || !own.includes(color) ? button : <span key={color} className="notebook-held" {...hold(color)}>{button}</span>;
  };

  const widths = (anchored?: boolean) => (sight.widths === 1 && anchored ? [current.at] : current.widths.map((_, i) => i)).map(at => <WidthButton key={at} palette={palette} value={current.widths[at]}
    selected={at === current.at} {...(anchored && at === current.at && { ref: widthAnchor, expanded: open === "width" })}
    choose={() => { if (at !== current.at) setAt(at); else if (anchored) setOpen(open === "width" ? undefined : "width"); }}/>);
  /** The width in hand as a line of the color in hand, as thick as on a page in its own size, and the slider for it. */
  const fine = () => {
    const width = widthOf(current), steps = inkKey === "shape" ? INK_WIDTHS.pen : undefined, { min, max, step } = steps ? { min: 0, max: steps.length - 1, step: 1 } : WIDTH_RANGE[palette];
    return <>
      <div className="notebook-width-line" aria-hidden="true" style={{ height: WIDTH_RANGE[palette].max + 16 }}><span style={{ height: width, background: current.color }}/></div>
      <div className="notebook-width-fine">
        <Slider min={min} max={max} step={step} value={steps ? steps.indexOf(width) : width} aria-label={t("notebook.fineWidth")} aria-valuetext={String(width)}
          onChange={e => { const value = Number(e.currentTarget.value); change({ [inkKey]: fineWidth(current, steps ? steps[value] : value) }); }}/>
        <span>{width}</span>
      </div>
    </>;
  };

  const all = [...INK_COLORS[palette], ...own.filter(color => !INK_COLORS[palette].includes(color))], label = t(instead ? "notebook.replaceColor" : "notebook.addColor");
  return <>
    {sight.widths > 0 && <><i/>{widths(true)}</>}
    <i/>
    {colorsInSight(own, current.color, sight.colors).map(color => swatch(color, () => change({ [inkKey]: { ...current, color } })))}
    <Button tone="ghost" iconOnly ref={colorAnchor} className="notebook-add-color" aria-label={t("notebook.addColor")} title={t("notebook.addColor")}
      aria-expanded={open === "color"} onClick={() => { if (open === "color") close(); else setOpen("color"); }}><span><Plus size={14}/></span></Button>
    {open === "width" && sight.widths > 0 && <ToolbarPopover open anchorRef={widthAnchor} onClose={close} ariaLabel={t("notebook.fineWidth")} zIndex={250}>
      <div className="notebook-pop" data-menu="inks" data-notebook-control="">
        {sight.widths === 1 && <div className="notebook-swatches">{widths()}</div>}
        {fine()}
      </div>
    </ToolbarPopover>}
    {open === "color" && <ToolbarPopover open anchorRef={colorAnchor} onClose={close} align="right" ariaLabel={label} zIndex={250}>
      <div className="notebook-pop" data-menu="inks" data-notebook-control="">
        {picking ? <ColorPickerDialog color={instead ?? current.color} opacity={undefined} side="right" onDraftChange={() => {}} onCancel={() => setPicking(false)}
          onSubmit={color => take(color.toLowerCase())}/> : <>
          {sight.widths === 0 && !instead && <><div className="notebook-swatches">{widths()}</div>{fine()}<hr/></>}
          <div className="notebook-swatches">{all.map(color => swatch(color, () => take(color)))}</div>
          <Button tone="ghost" onClick={() => setPicking(true)}><Palette size={18}/>{t("notebook.freeColor")}</Button>
        </>}
      </div>
    </ToolbarPopover>}
    {menu && <ContextMenu point={menu} targetKey={menu.color} aria-label={nameOf(menu.color)} onClose={() => setMenu(undefined)}>
      <ContextMenuItem icon={<Replace size={16}/>} onSelect={() => { setInstead(menu.color); setPicking(false); setOpen("color"); }}>{t("notebook.replace")}</ContextMenuItem>
      <ContextMenuItem danger icon={<Trash2 size={16}/>} onSelect={() => change(dropColor(preferences, palette, menu.color))}>{t("notebook.delete")}</ContextMenuItem>
    </ContextMenu>}
  </>;
}
