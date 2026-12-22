import { Camera, ChartSpline, Cuboid, Images, ScanText, Video, type LucideIcon } from "lucide-react";
import type { OverlayShape } from "@/features/document";
import { createGraph3DSpecPreset } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { createId } from "@/lib/id";
import { createGraphShapeFromPlotBounds, createGraphShapeProps } from "../overlay-canvas/shapes/graph";

/** What an entry of "挿入" can reach when it is chosen. Add to it when a new entry needs more of the note. */
export interface InsertContext {
  /** The note is a whiteboard rather than pages. */
  board: boolean;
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

/**
 * The entries of "挿入", in the order on the screen: photos and files first, then those of the menu "挿入" of the
 * editor of the material in its order (graphs, 3D, tables), then videos. The button is on the bar only while this
 * list has entries.
 */
export const INSERT_ITEMS: InsertItem[] = [
  { id: "photo", label: (_, own) => own("notebook.photoLibrary"), icon: Images, run: context => context.photo("library") },
  { id: "camera", label: (_, own) => own("notebook.photoCamera"), icon: Camera, run: context => context.photo("camera") },
  { id: "scan", label: (_, own) => own("notebook.photoScan"), icon: ScanText, run: context => context.photo("scan") },
  { id: "graph", label: t => t("appMenu.insert.graph"), icon: ChartSpline, run: context => context.place([newGraph()]) },
  { id: "graph3d", label: t => t("appMenu.insert.graph3d"), icon: Cuboid, run: context => context.place([newGraph3D()]) },
  { id: "video", label: (_, own) => own("notebook.video"), icon: Video, run: context => context.video() },
];
