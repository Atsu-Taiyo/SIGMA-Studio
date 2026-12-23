import type { Graph2DSpec, OverlayShape } from "@/features/document";
import { isInk } from "@/features/drawing";
import type { GraphSvgCropBox } from "@/lib/graph2d";
import { pickShapeAnchor } from "../overlay-canvas/anchor";
import { setGraphSpec } from "../overlay-canvas/graph-shape-edits";
import { getGraphCropPositionPatch } from "../overlay-canvas/shapes/graph";
import type { OverlayGraphShape } from "../overlay-canvas/types";
import { shareOf } from "./cut-figure";

export const isGraph = (shape: OverlayShape | undefined): shape is OverlayGraphShape => shape?.type === "graph2dShape";

/** A part of a graph cut out with the frame of the editor of the material, or more of it than was seen before. */
export interface GraphCrop {
  id: string;
  /** The graph, and all that hangs on it, where they were drawn when the frame was opened. */
  start: readonly OverlayShape[];
  /** What the frame made of the graph, and where it lay in the graph as it was in `start`. */
  spec: Graph2DSpec; box: GraphSvgCropBox;
}

/**
 * The graph with the range of its frame. Each pull of the frame begins from the graph as it was when the frame was
 * opened, so that nothing is lost on the way. What hangs on the graph stays where it is on the paper; only the labels
 * of what was cut away are hidden, until that is seen again.
 */
export function cropGraph(shapes: OverlayShape[], { id, start, spec, box }: GraphCrop): OverlayShape[] {
  const from = new Map(start.map(s => [s.id, s])), graph = from.get(id);
  if (!isGraph(graph)) return shapes;
  const back = shapes.map(s => {
    const before = from.get(s.id);
    if (!before) return s;
    const { x, y, hidden, anchor } = before;
    return isInk(s) ? { ...s, x, y } : { ...s, x, y, hidden, anchor } as OverlayShape;
  });
  const next = setGraphSpec(back, id, spec, { patch: getGraphCropPositionPatch(graph, box), keepLabels: true });
  const now = next.find(s => s.id === id);
  if (!now) return shapes;
  return next.map(s => {
    const before = from.get(s.id);
    if (!before || s === now) return s;
    if (isInk(s)) {
      const { pin } = s.props.ink;
      return pin?.type !== "figure" || pin.shapeId !== id ? s
        : { ...s, props: { ...s.props, ink: { ...s.props.ink, pin: { type: "figure", shapeId: id, ...shareOf(now, s) } } } };
    }
    // A label which got a new anchor is in its place. Everything else goes back there.
    const hangs = s.anchor?.type === "shape" && s.anchor.shapeId === id;
    if (hangs && s.anchor !== before.anchor) return s;
    return { ...s, x: before.x, y: before.y, ...hangs && { anchor: pickShapeAnchor(before, now) } } as OverlayShape;
  });
}
