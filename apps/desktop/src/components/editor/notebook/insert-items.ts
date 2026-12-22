import { ChartSpline, type LucideIcon } from "lucide-react";
import type { OverlayShape } from "@/features/document";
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
}
/** One entry of the "挿入" list at the right of the bar. The label is the same text as the same entry on the Mac. */
export interface InsertItem {
  id: string;
  /** `t` reads the `chrome` dictionary, where the menu "挿入" of the editor of the material has its words. */
  label: (t: (key: string) => string) => string;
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

/**
 * The entries of "挿入", in the order on the screen: photos and files first, then those of the menu "挿入" of the
 * editor of the material in its order (graphs, 3D, tables), then videos. The button is on the bar only while this
 * list has entries.
 */
export const INSERT_ITEMS: InsertItem[] = [
  { id: "graph", label: t => t("appMenu.insert.graph"), icon: ChartSpline, run: context => context.place([newGraph()]) },
];
