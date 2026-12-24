import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import type { Graph2DSpec, OverlayPoint, OverlayShape, SigmaDocument } from "@/features/document";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { addShapes } from "@/lib/notebook-pages";
import { createOverlayDragHistoryGroup } from "../overlay-canvas/drag-history-group";
import { setGraphSpec } from "../overlay-canvas/graph-shape-edits";
import { isInsertDragTooShort, shapesFromInsertDrag } from "../overlay-canvas/insert-from-drag";
import type { InsertTool } from "../overlay-canvas/interaction-mode";
import { createTableShapeProps, TABLE_CLICK_CELL } from "../overlay-canvas/shapes/table";
import type { PlacedPart, Placing, ToolEvent } from "./tool-state";
import type { SketchView } from "./use-figure-tool";

/** The tool which puts a part on the paper in the editor of the material. The variation table is its template, which goes in as large as the area. */
export function placementTool(part: PlacedPart): InsertTool {
  if (part === "graph" || part === "graph3d") return { kind: "insert", command: part };
  if (part === "table") return { kind: "insert", command: "table", tableCellSize: TABLE_CLICK_CELL };
  const { table, w, h } = createTableShapeProps("variation");
  return { kind: "insert", command: "table", table, tableSize: { w, h } };
}

/**
 * A part goes to the paper in the steps of the editor of the material, which makes and shows it here as well: its area
 * is pulled from corner to corner, and a graph is asked for its origin after that (`GraphOrigin`). A tap puts a table
 * where it lands. It is no area for anything else, and calls the part off. All steps together are one step of undo.
 */
export function usePlacement({ placing, doc, canvas, view, commit, act, done }: {
  /** The step the tools are in. The axes among the figures are drawn without one. */
  placing?: Placing;
  doc: SigmaDocument; canvas: HTMLElement | null; view: RefObject<SketchView | null>;
  commit(change: (doc: SigmaDocument) => SigmaDocument, options: { historyGroup: string }): boolean;
  act(event: ToolEvent): unknown;
  /** The part is where it belongs. */
  done(shape: OverlayShape): void;
}) {
  // Each part has rows and columns of its own.
  const tool = useMemo(() => placementTool(placing?.part ?? "graph"), [placing]);
  const group = useRef(""), pulled = useRef<"on" | "off">(undefined);
  const origin = placing?.origin;

  /** Where the graph has its origin. Without one it stays in the middle, where the editor of the material leaves it as well. */
  const pick = (spec?: Graph2DSpec) => {
    const graph = inkShapes(doc).find(s => s.id === origin);
    if (spec && origin) commit(d => withInkShapes(d, setGraphSpec(inkShapes(d), origin, spec)), { historyGroup: group.current });
    act({ type: "placed" });
    if (graph) done(graph);
  };
  const latest = useRef({ act, pick });
  useLayoutEffect(() => { latest.current = { act, pick }; });

  // The graph is gone once it is not there any more: an undo took it away, or someone else in a shared note.
  const there = !!origin && inkShapes(doc).some(s => s.id === origin), known = useRef<string>(undefined);
  useEffect(() => {
    if (there) known.current = origin;
    else if (origin && known.current === origin) latest.current.act({ type: "again" });
  }, [origin, there]);

  // Escape on a keyboard calls off the area which is being pulled, and leaves a graph which waits for its origin as it is.
  // The next area is pulled then, as in the editor of the material. While nothing is pulled it calls off the part, like the
  // button beside the words. A dialog over the paper takes the key for itself.
  useEffect(() => {
    if (!placing) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      if (pulled.current) { pulled.current = "off"; view.current?.show(); }
      else latest.current.act({ type: placing.origin ? "again" : "placed" });
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [placing, view]);

  return {
    tool, pick,
    /** The line of the pencil or of a finger so far: from one corner of the area to the other. */
    sketch(points: readonly OverlayPoint[], state: "drawn" | "lifted" | "off", tapped: boolean) {
      const off = pulled.current === "off", tip = points[points.length - 1], start = { x: points[0].x, y: points[0].y };
      pulled.current = state === "drawn" ? pulled.current ?? "on" : undefined;
      if (off) return;
      // A finger which taps rolls a little on the glass.
      const end = tapped ? start : { x: tip.x, y: tip.y }, none = isInsertDragTooShort(tool, start, end);
      view.current?.show(state === "drawn" && !none ? { area: { tool, start, current: end } } : undefined);
      if (state !== "lifted" || !canvas) return;
      const shapes = none ? null : shapesFromInsertDrag(tool, start, end, { canvas: { width: canvas.offsetWidth, height: canvas.offsetHeight } });
      group.current = createOverlayDragHistoryGroup();
      if (!shapes || !commit(d => addShapes(d, shapes, {}), { historyGroup: group.current })) { act({ type: "placed" }); return; }
      const [shape] = shapes;
      if (shape.type === "graph2dShape") { act({ type: "origin", id: shape.id }); return; }
      act({ type: "placed" });
      done(shape);
    },
  };
}
