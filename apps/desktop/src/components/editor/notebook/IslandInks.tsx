import { useContext, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { Icon, useIconName } from "@/components/ui/Icon";
import { Menu, MenuContent, MenuItem } from "@/components/ui/Menu";
import { useT } from "@/lib/i18n/react";
import { LineDashRow } from "../editor-shell/selection-toolbar/StyleRows";
import { basicColors, colorsInSight, dropColor, fineWidth, INK_COLORS, ownColors, paletteOf, takeColor, widthOf, type InkKey, type InkPreferences } from "./ink-preferences";
import { AddColorButton, ColorButton, WidthButton } from "./InkButtons";
import { FineWidth, InkPopover, MoreColors } from "./InkChoices";
import { Opens, type Dock } from "./island-dock";
import type { InkSight } from "./island-room";

const HOLD_MS = 500, MOVED_PX = 10;

/**
 * The widths and the colors of a kind in an island: the three widths, the basic colors, those someone added, and "＋".
 *
 * - The width in hand, pressed again, is set finely. The kind of the line of a figure is there as well, below the width as
 *   on the card of what is chosen: with one more button in the island there would be no room for the figures.
 * - "＋" has all colors of the palette and a free one. What is taken there for the first time comes after the others.
 * - An added color which is held down can be replaced or taken away.
 *
 * What has no room in the island is in what opens from it (`inkSight`).
 */
export function IslandInks({ inkKey, preferences, change, sight }: { inkKey: InkKey; preferences: InkPreferences; change(next: Partial<InkPreferences>): void; sight: InkSight }) {
  const t = useT("editor"), nameOf = useIconName();
  const current = preferences[inkKey], palette = paletteOf(inkKey), own = ownColors(preferences, palette);
  const [open, setOpen] = useState<"width" | "color">();
  /** The added color which the next one takes the place of. */
  const [instead, setInstead] = useState<string>();
  const [menu, setMenu] = useState<{ color: string; side: Dock }>();
  const widthAnchor = useRef<HTMLButtonElement>(null), colorAnchor = useRef<HTMLButtonElement>(null), menuAnchor = useRef<HTMLElement>(null);
  const opens = useContext(Opens);
  const press = useRef<{ x: number; y: number; timer: number; held?: boolean }>(undefined);
  useEffect(() => () => window.clearTimeout(press.current?.timer), []);

  const close = () => { setOpen(undefined); setInstead(undefined); };
  const take = (color: string) => { change(takeColor(preferences, inkKey, color, instead)); close(); };
  const setAt = (at: number) => change({ [inkKey]: { ...current, at } });
  const colorName = (color: string) => t("notebook.color", { value: INK_COLORS[palette].indexOf(color) + 1 || color });

  /** Beside the color, which stays in sight: over the paper from the row of the settings, and below it in what opens from there. */
  const openMenu = (color: string, on: Element) => { menuAnchor.current = on.querySelector("button"); setMenu({ color, side: on.closest(".notebook-pop") ? "bottom" : opens }); };
  const letGo = () => window.clearTimeout(press.current?.timer);
  /** Held down, an added color opens its menu. Letting go of it then is not a press. */
  const hold = (color: string) => ({
    onPointerDown(e: PointerEvent) {
      letGo();
      const now: NonNullable<typeof press.current> = { x: e.clientX, y: e.clientY, timer: 0 }, on = e.currentTarget;
      now.timer = window.setTimeout(() => { now.held = true; openMenu(color, on); }, HOLD_MS);
      press.current = now;
    },
    onPointerMove(e: PointerEvent) { const from = press.current; if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > MOVED_PX) letGo(); },
    onPointerUp: letGo, onPointerCancel: letGo,
    onContextMenu(e: MouseEvent) { e.preventDefault(); openMenu(color, e.currentTarget); },
  });
  const swatch = (color: string, choose: () => void) => {
    const button = <ColorButton key={color} value={color} label={colorName(color)} selected={color === current.color} choose={() => { if (press.current?.held) press.current = undefined; else { setMenu(undefined); choose(); } }}/>;
    return basicColors(palette).includes(color) || !own.includes(color) ? button : <span key={color} className="notebook-held" {...hold(color)}>{button}</span>;
  };

  const widths = (anchored?: boolean) => (sight.widths === 1 && anchored ? [current.at] : current.widths.map((_, i) => i)).map(at => <WidthButton key={at} palette={palette} value={current.widths[at]}
    selected={at === current.at} {...(anchored && at === current.at && { ref: widthAnchor, expanded: open === "width" })}
    choose={() => { if (at !== current.at) setAt(at); else if (anchored) setOpen(open === "width" ? undefined : "width"); }}/>);
  const fine = <>
    <FineWidth palette={palette} steps={inkKey === "shape"} width={widthOf(current)} color={current.color} dash={inkKey === "shape" ? preferences.shape.dash : undefined}
      change={width => change({ [inkKey]: fineWidth(current, width) })}/>
    {inkKey === "shape" && <LineDashRow dash={preferences.shape.dash} choose={dash => change({ shape: { ...preferences.shape, dash } })}/>}
  </>;

  const all = [...INK_COLORS[palette], ...own.filter(color => !INK_COLORS[palette].includes(color))], label = t(instead ? "notebook.replaceColor" : "notebook.addColor");
  return <>
    {sight.widths > 0 && <><i/>{widths(true)}</>}
    <i/>
    {colorsInSight(own, current.color, sight.colors).map(color => swatch(color, () => change({ [inkKey]: { ...current, color } })))}
    <AddColorButton ref={colorAnchor} label={t("notebook.addColor")} aria-expanded={open === "color"} onClick={() => { if (open === "color") close(); else setOpen("color"); }}/>
    {open === "width" && sight.widths > 0 && <InkPopover anchorRef={widthAnchor} label={t("notebook.fineWidth")} close={close}>
      {sight.widths === 1 && <div className="notebook-swatches">{widths()}</div>}
      {fine}
    </InkPopover>}
    {open === "color" && <InkPopover anchorRef={colorAnchor} right label={label} close={close}>
      <MoreColors start={instead ?? current.color} take={take}>
        {sight.widths === 0 && !instead && <><div className="notebook-swatches">{widths()}</div>{fine}<hr/></>}
        <div className="notebook-swatches">{all.map(color => swatch(color, () => take(color)))}</div>
      </MoreColors>
    </InkPopover>}
    {menu && <Menu key={menu.color} open onOpenChange={() => setMenu(undefined)} anchorRef={menuAnchor}>
      <MenuContent aria-label={colorName(menu.color)} side={menu.side} className="notebook-menu" data-notebook-control="">
        <MenuItem icon={<Icon name="swap"/>} onSelect={() => { setInstead(menu.color); setOpen("color"); }}>{t("notebook.replace")}</MenuItem>
        <MenuItem danger icon={<Icon name="delete"/>} onSelect={() => change(dropColor(preferences, palette, menu.color))}>{nameOf("delete")}</MenuItem>
      </MenuContent>
    </Menu>}
  </>;
}
