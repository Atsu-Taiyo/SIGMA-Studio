import { useRef, useState } from "react";
import { Palette, Plus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";
import { addColor, INK_COLORS, ownColors, paletteOf, withWidth, type InkKey, type InkPreferences } from "./ink-preferences";
import { ColorButton, WidthButton } from "./InkButtons";
import { FineWidth, InkPopover, MoreColors } from "./InkChoices";

export interface OwnInks { preferences: InkPreferences; change(next: Partial<InkPreferences>): void }

/**
 * The colors and the widths for what is chosen on the iPad, the same ones as in the island of the kind it was made
 * with (`IslandInks`): "＋" adds to them, and the width it has, pressed again, is set finely. What it has is always
 * among them. A width counts when the slider is let go, as one step of undo.
 */
export function ChosenInks({ inkKey, preferences, change, color, width: exact, widths, setColor, setWidth, more }: OwnInks & {
  inkKey: InkKey; color?: string; width?: number; widths: boolean; setColor(value: string): void; setWidth(value: number): void;
  /** All other colors, in the panel of a text. */
  more?: () => void;
}) {
  const t = useT("editor"), palette = paletteOf(inkKey), own = ownColors(preferences, palette);
  // A stroke which was scaled has any width.
  const width = exact === undefined ? undefined : Math.round(exact * 10) / 10;
  const [open, setOpen] = useState<"width" | "color">(), [draft, setDraft] = useState<number>();
  const widthAnchor = useRef<HTMLButtonElement>(null), colorAnchor = useRef<HTMLButtonElement>(null);
  const colors = color && !own.includes(color) ? [...own, color] : own, all = [...new Set([...INK_COLORS[palette], ...own])];
  const three = width === undefined ? preferences[inkKey].widths : withWidth(preferences[inkKey], width).widths, now = draft ?? width;
  const settle = () => { if (draft !== undefined && draft !== width) setWidth(draft); setDraft(undefined); };
  const close = () => { settle(); setOpen(undefined); };
  const swatch = (value: string, choose: () => void) => <ColorButton key={value} value={value} label={t("notebook.color", { value: INK_COLORS[palette].indexOf(value) + 1 || value })} selected={value === color} choose={choose}/>;
  return <div className="notebook-action-style">
    <div>
      {colors.map(value => swatch(value, () => setColor(value)))}
      {more ? <Button tone="ghost" iconOnly aria-label={t("notebook.moreColors")} title={t("notebook.moreColors")} onClick={more}><Palette size={18}/></Button>
        : <Button tone="ghost" iconOnly ref={colorAnchor} className="notebook-add-color" aria-label={t("notebook.addColor")} title={t("notebook.addColor")}
          aria-expanded={open === "color"} onClick={() => setOpen(open === "color" ? undefined : "color")}><span><Plus size={14}/></span></Button>}
    </div>
    {widths && <div>{three.map((value, i) => <WidthButton key={i} palette={palette} value={value} selected={value === width}
      {...(value === width && { ref: widthAnchor, expanded: open === "width" })} choose={() => { if (value !== width) setWidth(value); else if (open === "width") close(); else setOpen("width"); }}/>)}</div>}
    {open === "width" && now !== undefined && <InkPopover anchorRef={widthAnchor} label={t("notebook.fineWidth")} close={close}>
      <FineWidth palette={palette} steps={inkKey === "shape"} width={now} color={color ?? own[0]} change={setDraft} settle={settle}/>
    </InkPopover>}
    {open === "color" && <InkPopover anchorRef={colorAnchor} right label={t("notebook.addColor")} close={() => setOpen(undefined)}>
      <MoreColors start={color ?? own[0]} take={value => { change(addColor(preferences, palette, value)); setColor(value); setOpen(undefined); }}>
        <div className="notebook-swatches">{all.map(value => swatch(value, () => { change(addColor(preferences, palette, value)); setColor(value); setOpen(undefined); }))}</div>
      </MoreColors>
    </InkPopover>}
  </div>;
}
