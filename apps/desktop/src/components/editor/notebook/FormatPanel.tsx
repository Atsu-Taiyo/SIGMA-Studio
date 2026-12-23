import { useCallback, useLayoutEffect, useRef } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Segmented";
import { useT } from "@/lib/i18n/react";
import { readSharedOpacity, readSharedStrokeColor, readSharedStrokeOpacity, strokeColorPatch } from "../editor-shell/selection-toolbar/model";
import { ArrangeRows, FillPalette, LineEndpointRows, LineStyleRows, OpacityRow, StrokePalette } from "../editor-shell/selection-toolbar/StyleRows";
import { GraphSettingsPanelFrame } from "../GraphSettingsPanel";
import { SHAPE_MENU_ICONS, useShapeMenuLabels } from "../overlay-canvas/context-menu";
import type { placementArea } from "../overlay-canvas/figure-placement";
import { FigurePlacementFields } from "../overlay-canvas/FigurePlacementFields";
import { listShapeMenuItems, shapeMenuItemAction } from "../overlay-canvas/shape-action-menu";
import { Recent } from "./FigureColors";
import type { OverlayShape } from "@/features/document";
import type { FigureFormat } from "./figure-format";
import type { Area } from "./figures";
import styles from "./FormatPanel.module.css";
import { FormatPageHeader, TextFormatRows, type TextPage } from "./TextFormatRows";
import { useBoxSize, type TextFormat } from "./text-format";

export type FormatTab = "text" | "fill" | "stroke" | "arrange";
/** One setting in the place of the rows of a tab. `numbers`: where the figures lie, and how large and how turned they are. */
export type FormatPage = TextPage | "numbers";

export const WIDTH = 340, MIN_WIDTH = 300;
/** The room below the figures which the panel needs at least, where it does not fit beside them. */
const ROOM_PX = 320;
export const EDGE_PX = 16;

/** The parts of the panel which these figures have. */
export const formatTabs = ({ box, controls, shape: { selection: { locked } } }: FigureFormat): FormatTab[] => locked ? ["arrange"] : [
  ...(box ? ["text" as const] : []), ...(controls.has("fill") ? ["fill" as const] : []), ...(controls.has("stroke") || controls.has("lineStyle") ? ["stroke" as const] : []), "arrange",
];

/** What is wide and low on the screen leaves no room for the panel. The page then moves up under it. */
export function makeRoom(canvas: HTMLElement, { left, top, right, bottom }: Record<"left" | "top" | "right" | "bottom", number>) {
  const view = canvas.closest<HTMLElement>(".editor-canvas");
  if (!view) return;
  const beside = Math.max(left, window.innerWidth - right) >= MIN_WIDTH + 2 * EDGE_PX;
  const over = Math.min(bottom + ROOM_PX - (window.visualViewport?.height ?? window.innerHeight), top - view.getBoundingClientRect().top - EDGE_PX);
  if (!beside && over > 0) view.scrollBy({ top: over });
}

/**
 * All settings of the figures which are chosen, in the rows of the editor of the material. It floats beside them and
 * stays open while others are chosen, so that a change is seen at once.
 */
