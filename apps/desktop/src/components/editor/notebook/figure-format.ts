import type { OverlayAsset, OverlayShape } from "@/features/document";
import { isInk, isOverlayRichTextShape } from "@/features/drawing";
import { DEFAULT_FILL_OPACITY } from "@/lib/fill-opacity";
import { isSvgImageAsset } from "@/lib/svg-to-sigma";
import type { SelectionToolbarShapeBinding } from "../editor-shell/selection-toolbar/binding";
import type { OverlaySolidEdgeSelection } from "../page-overlay-types";
import { canPlaceSelection } from "../overlay-canvas/grouping";
import { buildShapeActionMenu, type FormatControl, type ShapeMenuEntry, type ShapeMenuItemId } from "../overlay-canvas/shape-action-menu";
import { canShapeStyleFill, canShapeStyleLine, canShapeStyleLineEndpoints, canShapeStyleStroke, sharedArrowhead, sharedFill } from "../overlay-canvas/style-patch";
import { chosenUnits, isFigureRequest, type FigureRequest } from "./figure-actions";
import { boxLook, textFormatFor, type TextBox, type TextFormat } from "./text-format";

/** What the settings and the menu of the editor of the material need to know of the figures chosen on the tablet. */
export interface FigureFormat {
  units: readonly OverlayShape[];
  shape: SelectionToolbarShapeBinding;
  /** The settings these figures have. */
  controls: ReadonlySet<FormatControl>;
  /** The menu of the editor of the material for them. */
  entries: readonly ShapeMenuEntry[];
  /** One box of text, whose letters are formatted as a whole. */
  box?: TextBox;
  /** The format of the letters of the box. `toolbar` is what the toolbar knows of a text, `size` how large they are drawn. */
  text?(toolbar: TextFormat, size: TextFormat["written"]): TextFormat;
  /** Puts them where numbers say. Left out where they have no sheet to be measured on. */
  place?(shapes: OverlayShape[], more: boolean): void;
}

export function figureFormat({ chosen, chosenIds, locked, assets, edge, act }: {
  chosen: OverlayShape[]; chosenIds: ReadonlySet<string>; locked: boolean; assets: Record<string, OverlayAsset>; edge?: OverlaySolidEdgeSelection; act(request: FigureRequest): void;
}, colorUsed: (color: string) => void, { board = false, app = false, shelf = false } = {}): FigureFormat | undefined {
  const units = chosenUnits(chosen, chosenIds);
  if (!units.length) return;
  /** The settings go through a group to its members. */
  const own = chosen.filter(s => !isInk(s) && s.type !== "group"), fill = sharedFill(own), solid = fill.kind === "solid" ? fill : undefined;
  const box = units.length === 1 && !locked && isOverlayRichTextShape(units[0]) ? units[0] : undefined;
  const canPlace = !board && canPlaceSelection(chosen, units, new Set());
  const menu = (shapes: readonly OverlayShape[]) => buildShapeActionMenu({
    shapes, locked, policyLocked: false, writable: true, svgConvertible: shapes[0]?.type === "image" && isSvgImageAsset(assets[shapes[0].props.assetId]),
    canSaveAsMaterial: shelf, canExportPdf: app, canPlace,
  });
  return {
    units,
    controls: new Set(menu(own).flatMap(entry => entry.kind === "format" ? entry.controls : entry.kind === "opacity" ? ["opacity" as const] : [])),
    entries: menu(units),
    ...(canPlace && { place: (shapes: OverlayShape[], more: boolean) => act({ type: "place", shapes, more }) }),
    ...(box && { box, text: (toolbar, size) => textFormatFor(toolbar, (command, value) => {
      if ((command === "color" || command === "backgroundColor") && value) colorUsed(value);
      act({ type: "text", command, value });
    }, { ...boxLook(box, toolbar.text.fontFamily), ...size, canBlockStructure: false }) }),
    shape: {
      enabled: true,
      selection: {
        selectedCount: units.length, selectedShapeIds: units.map(s => s.id), selectedShapes: own, selectedAssets: assets,
        locked, hidden: false, grouped: units.some(s => s.type === "group"), canAlign: units.length > 1, canDistribute: units.length > 2,
        canStyleStroke: own.some(canShapeStyleStroke), canStyleFill: own.some(canShapeStyleFill),
        canStyleLine: own.some(canShapeStyleLine), canStyleLineEndpoints: own.some(canShapeStyleLineEndpoints),
        arrowheadStart: sharedArrowhead(own, "start"), arrowheadEnd: sharedArrowhead(own, "end"), fill, solidEdge: edge,
      },
      strokeColor: null,
      fillColor: solid?.fillColor ?? null,
      fillOpacity: solid?.fillOpacity ?? DEFAULT_FILL_OPACITY,
      // As in the editor of the material: a color chosen for a fill which cannot be seen makes it seen.
      fillColorPatch: fillColor => ({ fill: "solid", fillColor, ...(solid?.fillOpacity === 0 && { fillOpacity: DEFAULT_FILL_OPACITY }) }),
      applyStyle: style => {
        const color = style.fillColor ?? style.color;
        if (color) colorUsed(color);
        act({ type: "style", style });
      },
      request: request => { if (isFigureRequest(request)) act(request); },
    },
  };
}

/**
 * The operations of the menu which are offered on the tablet. A new one in the editor of the material stops here until
 * it is decided; `docs/ipad-pc-parity.md` says what is still to come.
 */
export const TABLET_MENU: Record<ShapeMenuItemId, boolean> = {
  group: true, ungroup: true, lock: true, unlock: true, duplicate: true, delete: true, imageCrop: true, imageResetCrop: true, placement: true, changeShapeType: true,
  "arrange.front": true, "arrange.forward": true, "arrange.backward": true, "arrange.back": true,
  "transform.rotateClockwise": true, "transform.rotateCounterclockwise": true, "transform.horizontal": true, "transform.vertical": true,
  "align.left": true, "align.center": true, "align.right": true, "align.top": true, "align.middle": true, "align.bottom": true,
  "distribute.horizontal": true, "distribute.vertical": true,
  // "Edit" opens these.
  graphSettings: false, graph3dSettings: false, chartSettings: false,
  chartFromTable: true, editChemistry: false, graphCrop: true, graphOriginPick: false, graphFillPick: false,
  svgConvert: true, imageReplace: true, imageNaturalSize: true, exportPdf: true, exportSvg: true,
  // "Make a picture" sends all that is seen there, and its window copies as well.
  exportPng: false, copyImage: false,
  saveAsMaterial: true,
};

/** The menu without what the tablet does not have, and without the settings which are in the panel. */
export function tabletMenu(entries: readonly ShapeMenuEntry[]): ShapeMenuEntry[] {
  const kept = entries.filter(entry => entry.kind === "separator" || (entry.kind === "item" ? TABLET_MENU[entry.id]
    : (entry.kind === "submenu" || entry.kind === "grid") && entry.items.some(item => TABLET_MENU[item.id])));
  // A line stands between two groups, and not before the first or after the last.
  return kept.filter((entry, i) => entry.kind !== "separator" || (i > 0 && kept[i - 1].kind !== "separator" && kept.slice(i).some(e => e.kind !== "separator")));
}
