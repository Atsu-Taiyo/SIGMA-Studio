import { useState } from "react";
import { Ban, Palette } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";
import { DEFAULT_SIMPLE_COLORS } from "../ColorPalette";
import type { SelectionToolbarShapeBinding } from "../editor-shell/selection-toolbar/binding";
import { readSharedStrokeColor, readSharedStrokeOpacity, strokeColorPatch } from "../editor-shell/selection-toolbar/model";
import { getSharedOverlayLineSize } from "../editor-shell/overlay-helpers";
import { FIGURE_SIZES } from "./figures";
import { INK_WIDTHS } from "./ink-preferences";
import styles from "./FormatPanel.module.css";
import { ColorButton, WidthButton } from "./InkButtons";

const SIMPLE: readonly string[] = DEFAULT_SIMPLE_COLORS;

/** The colors chosen last. They keep their places while they are seen, so that no button moves away under the finger. */
export function RecentColors({ colors, current, choose }: { colors: readonly string[]; current: string | null; choose(color: string): void }) {
  const t = useT("editor");
  const [shown] = useState(() => {
    const own = current?.toLowerCase();
    return own && /^#[0-9a-f]{6}$/.test(own) && !colors.includes(own) && !SIMPLE.includes(own) ? [own, ...colors] : colors;
  });
  if (!shown.length) return null;
  return <div role="group" aria-label={t("notebook.recentColors")}>{shown.map((value, i) =>
    <ColorButton key={value} value={value} label={`${t("notebook.recentColors")} ${i + 1}`} selected={value === current?.toLowerCase()} choose={() => choose(value)}/>)}</div>;
}

/** The same in a panel, under their name. */
export function Recent(props: Parameters<typeof RecentColors>[0]) {
  const t = useT("editor");
  if (!props.colors.length) return null;
  return <div className={styles.recent}><span>{t("notebook.recentColors")}</span><RecentColors {...props}/></div>;
}

/** The colors for the inside or for the lines of the figures, one press away. All the others are in the panel (`more`). */
export function FigureColors({ kind, shape, recent, more }: { kind: "fill" | "stroke"; shape: SelectionToolbarShapeBinding; recent: readonly string[]; more(): void }) {
  const t = useT("editor"), chrome = useT("chrome");
  const { selection: { selectedShapes, fill, solidEdge }, applyStyle } = shape, inside = kind === "fill";
  const opacity = readSharedStrokeOpacity(selectedShapes), none = inside ? fill.kind === "none" : opacity === 0;
  const current = none ? null : inside ? shape.fillColor : readSharedStrokeColor(selectedShapes);
  const choose = (color: string) => applyStyle(inside ? shape.fillColorPatch(color) : strokeColorPatch(color, opacity));
  const size = getSharedOverlayLineSize(selectedShapes, solidEdge);
  const nothing = chrome(inside ? "shapeStyle.fill.transparent" : "shapeStyle.stroke.transparent");
  return <div className="notebook-action-style">
    <div>
      <Button tone="ghost" iconOnly className="notebook-color" aria-label={nothing} title={nothing} aria-pressed={none} onClick={() => applyStyle(inside ? { fill: "none" } : { strokeOpacity: 0 })}><Ban size={18}/></Button>
      {SIMPLE.map((value, i) => <ColorButton key={value} value={value} label={t("notebook.color", { value: i + 1 })} selected={value === current?.toLowerCase()} choose={() => choose(value)}/>)}
      <Button tone="ghost" iconOnly aria-label={t("notebook.moreColors")} title={t("notebook.moreColors")} onClick={more}><Palette size={18}/></Button>
    </div>
    <div>
      <RecentColors colors={recent} current={current} choose={choose}/>
      {!inside && shape.selection.canStyleLine && <div>{INK_WIDTHS.pen.map((value, i) =>
        <WidthButton key={value} palette="pen" value={value} selected={size === FIGURE_SIZES[i]} choose={() => applyStyle({ size: FIGURE_SIZES[i] })}/>)}</div>}
    </div>
  </div>;
}