export function FormatPanel({ format, canvas, area, scale, tab, page, show, sheetOf, recent, toolbar, close }: {
  format: FigureFormat; canvas: HTMLElement; area: Area; scale: number;
  /** Opened for more colors (`color`), these are in sight, also where the screen is low. */
  tab: FormatTab; page: FormatPage; show(tab: FormatTab, page?: FormatPage): void; recent: readonly string[]; close(): void;
  /** What the toolbar of the editor knows of a text, for the letters of a box. */
  toolbar?: TextFormat;
  /** The sheet on which figures lie. */
  sheetOf(shapes: OverlayShape[]): ReturnType<typeof placementArea> | undefined;
}) {
  const t = useT("editor"), labels = useShapeMenuLabels();
  const { shape, controls, entries } = format, { selection, applyStyle } = shape, { locked } = selection;
  const tabs = formatTabs(format), open = tabs.includes(tab) ? tab : tabs[0];
  const size = useBoxSize(canvas, open === "text" ? format.box : undefined);
  const names: Record<FormatTab, string> = { text: t("notebook.letters"), fill: t("notebook.fill"), stroke: t("notebook.line"), arrange: t("notebook.arrangement") };
  const anchors = useCallback(() => Array.from(canvas.querySelectorAll<HTMLElement>(".notebook-selection")), [canvas]);
  const place = [area.left, area.top, area.width, area.height, scale].map(Math.round).join(" ");
  useLayoutEffect(() => {
    const paper = canvas.getBoundingClientRect(), left = paper.left + area.left * scale, top = paper.top + area.top * scale;
    makeRoom(canvas, { left, top, right: left + area.width * scale, bottom: top + area.height * scale });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `place` is all of the area.
  }, [canvas, place]);

  const palette = useRef<HTMLDivElement>(null), colors = page === "color";
  // Once it has its place, which it finds after the first drawing.
  useLayoutEffect(() => {
    if (!colors) return;
    const frame = requestAnimationFrame(() => palette.current?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [colors]);

  /** The number being written. Each digit changes the figures, and all of them are one step of undo. */
  const written = useRef<Element>(null);
  const units = format.units.slice(), sheet = open === "arrange" && page === "numbers" && format.place ? sheetOf(units) : undefined;
  const items = listShapeMenuItems(entries).filter(({ id }) => /^(distribute\.|group|ungroup|lock|unlock)/.test(id));
  const strokeOpacity = readSharedStrokeOpacity(selection.selectedShapes);
  return <GraphSettingsPanelFrame shapeId="notebook-format" title={t("notebook.format")} ariaLabel={t("notebook.format")} width={WIDTH} minWidth={MIN_WIDTH}
    fitVisibleViewport anchorElements={anchors} placementKey={place} viewportTop={canvas.closest(".editor-canvas")?.getBoundingClientRect().top} onClose={close}>
    <div className={styles.format} data-notebook-control="">
      {tabs.length > 1 && <Segmented fill role="group" aria-label={t("notebook.format")}>{tabs.map(name =>
        <button key={name} type="button" aria-pressed={name === open} onClick={() => show(name)}>{names[name]}</button>)}</Segmented>}
      {open === "text" && toolbar && <TextFormatRows format={format.text!(toolbar, size)} page={page === "numbers" ? "all" : page} open={next => show("text", next)} recent={recent}/>}
      {open === "fill" && <>
        <Recent colors={recent} current={shape.fillColor} choose={color => applyStyle(shape.fillColorPatch(color))}/>
        <FillPalette shape={shape} className={styles.palette}/>
      </>}
      {open === "stroke" && <>
        {controls.has("lineStyle") && <LineStyleRows shape={shape} disabled={false}/>}
        {controls.has("lineEndpoints") && <LineEndpointRows all shape={shape} disabled={false}/>}
        {controls.has("stroke") && <div ref={palette} className={styles.colors}>
          <Recent colors={recent} current={readSharedStrokeColor(selection.selectedShapes)} choose={color => applyStyle(strokeColorPatch(color, strokeOpacity))}/>
          <StrokePalette shape={shape} className={styles.palette}/>
        </div>}
      </>}
      {sheet && <section className={styles.page} aria-label={labels.placement} onBlur={() => { written.current = null; }}>
        <FormatPageHeader title={labels.placement} back={() => show("arrange")}/>
        <FigurePlacementFields key={units.map(s => s.id).join(" ")} shapes={units} area={sheet} lengthStep={1} angleStep={1} onChange={shapes => {
          const field = document.activeElement instanceof HTMLInputElement ? document.activeElement : null;
          format.place!(shapes, !!field && field === written.current);
          written.current = field;
        }}/>
      </section>}
      {open === "arrange" && !sheet && <>
        <ArrangeRows entries={entries} ids={["order", "align", "rotate"]} shape={shape}/>
        <div className={styles.actions}>{items.map(({ id, disabled }) => {
          if (id === "changeShapeType") return null;
          const Icon = SHAPE_MENU_ICONS[id], action = shapeMenuItemAction(id);
          return <Button key={id} disabled={disabled} onClick={() => {
            if (action.type === "distribute" || action.type === "group" || action.type === "ungroup" || action.type === "toggleLock") shape.request(action);
          }}><Icon size={16} aria-hidden="true"/>{labels[id]}</Button>;
        })}</div>
        {format.place && <Button className={styles.font} onClick={() => show("arrange", "numbers")}><span>{labels.placement}</span><ChevronRight size={16}/></Button>}
        {controls.has("opacity") && <OpacityRow label={labels.opacity} opacity={readSharedOpacity(selection.selectedShapes)} disabled={locked} selected apply={applyStyle} axis="opacity"/>}
      </>}
    </div>
  </GraphSettingsPanelFrame>;
}
