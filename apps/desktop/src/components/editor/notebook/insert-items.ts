import { Beaker, Camera, ChartSpline, Cuboid, FlaskConical, Images, Library, Rows3, ScanText, Shapes, Sigma, TableProperties, Video, type LucideIcon } from "lucide-react";
import type { OverlayShape } from "@/features/document";
import { createGraph3DSpecPreset } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { createId } from "@/lib/id";
import { buildInsertShape } from "../overlay-canvas/shapes/create-shape";
import { createTableShapeProps, TABLE_CLICK_CELL } from "../overlay-canvas/shapes/table";
import { createGraphShapeFromPlotBounds, createGraphShapeProps } from "../overlay-canvas/shapes/graph";

/** What an entry of "挿入" can reach when it is chosen. Add to it when a new entry needs more of the note. */
export interface InsertContext {
  /** The note is a whiteboard rather than pages. */
  board: boolean;
  /** Opens the same shape picker as the tool on the bar. */
  chooseShape(): void;
  /**
   * Puts parts on the paper as things of their own, never into the text: their middle at the middle of the paper in
   * sight, one step of undo. The first is chosen afterwards and its settings are opened, as the editor of the
   * material opens them after a part is placed.
   */
  place(shapes: OverlayShape[]): void;
  /** Asks the app for photos: from the library, from the camera, or pages scanned with it. */
  photo(source: "library" | "camera" | "scan"): void;
  /** Asks for the address of a video. */
  video(): void;
  /** Opens the templates of structural formulas, where one is drawn as well. */
  chemistry(): void;
  /** Opens the shelf of materials, or on it only the `apparatus` for experiments. */
  materials(part?: "apparatus"): void;
}
/** One entry of the "挿入" list at the right of the bar. The label is the same text as the same entry on the Mac. */
export interface InsertItem {
  id: string;
  /** `t` reads the `chrome` dictionary, where the menu "挿入" of the editor of the material has its words, and `own` the `editor` one. */
  label: (t: (key: string) => string, own: (key: string) => string) => string;
  icon: LucideIcon;
  /** Left out of the list where it cannot be used (for example on a whiteboard). */
  shown?: (context: Pick<InsertContext, "board">) => boolean;
  run: (context: InsertContext) => void;
}

/** A graph as the editor of the material makes it: the blank axes of its own size (`createGraphShapeProps`). */
export function newGraph(id = createId("overlay_shape")): OverlayShape {
  const { w, h } = createGraphShapeProps("blank");
  return createGraphShapeFromPlotBounds(id, { x: 0, y: 0, w, h }, "blank");
}

/** The size of a 3D figure made without a drag, as the tools of AI make one (`insert_graph3d`). */
export const GRAPH3D_SIZE = { w: 360, h: 280 };

/** A 3D figure as the editor of the material makes it: the solid of revolution its tool starts with. */
export function newGraph3D(id = createId("overlay_shape")): OverlayShape {
  const spec = createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createCurrentLocaleTranslator("shape")));
  return { id, type: "graph3dShape", x: 0, y: 0, rotation: 0, props: { ...GRAPH3D_SIZE, spec } };
}

/** A click of the table tool, or the existing variation template with its own size. */
export function newTable(variation: boolean, id = createId("overlay_shape")) {
  const origin = { x: 0, y: 0 };
  const template = variation ? createTableShapeProps("variation") : undefined;
  const shape = buildInsertShape({ kind: "insert", command: "table", ...(template
    ? { table: template.table, tableSize: { w: template.w, h: template.h } } : { tableCellSize: TABLE_CLICK_CELL }) }, origin, origin, id);
  if (shape?.type !== "tableShape") throw new Error("Expected a table");
  return shape;
}

/** The desktop text tool's box with a single inline formula, outside the body. */
export function newFormula(id = createId("overlay_shape")) {
  const origin = { x: 0, y: 0 };
  const shape = buildInsertShape({ kind: "insert", command: "text" }, origin, origin, id);
  if (shape?.type !== "text") throw new Error("Expected a text box");
  shape.props.blocks = [{ type: "paragraph", id: createId("p"), children: [
    { type: "mathInline", id: createId("m_inline"), display: "inline", semanticRole: "expression", tex: "" },
  ] }];
  return shape;
}

/**
 * The entries of "挿入", in the order on the screen: photos and files first, then those of the menu "挿入" of the
 * editor of the material in its order (graphs, 3D, apparatus, structures, tables), then the shelf of materials and videos. The
 * button is on the bar only while this list has entries.
 */
export const INSERT_ITEMS: InsertItem[] = [
  { id: "photo", label: (_, own) => own("notebook.photoLibrary"), icon: Images, run: context => context.photo("library") },
  { id: "camera", label: (_, own) => own("notebook.photoCamera"), icon: Camera, run: context => context.photo("camera") },
  { id: "scan", label: (_, own) => own("notebook.photoScan"), icon: ScanText, run: context => context.photo("scan") },
  { id: "math", label: t => t("appMenu.insert.math"), icon: Sigma, run: context => context.place([newFormula()]) },
  { id: "graph", label: t => t("appMenu.insert.graph"), icon: ChartSpline, run: context => context.place([newGraph()]) },
  { id: "graph3d", label: t => t("appMenu.insert.graph3d"), icon: Cuboid, run: context => context.place([newGraph3D()]) },
  { id: "apparatus", label: t => t("insert.apparatus"), icon: Beaker, run: context => context.materials("apparatus") },
  { id: "chemistry", label: t => t("insert.chemistry.label"), icon: FlaskConical, run: context => context.chemistry() },
  { id: "table", label: t => t("insert.table.label"), icon: Rows3, run: context => context.place([newTable(false)]) },
  { id: "variation", label: t => t("insert.variationTable"), icon: TableProperties, run: context => context.place([newTable(true)]) },
  { id: "shape", label: t => t("appMenu.insert.shape"), icon: Shapes, run: context => context.chooseShape() },
  { id: "material", label: t => t("actions.materials"), icon: Library, run: context => context.materials() },
  { id: "video", label: (_, own) => own("notebook.video"), icon: Video, run: context => context.video() },
];
